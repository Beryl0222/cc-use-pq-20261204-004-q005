
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname,join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Observations } from '../src/data/samples.js';
import { Predictor,usable,type Contribution } from '../src/operator/kriging.js';
import {
  readLayerPlan,regionMemberships,layerHorizontalWeight,
} from '../src/layers/plan.js';
import { analyzeLayers } from '../src/layers/evidence.js';
import { ConstantProfile } from '../src/layers/profile.js';
import { LayerPredictor,layerUsable,type LayerContribution } from '../src/layers/predictor.js';
import { layerTransect,layerValidation } from '../src/layers/review.js';
import { transect } from '../src/validation/transect.js';
import {
  SCENARIO_TIME,scenarioProfile,scenarioPlan,scenarioRoute,
  baseScenario,addedScenario,ambiguityScenario,
} from './inversion-scenario.js';

const here=dirname(fileURLToPath(import.meta.url));
const cli=join(here,'..','src','cli.js');

test('layer plan contract rejects unknown regions, inverted bands and bad geometry',()=>{
  const good={
    id:'p',regions:[{id:'r',geometry:{type:'circle',x:0,y:0,radiusKm:1}}],
    layers:[{id:'l',regions:['r'],lowerM:0,upperM:100,lapsePerKm:2}],
  };
  assert.equal(readLayerPlan(good).layers[0].upperM,100);
  assert.throws(()=>readLayerPlan({...good,layers:[{...good.layers[0],regions:['missing']}]}),/未登记分区/);
  assert.throws(()=>readLayerPlan({...good,layers:[{...good.layers[0],lowerM:900,upperM:100}]}),/高度段/);
  assert.throws(()=>readLayerPlan({...good,regions:[{id:'r',geometry:{type:'nope'}}]}),/几何类型/);
  assert.throws(()=>readLayerPlan({...good,layers:[{...good.layers[0],lapsePerKm:31}]}),/lapsePerKm/);
  assert.throws(()=>readLayerPlan({...good,regions:[
    {id:'r',geometry:{type:'polygon',points:[[0,0],[1,0]]}}]}),/条目数量/);
});

test('boundary membership feathers smoothly instead of hard-switching between zones',()=>{
  const plan=scenarioPlan; // 共享边界 x+y=12，blendKm=1.2
  const sample=(d:number):{d:number;valley:number;slope:number;warm:number}=>{
    const x=6+d/Math.SQRT2;
    const y=6+d/Math.SQRT2;
    const weights=regionMemberships(plan,x,y);
    return {d,valley:weights.valley??0,slope:weights.slope??0,
      warm:layerHorizontalWeight(plan,plan.layers.find(l=>l.id==='warm-inversion')!,x,y)};
  };
  const at0=sample(0);
  assert.ok(Math.abs(at0.valley-.5)<.02 && Math.abs(at0.slope-.5)<.02,JSON.stringify(at0));
  const farValley=sample(-3);
  const farSlope=sample(3);
  assert.ok(farValley.valley>.99 && farValley.slope<.01);
  assert.ok(farSlope.slope>.99 && farSlope.valley<.01);
  const offsets=[-1.2,-.9,-.6,-.3,0,.3,.6,.9,1.2];
  const rows=offsets.map(sample);
  for(let i=1;i<rows.length;i++) {
    const jump=Math.abs(rows[i].valley-rows[i-1].valley);
    assert.ok(jump<.4,`valley weight jump ${jump} between ${offsets[i-1]} and ${offsets[i]}`);
  }
  // 暖层同时允许在两个分区生效，其综合权重沿穿越全程连续且无台阶；
  // 分区专属层（如 cold-pool 只在 valley）的权重过渡由上面的 valley/slope 覆盖。
  const warmWeights=offsets.map(d=>sample(d).warm);
  assert.ok(warmWeights.every(w=>w>.99));
  for(let i=1;i<warmWeights.length;i++) {
    assert.ok(Math.abs(warmWeights[i]-warmWeights[i-1])<1e-9);
  }
});

test('simultaneous evidence keeps the one-station warm band unconfirmed and flips after one reliable station',()=>{
  const base=new Observations(baseScenario());
  const before=analyzeLayers(base,scenarioPlan,SCENARIO_TIME);
  const warmBefore=before.evidence.find(e=>e.id==='warm-inversion')!;
  const coldBefore=before.evidence.find(e=>e.id==='cold-pool')!;
  const airBefore=before.evidence.find(e=>e.id==='free-air')!;
  assert.equal(warmBefore.status,'limited');
  assert.equal(warmBefore.n,1);
  assert.ok(warmBefore.reasons.join('；').includes('站点不足'));
  assert.equal(coldBefore.status,'reliable');
  assert.ok(coldBefore.slopePerKm!>5 && coldBefore.slopeInterval![0]>0);
  assert.equal(airBefore.status,'absent');
  assert.equal(before.mode,'single-default');
  assert.deepEqual(before.reliableIds,['cold-pool']);
  const cross=before.crossBandPairs.find(p=>p.a==='V01' && p.b==='W01')!;
  assert.equal(cross.kind,'cross-band');
  assert.ok(cross.gradientPerKm>10);

  const added=new Observations(addedScenario());
  const after=analyzeLayers(added,scenarioPlan,SCENARIO_TIME);
  const warmAfter=after.evidence.find(e=>e.id==='warm-inversion')!;
  assert.equal(warmAfter.status,'reliable');
  assert.deepEqual(warmAfter.stationIds,['W01','W02']);
  assert.ok(warmAfter.slopePerKm!>8);
  assert.ok(warmAfter.slopeInterval![0]>0);
  assert.equal(after.mode,'layered');
  assert.deepEqual(after.reliableIds,['cold-pool','warm-inversion']);
  assert.equal(after.evidence.find(e=>e.id==='free-air')!.status,'absent');
  // 补站后跨层配对仍被标注为跨层，不能把上下读数当成同一层证据。
  assert.ok(after.crossBandPairs.some(p=>p.kind==='cross-band' && p.a==='V01' && p.b==='W02'));
});

