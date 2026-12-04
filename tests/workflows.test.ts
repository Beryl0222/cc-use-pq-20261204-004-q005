
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test,{type TestContext} from 'node:test';
import { data,input,profile,times } from './fixture.js';
import { readDataset } from '../src/data/contract.js';
import { Observations } from '../src/data/samples.js';
import { surface } from '../src/operator/surface.js';
import { compareModels,validation } from '../src/validation/cross.js';
import { calibrate } from '../src/validation/calibration.js';
import { areas,changes,timeline,type Cell } from '../src/validation/front.js';
import { variogram } from '../src/validation/pairs.js';
import { locate,transect } from '../src/validation/transect.js';
import { surveillance } from '../src/validation/stations.js';
import { inventory,subset } from '../src/data/selection.js';
import { Reports } from '../src/storage/reports.js';

const folder=(t:TestContext)=>{
  const path=mkdtempSync(join(tmpdir(),'front-grid-tests-'));
  t.after(()=>rmSync(path,{force:true,recursive:true}));
  return path;
};

test('holdout modes exclude the intended support group and never grade estimated sources as truth',()=>{
  const obs=data();
  const station=validation(obs,profile,times[2],'station');
  const zone=validation(obs,profile,times[2],'zone');
  assert.equal(station.complete.total,7);
  assert.equal(station.complete.measured,5);
  assert.equal(station.complete.estimatedSource,1);
  assert.equal(station.complete.unavailable,1);
  assert.equal(zone.results.find(row=>row.station==='Z')!.decision,'no-support');
  const questionable=zone.results.find(row=>row.station==='E')!;
  assert.equal(questionable.decision,'source-estimated');
  assert.equal(questionable.error,null);
  assert.equal(questionable.covered,null);
  assert.ok(station.complete.meanAbsoluteError!>=0);
  assert.ok(zone.zones.some(row=>row.zone==='high'));
});

test('configuration selection uses common truth and declares an empty common base explicitly',()=>{
  const obs=data();
  const alternative={...profile,id:'farther',horizonKm:30};
  const results=compareModels(obs,[profile,alternative],times[1],'station',{minShare:0});
  assert.deepEqual(results.commonIds,['A','B','C','D','E','F']);
  assert.equal(results.candidates.length,2);
  assert.ok(results.candidates.every(row=>row.common.measured===6 && row.share===1));
  const excluded=compareModels(obs,[profile,{...alternative,horizonKm:.1}],times[1],'station',{minShare:0});
  assert.deepEqual(excluded.commonIds,[]);
  assert.equal(excluded.selected,null);
  assert.ok(excluded.candidates.every(row=>row.reasons.includes('无共同可比站点')));
  assert.throws(()=>compareModels(obs,[profile,profile],times[1],'station'),/配置编号/);
});

test('calibration fits on disjoint timestamps and reports true held-out coverage',()=>{
  const obs=data();
  const plan={training:[times[0],times[1]],verification:[times[2]],
    mode:'station' as const,coverage:.84,minimum:8,minScale:.1,maxScale:8};
  const result=calibrate(obs,profile,plan);
  assert.equal(result.estimate.state,'estimated');
  assert.ok(result.estimate.empirical!>=.84);
  assert.equal(result.training!.all.count,12);
  assert.equal(result.verification!.all.count,5);
  assert.equal(result.verification!.times[0].estimated[0],'E');
  assert.equal(result.verification!.times[0].absent[0],'Z');
  assert.throws(()=>calibrate(obs,profile,{...plan,verification:[times[1]]}),/不能重叠/);
  const thin=calibrate(obs,profile,{...plan,minimum:13});
  assert.equal(thin.estimate.state,'insufficient');
  assert.equal(thin.training,null);
});

test('hard cooling requires compatible surfaces and enough interval support',()=>{
  const obs=data();
  const before=surface(obs,profile,times[0]);
  const after=surface(obs,profile,times[1]);
  const change=changes(before,after,{threshold:7,z:.4});
  assert.ok(change.counts.cooling>10);
  assert.equal(change.counts.outside,2);
  assert.equal(change.counts.warming,0);
  assert.ok(change.regions.some(row=>row.type==='cooling' && row.cells>5));
  const stressed=changes(before,after,{threshold:9.99,z:3});
  assert.ok(stressed.counts['possible-cooling']>change.counts['possible-cooling']);
  assert.ok(stressed.cells.filter(row=>row.state==='cooling').every(row=>row.bounds![1]<=-9.99));
  assert.throws(()=>changes(after,before),/起始/);
  assert.throws(()=>changes(before,surface(obs,{...profile,rangeKm:50},times[1])),/同一资料/);
});

