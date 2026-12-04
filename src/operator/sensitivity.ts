
import { number, requireThat, type Model, type Point } from '../data/contract.js';
import { type Observations } from '../data/samples.js';
import { Predictor,usable } from './kriging.js';

interface Margin {
  station:string;
  temperature:number|null;
  deviation:number|null;
  displacement:number|null;
  state:string;
  alternates:string[];
}

function dropScan(data:Observations,model:Model,time:string,target:Point) {
  const baseline=new Predictor(data.frame(time),model,0).evaluate(target);
  if(!usable(baseline)) {
    return {baseline,affected:[],maximumChange:null};
  }
  const original=new Set(baseline.contributions.map(row=>row.station));
  const affected:Margin[]=[];
  let largest=0;
  for(const name of original) {
    const predicted=new Predictor(data.frame(time,new Set([name])),model,0).evaluate(target);
    if(!usable(predicted)) {
      affected.push({station:name,temperature:null,deviation:null,displacement:null,state:predicted.state,alternates:[]});
      continue;
    }
    const displacement=predicted.temperature-baseline.temperature;
    largest=Math.max(largest,Math.abs(displacement));
    affected.push({station:name,temperature:predicted.temperature,deviation:predicted.deviation,
      displacement,state:predicted.state,alternates:predicted.contributions.map(row=>row.station).filter(id=>!original.has(id))});
  }
  affected.sort((a,b)=>Number(b.displacement===null)-Number(a.displacement===null) ||
    Math.abs(b.displacement??0)-Math.abs(a.displacement??0) || a.station.localeCompare(b.station,'en'));
  return {baseline,affected,maximumChange:affected.every(row=>row.displacement===null)?null:largest};
}

export function sensitivity(data:Observations,model:Model,time:string,target:Point,tolerance:number) {
  number(tolerance,0,100,'tolerance');
  const result=dropScan(data,model,time,target);
  const warnings=result.affected.filter(row=>row.displacement===null || Math.abs(row.displacement)>tolerance);
  return {data:data.signature,model:model.id,time,target,tolerance, ...result,warnings};
}

interface Bounds {
  minLapse:number;
  maxLapse:number;
  offsets:number[];
}

function vary(data:Observations,model:Model,time:string,target:Point,limits:Bounds) {
  const {minLapse,maxLapse,offsets}=limits;
  number(minLapse,-20,10,'minLapse');
  number(maxLapse,minLapse,10,'maxLapse');
  requireThat(offsets.length>=1 && offsets.length<=7,'offsets','需要 1 至 7 个高度偏移');
  const changes=[];
  for(const elevation of offsets) {
    const adjusted={...target,elevation:number(target.elevation+elevation,-500,9000,'target elevation')};
    const low=new Predictor(data.frame(time),{...model,lapsePerKm:minLapse},0).evaluate(adjusted);
    const high=new Predictor(data.frame(time),{...model,lapsePerKm:maxLapse},0).evaluate(adjusted);
    const interval=usable(low) && usable(high) ?
      [Math.min(low.temperature,high.temperature),Math.max(low.temperature,high.temperature)] : null;
    changes.push({offset:elevation,at:adjusted.elevation,interval,low:low.state,high:high.state});
  }
  return changes;
}

export function altitudeRange(data:Observations,model:Model,time:string,target:Point,limits:Bounds) {
  const changes=vary(data,model,time,target,limits);
  const values=changes.flatMap(entry=>entry.interval??[]);
  return {source:data.signature,model:model.id,time,target,limits,changes,
    wholeRange:values.length?[Math.min(...values),Math.max(...values)]:null};
}