test('constant layer basis is numerically the legacy single-lapse predictor',()=>{
  const obs=new Observations(baseScenario());
  const frame=obs.frame(SCENARIO_TIME);
  const legacy=new Predictor(frame,scenarioProfile).evaluate({x:4,y:4,elevation:520});
  const layered=new LayerPredictor(frame,scenarioProfile,
    new ConstantProfile('default',scenarioProfile.lapsePerKm)).evaluate({x:4,y:4,elevation:520});
  assert.ok(usable(legacy) && layerUsable(layered));
  if(!usable(legacy) || !layerUsable(layered)) {
    throw new Error('predictions should be usable');
  }
  assert.ok(Math.abs(legacy.temperature-layered.temperature)<1e-10);
  assert.ok(Math.abs(legacy.deviation-layered.deviation)<1e-12);
  assert.equal(legacy.contributions.length,layered.contributions.length);
  for(let i=0;i<legacy.contributions.length;i++) {
    const a:Contribution=legacy.contributions[i];
    const b:LayerContribution=layered.contributions[i];
    assert.equal(a.station,b.station);
    assert.ok(Math.abs(a.weight-b.weight)<1e-12);
    assert.ok(Math.abs(a.adjusted-b.adjusted)<1e-10);
  }
});

test('layer route review gates unknown heights, records repeated boundary crossings and stays on covered legs',()=>{
  const base=new Observations(baseScenario());
  const before=layerTransect(base,scenarioProfile,SCENARIO_TIME,scenarioRoute,scenarioPlan,
    {spacing:2,minimumGradient:.1,z:1});
  assert.equal(before.activeProfile,'default');
  assert.equal(before.mode,'single-default');
  const summit=before.points.at(-1)!;
  assert.equal(summit.point.elevation,1360);
  assert.equal(summit.heightCovered,false);
  assert.equal(summit.heightReason,'above-stations');
  assert.equal(summit.temperature,null);
  assert.ok(summit.estimateTemperature!==null); // 原始外推值保留但不参与梯度
  for(const change of before.changes.slice(-4)) {
    assert.equal(change.direction,'unavailable');
    assert.match(change.reason??'',/高度覆盖/);
  }
  const transitions=before.boundaryCrossings.map(c=>c.transition);
  assert.deepEqual(transitions,['valley->slope','slope->valley','valley->slope']);
  assert.equal(before.crossingCounts['valley->slope'],2);
  assert.equal(before.crossingCounts['slope->valley'],1);
  const valley=before.regionCoverage.find(r=>r.region==='valley')!;
  assert.ok(valley.coveredPoints>=5 && valley.comparablePoints>=5);
  // 来回经过同一边界后，谷地段两次采样都仍可估计且结果确定。
  const secondPass=before.points.filter(p=>p.stationing>=15 && p.stationing<=19);
  assert.ok(secondPass.every(p=>p.temperature!==null || p.heightCovered===false));
  const again=layerTransect(base,scenarioProfile,SCENARIO_TIME,scenarioRoute,scenarioPlan,
    {spacing:2,minimumGradient:.1,z:1});
  assert.deepEqual(again.points.map(p=>p.temperature),before.points.map(p=>p.temperature));

  // 与旧 transect 在同一参数下对已覆盖点保持一致（原有默认支撑仍可用）。
  const legacy=transect(base,scenarioProfile,SCENARIO_TIME,scenarioRoute,
    {spacing:2,minimumGradient:.1,z:1});
  assert.equal(legacy.points.length,before.points.length);
  for(let i=0;i<legacy.points.length;i++) {
    const raw=before.points[i].estimateTemperature;
    assert.ok(raw===null || Math.abs(raw-legacy.points[i].temperature!)<1e-8);
  }

  const added=new Observations(addedScenario());
  const after=layerTransect(added,scenarioProfile,SCENARIO_TIME,scenarioRoute,scenarioPlan,
    {spacing:2,minimumGradient:.1,z:1});
  assert.equal(after.activeProfile,'layered');
  assert.ok(after.counts.warming>=5);
  const firstAscent=after.runs.find(r=>r.direction==='warming' && r.segments>=4)!;
  assert.ok(firstAscent.kilometers>=7);
  // 补站后半山覆盖点增多，但山顶仍无观测，最后一段依旧不得判为降温。
  assert.equal(after.points.at(-1)!.heightCovered,false);
  assert.ok(after.changes.at(-1)!.direction==='unavailable');
  assert.equal(after.changes.some(c=>c.direction==='cooling'),true); // 原路下降段真实降温仍保留
});

