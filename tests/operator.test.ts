
import assert from 'node:assert/strict';
import test from 'node:test';
import { data,input,profile,times } from './fixture.js';
import { cell,readDataset,readModel } from '../src/data/contract.js';
import { Observations } from '../src/data/samples.js';
import { factor,solve,dot,reconstruct } from '../src/operator/matrix.js';
import { Covariance,Predictor,usable } from '../src/operator/kriging.js';
import { explain,extract,quantiles,statistics,surface,tiles } from '../src/operator/surface.js';
import { at,coverage } from '../src/operator/coverage.js';
import { altitudeRange,sensitivity } from '../src/operator/sensitivity.js';
import { compareSurfaces } from '../src/operator/compare-surfaces.js';
import { contributors } from '../src/operator/contributions.js';

const tolerance=(a:number,b:number,epsilon=1e-9)=>assert.ok(Math.abs(a-b)<=epsilon,a+' vs '+b);

test('the solver reconstructs a positive definite system and satisfies the original equation',()=>{
  const original=Float64Array.of(9,3,4,3,7,2,4,2,8);
  const rhs=Float64Array.of(1,-2,3);
  const checked=factor(original,3);
  assert.ok(checked.conditionHint>=1);
  assert.ok(checked.diagonalFloor>0);
  reconstruct(checked).forEach((value,i)=>tolerance(value,original[i]));
  const result=solve(checked,rhs);
  for(let i=0;i<3;i++) {
    tolerance(dot(original.subarray(i*3,(i+1)*3),result),rhs[i]);
  }
  assert.deepEqual(Array.from(rhs),[1,-2,3]);
  assert.deepEqual(Array.from(original),[9,3,4,3,7,2,4,2,8]);
});

test('singular or inconsistent numeric operations stop at the factor boundary',()=>{
  assert.throws(()=>factor(Float64Array.of(1,1,1,1),2),/主元不足/);
  assert.throws(()=>factor(Float64Array.of(1,2,2,1),2),/主元不足/);
  assert.throws(()=>factor(Float64Array.of(1,Infinity,Infinity,1),2),/主元不足/);
  assert.throws(()=>factor(Float64Array.of(1,2),2),/大小/);
  assert.throws(()=>solve(factor(Float64Array.of(1),1),Float64Array.of(1,2)),/大小/);
  assert.throws(()=>dot([1,2],[1]),/大小/);
});

test('rotating a directional kernel exchanges the roles of horizontal and vertical distance',()=>{
  const one=new Covariance({...profile,rangeKm:32,crossRangeKm:8,azimuthDegrees:0});
  const two=new Covariance({...profile,rangeKm:32,crossRangeKm:8,azimuthDegrees:90});
  const a={x:0,y:0,elevation:0};
  const b={x:9,y:0,elevation:400};
  const c={x:0,y:9,elevation:20};
  assert.ok(one.value(a,b)>one.value(a,c));
  tolerance(one.value(a,b),two.value(a,c));
  tolerance(one.value(a,c),two.value(a,b));
  assert.equal(one.value(a,a),profile.sill);
  assert.equal(one.distance(a,b),9);
  assert.equal(one.value(a,b),one.value(b,a));
});

test('ordinary constraints preserve a constant after restoring the target elevation',()=>{
  const raw=input();
  for(const row of raw.observations) {
    if(row.temperature!==null) {
      row.temperature=17+profile.lapsePerKm*raw.stations.find(s=>s.id===row.station)!.elevation/1000;
    }
  }
  const obs=new Observations(readDataset(raw));
  const engine=new Predictor(obs.frame(times[0]),profile);
  for(const elevation of [0,50,400,1600]) {
    const prediction=engine.evaluate({x:4,y:3,elevation});
    assert.ok(usable(prediction));
    tolerance(prediction.temperature,17+profile.lapsePerKm*elevation/1000);
    tolerance(prediction.contributions.reduce((n,p)=>n+p.weight,0),1);
    assert.ok(prediction.contributions.every(p=>p.station!=='Z'));
    assert.ok(prediction.variance>=0);
  }
  const state=engine.metrics();
  assert.equal(state.misses,1);
  assert.equal(state.hits,3);
  assert.equal(state.resident,1);
});