test('area construction neither joins a gap nor merges possible and confirmed changes',()=>{
  const grid={columns:3,rows:3,x:0,y:0,dx:1,dy:1,terrain:new Array(9).fill(0)};
  const state:Cell['state'][]=['cooling','possible-cooling','quiet','quiet','cooling','outside','cooling','quiet','cooling'];
  const items=state.map(name=>({state:name,difference:-9,bounds:[-10,-8] as [number,number],stationOverlap:2}));
  const strict=areas(grid,items,1,false);
  assert.equal(strict.regions.filter(x=>x.type==='cooling').length,4);
  assert.equal(strict.regions.filter(x=>x.type==='possible-cooling').length,1);
  const diagonal=areas(grid,items,3,true);
  assert.equal(diagonal.regions.length,1);
  assert.equal(diagonal.regions[0].cells,4);
  assert.equal(diagonal.regions[0].x,0);
  assert.equal(diagonal.regions[0].columns,3);
  assert.equal(diagonal.small,1);
});

test('time series links adjacent grid reports and rejects overwritten or unordered dates',()=>{
  const obs=data();
  const traced=timeline(obs,profile,times.slice(0,3),{threshold:7,z:.2});
  assert.equal(traced.intervals.length,2);
  assert.equal(traced.intervals[0].after,traced.intervals[1].before);
  assert.equal(traced.intervals[1].from,times[1]);
  assert.equal(traced.data,obs.signature);
  assert.ok(traced.intervals.every(interval=>interval.counts.cooling>0));
  assert.throws(()=>timeline(obs,profile,[times[1],times[0]]),/按时间排序/);
});

test('variogram separates noisy station evidence from the directional model and attributes boundary distances',()=>{
  const obs=data();
  const horizontal=variogram(obs,profile,times[0],{edges:[0,10,30],maxDistance:30,direction:0,tolerance:2});
  const vertical=variogram(obs,profile,times[0],{edges:[0,10,30],maxDistance:30,direction:90,tolerance:2});
  assert.equal(horizontal.includedPairs,2);
  assert.equal(vertical.includedPairs,2);
  assert.equal(horizontal.bins[0].pairs,0);
  assert.equal(horizontal.bins[1].averageDistance,10);
  assert.ok(horizontal.bins[1].modeled!<vertical.bins[1].modeled!);
  assert.ok(Math.abs(horizontal.bins[1].adjustedForNoise!-(horizontal.bins[1].empirical!-horizontal.bins[1].meanNoise!))<1e-12);
  assert.ok(horizontal.omitted.direction>0);
  assert.throws(()=>variogram(obs,profile,times[0],{edges:[0,20,20],maxDistance:20}),/严格递增/);
});

test('route sampling keeps corners only once and unsupported legs remain explicit',()=>{
  const a={x:0,y:0,elevation:100};
  const b={x:8,y:0,elevation:300};
  const c={x:8,y:8,elevation:700};
  const route=locate([a,b,c],3);
  assert.equal(route.targets.length,7);
  assert.equal(route.length,16);
  assert.deepEqual(route.targets[3].point,b);
  assert.equal(route.targets[3].stationing,8);
  assert.deepEqual(route.targets[6].point,c);
  const report=transect(data(),profile,times[0],[a,b,{x:90,y:0,elevation:100}],{spacing:4});
  assert.ok(report.counts.unavailable>0);
  assert.equal(report.points.at(-1)!.temperature,null);
  assert.equal(report.changes.at(-1)!.interval,null);
  assert.throws(()=>locate([a,a],2),/不能在同一位置/);
});