test('opposite evidence-backed layer interpretations keep the link pending',()=>{
  const fixture=ambiguityScenario();
  const obs=new Observations(fixture.dataset);
  const report=layerTransect(obs,fixture.model,SCENARIO_TIME,fixture.route,fixture.plan,fixture.options);
  assert.ok(report.counts.pending>=1,JSON.stringify(report.counts));
  const pending=report.changes.filter(c=>c.direction==='pending');
  assert.equal(pending.length,1);
  const link=pending[0];
  assert.equal(link.conflict,true);
  assert.ok(link.conflictIds.length>=2);
  assert.match(link.reason??'',/相反/);
  const evidence=link.interpretations.filter(i=>i.basis!=='default-parameter');
  assert.ok(evidence.some(i=>i.direction==='warming'));
  assert.ok(evidence.some(i=>i.direction==='cooling'));
});

test('layered zone and station holdout exclude the intended group and re-assess evidence',()=>{
  const obs=new Observations(addedScenario());
  const zone=layerValidation(obs,scenarioProfile,SCENARIO_TIME,scenarioPlan,'zone',1.96);
  assert.equal(zone.kind,'layer-validation');
  assert.equal(zone.complete.total,6);
  assert.equal(zone.results.length,6);
  const keys=zone.holdoutLayers.map(row=>row.key).sort();
  assert.deepEqual(keys,['slope','valley']);
  const valleyHoldout=zone.holdoutLayers.find(row=>row.key==='valley')!;
  assert.deepEqual(valleyHoldout.reliableIds,['warm-inversion']);
  const slopeHoldout=zone.holdoutLayers.find(row=>row.key==='slope')!;
  assert.deepEqual(slopeHoldout.reliableIds,['cold-pool']);
  // 留出整个 valley 后，谷内四站因剩余站不足 minNeighbors 记为 no-support，而非编造误差。
  assert.ok(zone.results.filter(r=>r.zone==='valley').every(r=>r.decision==='no-support'));

  const station=layerValidation(obs,scenarioProfile,SCENARIO_TIME,scenarioPlan,'station',1.96);
  assert.equal(station.complete.total,6);
  assert.ok(station.holdoutLayers.length>=5);
  const w02=station.results.find(r=>r.station==='W02')!;
  assert.ok(['measured','no-support'].includes(w02.decision));
});

test('new CLI entries analyze and review through dist/src/cli.js',t=>{
  const dir=mkdtempSync(join(tmpdir(),'layers-cli-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const data=join(dir,'data.json');
  const added=join(dir,'added.json');
  const planPath=join(dir,'layers.json');
  const routePath=join(dir,'route.json');
  const profilePath=join(dir,'profile.json');
  writeFileSync(data,JSON.stringify(baseScenario()));
  writeFileSync(added,JSON.stringify(addedScenario()));
  writeFileSync(planPath,JSON.stringify(scenarioPlan));
  writeFileSync(routePath,JSON.stringify(scenarioRoute));
  writeFileSync(profilePath,JSON.stringify(scenarioProfile));
  const run=(...args:string[])=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});

  const analysis=run('layers','--data',data,'--layers',planPath,'--time',SCENARIO_TIME,
    '--profile',profilePath);
  assert.equal(analysis.status,0,analysis.stderr);
  const analyzed=JSON.parse(analysis.stdout);
  assert.equal(analyzed.mode,'single-default');
  assert.equal(analyzed.evidence.find((e:any)=>e.id==='warm-inversion').status,'limited');

  const review=run('transect','--data',added,'--profile',profilePath,'--time',SCENARIO_TIME,
    '--route',routePath,'--spacing','2','--gradient','0.1','--z','1','--layers',planPath);
  assert.equal(review.status,0,review.stderr);
  const reviewed=JSON.parse(review.stdout);
  assert.equal(reviewed.kind,'layer-transect');
  assert.equal(reviewed.activeProfile,'layered');
  assert.ok(reviewed.counts.warming>=5);

  const held=run('validate','--data',added,'--profile',profilePath,'--time',SCENARIO_TIME,
    '--mode','zone','--layers',planPath);
  assert.equal(held.status,0,held.stderr);
  assert.equal(JSON.parse(held.stdout).kind,'layer-validation');

  const out=join(dir,'report.json');
  const saved=run('layers','--data',added,'--layers',planPath,'--time',SCENARIO_TIME,'--out',out);
  assert.equal(saved.status,0,saved.stderr);
  assert.ok(existsSync(out));
  assert.equal(JSON.parse(readFileSync(out,'utf8')).mode,'layered');

  const bad=run('layers','--data',data,'--layers',planPath,'--time','not-a-time');
  assert.equal(bad.status,2);
  assert.match(bad.stderr,/时间/);
});