test('increasing observation noise diminishes the corresponding local measurement weight',()=>{
  const raw=input();
  const target={x:0,y:0,elevation:100};
  const normal=new Predictor(data().frame(times[0]),profile).evaluate(target);
  raw.stations.find(s=>s.id==='A')!.noise=20;
  const high=new Predictor(new Observations(readDataset(raw)).frame(times[0]),profile).evaluate(target);
  assert.ok(usable(normal) && usable(high));
  const old=normal.contributions.find(row=>row.station==='A')!;
  const next=high.contributions.find(row=>row.station==='A')!;
  assert.ok(next.weight<old.weight);
  assert.ok(high.deviation>normal.deviation);
  tolerance(next.adjusted,next.reading);
  assert.equal(next.variance,20);
  assert.equal(old.variance,.04);
});

test('missing observation, unsupported target and uncertain estimate have distinct meanings',()=>{
  const obs=data();
  const frame=obs.frame(times[1]);
  const engine=new Predictor(frame,{...profile,maxStdDev:.01});
  const point={x:3,y:3,elevation:200};
  const answer=engine.evaluate(point);
  assert.ok(usable(answer));
  assert.equal(answer.state,'uncertain');
  assert.equal(answer.contributions.some(row=>row.station==='Z'),false);
  assert.deepEqual(frame.missing,['Z']);
  assert.deepEqual(engine.evaluate({x:94,y:93,elevation:0}),{state:'unsupported',available:0});
  assert.deepEqual(engine.evaluate(null),{state:'outside',available:0});
});

test('frame signatures ignore retransmission order and reject conflicting duplicates',()=>{
  const raw=input();
  const first=data();
  raw.observations.reverse();
  raw.stations.reverse();
  const second=new Observations(readDataset(raw));
  assert.equal(first.signature,second.signature);
  assert.equal(first.duplicates,1);
  assert.deepEqual(first.frame(times[0]),second.frame(times[0]));
  const wrong=raw.observations[0];
  raw.observations.push({...wrong,temperature:80});
  assert.throws(()=>new Observations(readDataset(raw)),/同站同一时刻/);
});

test('invalid geometry, a non-null missing row and inconsistent point contracts are rejected',()=>{
  const raw=input();
  assert.throws(()=>readDataset({...raw,grid:{...raw.grid,terrain:[12]}}),/条目数量/);
  assert.throws(()=>readDataset({...raw,stations:[raw.stations[0],raw.stations[0]]}),/重复站点/);
  assert.throws(()=>readDataset({...raw,observations:[{...raw.observations[0],quality:'missing'}]}),/必须用 null/);
  assert.throws(()=>readDataset({...raw,observations:[{...raw.observations[0],station:'unknown'}]}),/未注册/);
  assert.throws(()=>readDataset({...raw,observations:[{...raw.observations[0],time:'2026-02-30T00:00:00Z'}]}),/时间无效/);
  assert.throws(()=>readModel({...profile,minNeighbors:6}),/minNeighbors/);
  assert.throws(()=>readModel({...profile,rangeKm:0}),/rangeKm/);
});

test('gridded results are invariant to block layout and cache policy but counters are not',()=>{
  const obs=data();
  const full=surface(obs,profile,times[0],{tile:30,cache:200});
  const scarce=surface(obs,profile,times[0],{tile:1,cache:0});
  const small=surface(obs,profile,times[0],{tile:3,cache:2});
  assert.equal(full.resultHash,scarce.resultHash);
  assert.equal(full.resultHash,small.resultHash);
  assert.deepEqual(full.values,small.values);
  assert.deepEqual(full.counts,scarce.counts);
  assert.equal(full.counts.outside,2);
  assert.equal(scarce.stats.hits,0);
  assert.equal(scarce.stats.resident,0);
  assert.equal(scarce.stats.tiles,35);
  assert.ok(full.stats.hits>0);
  assert.ok(small.stats.resident<=2);
  assert.equal([...tiles(full.grid,3)].length,6);
  assert.equal(full.duplicateReadings,1);
});

test('preview keeps absolute coordinates and follows the same point estimate',()=>{
  const obs=data();
  const result=surface(obs,profile,times[0]);
  const piece=extract(result,{x:2,y:1,columns:2,rows:2});
  assert.equal(piece.values.length,4);
  assert.deepEqual(piece.values.map(p=>[p.col,p.row]),[[2,1],[3,1],[2,2],[3,2]]);
  const position=cell(result.grid,9)!;
  const estimate=explain(obs,profile,times[0],position).prediction;
  assert.ok(usable(estimate));
  assert.equal(piece.values[0].value!.value,estimate.temperature);
  assert.equal(piece.values[0].value!.deviation,estimate.deviation);
  assert.equal(piece.source,result.resultHash);
  assert.throws(()=>extract(result,{x:6,y:0,columns:2,rows:1}),/window.columns/);
});

