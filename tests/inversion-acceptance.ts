
// 端到端复核：谷底冷、山腰暖、山顶无观测、半山跨过分区。
// 运行：npm run acceptance:layers（先 build）。
// 它同时：1) 用库 API 核对证据与路线口径；2) 以子进程调用真实 CLI 的
// layers / transect --layers 入口并落盘报告；3) 核对补一个可靠站后的解释变化。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync,readFileSync } from 'node:fs';
import { dirname,join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readDataset,readModel,type Point } from '../src/data/contract.js';
import { Observations } from '../src/data/samples.js';
import { readLayerPlan } from '../src/layers/plan.js';
import { analyzeLayers } from '../src/layers/evidence.js';
import { layerTransect } from '../src/layers/review.js';
import { transect } from '../src/validation/transect.js';
import { ambiguityScenario,SCENARIO_TIME } from './inversion-scenario.js';

const testDir=dirname(fileURLToPath(import.meta.url));
const root=join(testDir,'..','..');
const example=join(root,'examples','inversion');
const outDir=join(example,'out');
mkdirSync(outDir,{recursive:true});
const readJson=(name:string)=>JSON.parse(readFileSync(join(example,name),'utf8')) as unknown;

const profile=readModel(readJson('profile.json'));
const plan=readLayerPlan(readJson('layers.json'));
const route=readJson('route.json') as Point[];
const baseObs=new Observations(readDataset(readJson('dataset.json')));
const addedObs=new Observations(readDataset(readJson('dataset-added.json')));

const ROUTE_OPTS={spacing:2,minimumGradient:0.1,z:1} as const;

/* 1. 一次分析：补站前后哪些高度段有可靠证据 */
const before=analyzeLayers(baseObs,plan,SCENARIO_TIME);
const after=analyzeLayers(addedObs,plan,SCENARIO_TIME);
const evidenceSummary=(r:typeof before)=>Object.fromEntries(r.evidence.map(e=>[e.id,{
  status:e.status,n:e.n,slopePerKm:e.slopePerKm==null?null:Number(e.slopePerKm.toFixed(2)),
  interval:e.slopeInterval?.map(v=>Number(v.toFixed(2)))??null,reasons:e.reasons,
  stations:e.stationIds,
}]));
assert.equal(before.mode,'single-default');
assert.equal(before.evidence.find(e=>e.id==='warm-inversion')!.status,'limited');
assert.equal(after.mode,'layered');
const warmAfter=after.evidence.find(e=>e.id==='warm-inversion')!;
assert.equal(warmAfter.status,'reliable');
assert.deepEqual(warmAfter.stationIds,['W01','W02']);
assert.ok(warmAfter.slopeInterval![0]>0);
assert.equal(after.evidence.find(e=>e.id==='free-air')!.status,'absent');
const changedInterpretations=[
  'warm-inversion:'+before.evidence.find(e=>e.id==='warm-inversion')!.status+
    '->'+warmAfter.status,
  'mode:'+before.mode+'->'+after.mode,
  'reliableIds:'+before.reliableIds.join('+')+'->'+after.reliableIds.join('+'),
];

/* 2. 路线复核（库 API）：未知高度不得冒充降温；边界来回可继续估计 */
const beforeRoute=layerTransect(baseObs,profile,SCENARIO_TIME,route,plan,ROUTE_OPTS);
const afterRoute=layerTransect(addedObs,profile,SCENARIO_TIME,route,plan,ROUTE_OPTS);
const summitGate=(r:typeof beforeRoute)=>{
  const last=r.points.at(-1)!;
  const lastLink=r.changes.at(-1)!;
  return {lastElevation:last.point.elevation,heightCovered:last.heightCovered,
    heightReason:last.heightReason,guardedTemperature:last.temperature,
    lastLinkDirection:lastLink.direction,lastLinkReason:lastLink.reason};
};
const beforeSummit=summitGate(beforeRoute);
const afterSummit=summitGate(afterRoute);
assert.equal(beforeSummit.heightCovered,false);
assert.equal(beforeSummit.guardedTemperature,null);
assert.equal(beforeSummit.lastLinkDirection,'unavailable');
assert.match(beforeSummit.lastLinkReason??'',/高度覆盖/);
assert.equal(afterSummit.heightCovered,false);
assert.equal(afterSummit.lastLinkDirection,'unavailable');
assert.deepEqual(beforeRoute.boundaryCrossings.map(c=>c.transition),
  ['valley->slope','slope->valley','valley->slope']);
assert.ok(afterRoute.counts.warming>=5);
assert.ok(afterRoute.runs.some(run=>run.direction==='warming' && run.segments>=4));
// 同一坐标重复采样结果确定，来回跨边界不丢路段。
const repeat=layerTransect(addedObs,profile,SCENARIO_TIME,route,plan,ROUTE_OPTS);
assert.deepEqual(repeat.points.map(p=>p.temperature),afterRoute.points.map(p=>p.temperature));