test('station surveillance recognizes discontinuous excursions without changing source data',()=>{
  const raw=input();
  for(const row of raw.observations) {
    if(row.station==='B' && row.time!==times[0]) {
      row.temperature!+=9;
    }
  }
  const obs=new Observations(readDataset(raw));
  const initial=obs.signature;
  const checked=surveillance(obs,profile,['B'],{signal:2,minimum:2,maxGapHours:8});
  const row=checked.stations[0];
  assert.equal(row.count['warm-outlier'],3);
  assert.equal(row.runs.length,1);
  assert.equal(row.runs[0].from,times[1]);
  assert.equal(row.runs[0].to,times[2]);
  assert.equal(row.runs[0].count,2);
  assert.ok(row.values.every(value=>!value.nearby.includes('B')));
  assert.equal(obs.signature,initial);
  assert.throws(()=>surveillance(obs,profile,['unknown']),/未登记/);
});

test('subsetting preserves absent source semantics and does not treat duplicate messages as availability',()=>{
  const obs=data();
  const plan=inventory(obs,{limit:2});
  assert.equal(plan.more,true);
  assert.equal(plan.rows[0].duplicates,1);
  assert.equal(plan.rows[0].available,7);
  assert.equal(plan.rows[1].missing,1);
  const narrowed=subset(obs,{name:'ridge',zones:['high'],times:[times[2]]});
  assert.equal(narrowed.dataset.stations.length,3);
  assert.equal(narrowed.times.length,1);
  assert.equal(narrowed.frame(times[2]).samples.find(s=>s.station.id==='E')!.quality,'estimated');
  assert.notEqual(narrowed.signature,obs.signature);
  assert.throws(()=>subset(obs,{name:'bad',zones:['west']}),/未登记分区/);
});

test('reports open under existing identity even after tile tuning, and conflicting saves have no new slot', t=>{
  const directory=folder(t);
  const obs=data();
  const first=surface(obs,profile,times[0],{tile:2,cache:0});
  const second=surface(obs,profile,times[0],{tile:5,cache:3});
  const store=new Reports(directory);
  const item=store.save('day',first);
  assert.deepEqual(new Reports(directory).save('day',second),item);
  assert.equal(store.get('day').resultHash,second.resultHash);
  assert.throws(()=>store.save('day',surface(obs,profile,times[1])),/其他报告/);
  store.save('same-surface',first);
  assert.deepEqual(store.audit(),{entries:2,objects:1});
  assert.equal(existsSync(join(directory,'write.lock')),false);
  assert.throws(()=>store.save('bad',{...first,counts:{...first.counts,estimated:0}}),/数量不符/);
});

test('recovery refuses a live writer or damaged payload and unlocks the verified archive', t=>{
  const directory=folder(t);
  const saving=new Reports(directory);
  const entry=saving.save('day',surface(data(),profile,times[0]));
  const lock=join(directory,'write.lock');
  const object=join(directory,'reports',entry.sha256+'.json');
  const withoutChanges=readFileSync(object,'utf8');
  writeFileSync(lock,String(process.pid));
  assert.throws(()=>saving.recover(),/仍在运行/);
  const exited=spawnSync(process.execPath,['-e','process.exit(0)']);
  assert.equal(exited.status,0);
  writeFileSync(lock,String(exited.pid));
  writeFileSync(object,withoutChanges+'x');
  assert.throws(()=>saving.recover(),/报告摘要不符/);
  assert.equal(existsSync(lock),true);
  writeFileSync(object,withoutChanges);
  assert.equal(saving.recover(),true);
  assert.equal(saving.recover(),false);
  assert.equal(saving.get('day').model,profile.id);
});

test('CLI writes a real surface and rejects bad input without overwriting it',t=>{
  const dir=folder(t);
  const source=join(dir,'data.json');
  const chosen=join(dir,'profile.json');
  const output=join(dir,'surface.json');
  writeFileSync(source,JSON.stringify(input()));
  writeFileSync(chosen,JSON.stringify(profile));
  const command=(...args:string[])=>spawnSync(process.execPath,['dist/src/cli.js',...args],{encoding:'utf8'});
  const options=['surface','--data',source,'--profile',chosen,'--time',times[0],'--out',output];
  const result=command(...options);
  assert.equal(result.status,0,result.stderr);
  assert.equal(JSON.parse(result.stdout).summary.counts.outside,2);
  const data=readFileSync(output,'utf8');
  assert.equal(JSON.parse(data).time,times[0]);
  writeFileSync(source,'[');
  const invalid=command(...options);
  assert.equal(invalid.status,2);
  assert.equal(readFileSync(output,'utf8'),data);
});