test('coverage identifies one-sided support and zero-order station geometry',()=>{
  const obs=data();
  const frame=obs.frame(times[0]);
  const inside=at(frame,profile,{x:5,y:5,elevation:100},190);
  assert.equal(inside.status,'spread');
  assert.ok(inside.angleGap!<=190);
  const corner=at(frame,profile,{x:-3,y:-3,elevation:100},190);
  assert.equal(corner.status,'one-sided');
  assert.ok(corner.angleGap!>190);
  const empty=at(frame,profile,{x:250,y:190,elevation:0},190);
  assert.equal(empty.status,'no-samples');
  assert.equal(empty.nearest,null);
  const strip=coverage(obs,profile,times[1],{box:{row:0,col:1,rows:2,columns:3}});
  assert.equal(strip.rows.length,6);
  assert.equal(strip.counts.outside,1);
  assert.deepEqual(strip.missing,['Z']);
});

test('sensitivity uses alternative real stations and indicates when dropping one makes a target impossible',()=>{
  const obs=data();
  const target={x:4,y:4,elevation:300};
  const forecast=sensitivity(obs,profile,times[0],target,0);
  assert.ok(usable(forecast.baseline));
  assert.equal(forecast.affected.length,5);
  assert.ok(forecast.affected.every(x=>x.alternates.length===1));
  assert.ok(forecast.maximumChange!>0);
  const required=sensitivity(obs,{...profile,neighbors:3,minNeighbors:3,horizonKm:11},times[0],
    {x:0,y:0,elevation:100},0);
  assert.equal(required.affected.filter(r=>r.displacement===null).length,3);
  assert.equal(required.maximumChange,null);
});

test('altitude bounds include all supplied endpoints and reject unsupported elevation changes',()=>{
  const obs=data();
  const target={x:4,y:4,elevation:800};
  const summary=altitudeRange(obs,profile,times[0],target,{minLapse:-9,maxLapse:-4,offsets:[-100,0,300]});
  assert.equal(summary.changes.length,3);
  assert.ok(summary.changes.every(row=>row.interval!==null && row.interval[0]<=row.interval[1]));
  const points=summary.changes.flatMap(row=>row.interval??[]);
  assert.deepEqual(summary.wholeRange,[Math.min(...points),Math.max(...points)]);
  assert.throws(()=>altitudeRange(obs,profile,times[0],target,{minLapse:-9,maxLapse:-4,offsets:[-9999]}),/target elevation/);
});

test('model difference and contribution summaries expose changed station membership',()=>{
  const obs=data();
  const first=surface(obs,profile,times[0]);
  const next=surface(obs,{...profile,id:'short',neighbors:3},times[0]);
  const compared=compareSurfaces(first,next,.01,[{id:'corner',row:0,column:0,rows:2,columns:2}]);
  assert.equal(compared.whole.counts.outside,2);
  assert.ok(compared.whole.support.some(item=>item.removed>0));
  assert.equal(compared.groups[0].area.id,'corner');
  const uses=contributors(first);
  assert.equal(uses.overGrid,first.counts.estimated+first.counts.uncertain);
  assert.equal(uses.stationContributions,uses.stations.reduce((n,row)=>n+row.cells,0));
  assert.ok(uses.stations.every(row=>row.cells===row.uncertain+row.certain));
  assert.throws(()=>compareSurfaces(first,surface(obs,profile,times[1]),.1),/同时间/);
});

test('summary reports unmeasured types without inventing quantiles',()=>{
  const empty=surface(data(),{...profile,horizonKm:.01},times[0]);
  assert.equal(empty.counts.unsupported,33);
  assert.equal(statistics(empty).verifiedQuantiles.length,5);
  assert.ok(statistics(empty).verifiedQuantiles.every(row=>row===null));
  assert.deepEqual(quantiles([6,1,10],[0,.5,.75,1]),[1,6,8,10]);
  assert.throws(()=>quantiles([1],[-1]),/分位数/);
});