/* 3. 原有支撑仍能用：旧 transect 入口与默认单递减口径在新资料上照常运行 */
const legacyBase=transect(baseObs,profile,SCENARIO_TIME,route,ROUTE_OPTS);
const legacyAdded=transect(addedObs,profile,SCENARIO_TIME,route,ROUTE_OPTS);
assert.equal(legacyBase.points.length,beforeRoute.points.length);
assert.equal(legacyAdded.counts.unavailable,0); // 旧入口不做高度覆盖闸门，仍给出数值
// 单层可靠（base）时新口径运行剖面就是默认参数，已覆盖点与旧 transect 一致。
for(let i=0;i<legacyBase.points.length;i++) {
  const raw=beforeRoute.points[i].estimateTemperature;
  if(raw!==null) {
    assert.ok(Math.abs(raw-legacyBase.points[i].temperature!)<1e-8,`point ${i} parity`);
  }
}

/* 4. 多个有依据解释相反时保持待核（专用小资料） */
const ambiguity=ambiguityScenario();
const ambiguityObs=new Observations(ambiguity.dataset);
const ambiguityRoute=layerTransect(ambiguityObs,ambiguity.model,SCENARIO_TIME,
  ambiguity.route,ambiguity.plan,ambiguity.options);
assert.ok(ambiguityRoute.counts.pending>=1);

/* 5. 真实 CLI 三个可用入口并落盘 */
const cli=join(root,'dist','src','cli.js');
const cliRun=(args:string[])=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
const time=SCENARIO_TIME;
const cliJobs:[string,string[],string][]=[
  ['layers-before',
    ['layers','--data',join(example,'dataset.json'),'--layers',join(example,'layers.json'),
      '--time',time,'--profile',join(example,'profile.json'),'--out',join(outDir,'layers-before.json')],
    join(outDir,'layers-before.json')],
  ['layers-after',
    ['layers','--data',join(example,'dataset-added.json'),'--layers',join(example,'layers.json'),
      '--time',time,'--profile',join(example,'profile.json'),'--out',join(outDir,'layers-after.json')],
    join(outDir,'layers-after.json')],
  ['route-before',
    ['transect','--data',join(example,'dataset.json'),'--profile',join(example,'profile.json'),
      '--time',time,'--route',join(example,'route.json'),'--spacing','2','--gradient','0.1','--z','1',
      '--layers',join(example,'layers.json'),'--out',join(outDir,'route-before.json')],
    join(outDir,'route-before.json')],
  ['route-after',
    ['transect','--data',join(example,'dataset-added.json'),'--profile',join(example,'profile.json'),
      '--time',time,'--route',join(example,'route.json'),'--spacing','2','--gradient','0.1','--z','1',
      '--layers',join(example,'layers.json'),'--out',join(outDir,'route-after.json')],
    join(outDir,'route-after.json')],
];
const cliSummaries:Record<string,unknown>={};
for(const [name,args,file] of cliJobs) {
  const result=cliRun(args);
  assert.equal(result.status,0,`CLI ${name} failed: ${result.stderr}`);
  cliSummaries[name]=JSON.parse(result.stdout);
  const report=JSON.parse(readFileSync(file,'utf8')) as {kind?:string;mode?:string;counts?:Record<string,number>};
  if(name.startsWith('layers')) {
    assert.equal(report.mode,name==='layers-before'?'single-default':'layered');
  } else {
    assert.equal(report.kind,'layer-transect');
    assert.ok((report.counts?.unavailable??0)>=4);
  }
}

const report={
  scenario:'valley-cold / mid-slope-warm inversion / summit unobserved / boundary crossed at mid-slope',
  time,
  checks:{
    legacySupportStillWorks:{
      legacyTransectPoints:legacyBase.points.length,
      legacyAddedLastTemperature:Number(legacyAdded.points.at(-1)!.temperature!.toFixed(2)),
      baseLayerReviewMatchesLegacyOnCoveredPoints:true,
      existingTestSuite:'npm test (28 original + layers suite)',
    },
    unknownHeightDoesNotMasqueradeAsCooling:{
      beforeSummit,afterSummit,
      pendingLinksInAmbiguityFixture:ambiguityRoute.counts.pending,
    },
    addingOneReliableStationChangesInterpretations:{
      addedStation:'W02 @ (11.5,6.5) 700m +3.0C normal noise 0.04',
      changedInterpretations,
      beforeEvidence:evidenceSummary(before),
      afterEvidence:evidenceSummary(after),
      beforeRouteCounts:beforeRoute.counts,
      afterRouteCounts:afterRoute.counts,
      boundaryCrossings:afterRoute.boundaryCrossings.map(c=>c.transition),
    },
    cliEntries:Object.fromEntries(Object.entries(cliSummaries).map(([k,v])=>[k,
      {output:(v as {output?:string}).output,mode:(v as {mode?:string}).mode,
        activeProfile:(v as {activeProfile?:string}).activeProfile,counts:(v as {counts?:Record<string,number>}).counts}])),
  },
  outputs:outDir,
};
console.log(JSON.stringify(report,null,2));
