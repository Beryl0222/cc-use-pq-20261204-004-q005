
import { integer, number, ordered, requireThat, type Model, type Station } from '../data/contract.js';
import { type Observations, type Sample } from '../data/samples.js';
import { Predictor,usable } from '../operator/kriging.js';
import { quantiles } from '../operator/surface.js';

type Flag='unavailable'|'suspect-source'|'supported'|'warm-outlier'|'cold-outlier';

interface Residual {
  time:string;
  state:Flag;
  temperature:number|null;
  estimate:number|null;
  error:number|null;
  deviation:number|null;
  score:number|null;
  nearby:string[];
}

interface Behavior {
  maxGapHours:number;
  signal:number;
  minimum:number;
  maxTimes:number;
}

function assumed(row:Sample|undefined,time:string):Residual|null {
  if(!row || row.quality==='estimated') {
    return {time,state:row?'suspect-source':'unavailable',temperature:row?.temperature??null,estimate:null,error:null,
      deviation:null,score:null,nearby:[]};
  }
  return null;
}

function outlier(data:Observations,model:Model,station:Station,time:string,threshold:number):Residual {
  const frame=data.frame(time);
  const record=frame.samples.find(s=>s.station.id===station.id);
  const special=assumed(record,time);
  if(special) {
    return special;
  }
  const temperature=record!.temperature;
  const predictor=new Predictor(data.frame(time,new Set([station.id])),model,0);
  const prediction=predictor.evaluate(station);
  if(!usable(prediction) || prediction.state==='uncertain') {
    return {time,state:'unavailable',temperature,estimate:null,error:null,deviation:null,score:null,
      nearby:usable(prediction)?prediction.contributions.map(s=>s.station):[]};
  }
  const deviation=Math.sqrt(prediction.variance+record!.variance);
  const error=temperature-prediction.temperature;
  const score=error/deviation;
  return {time,state:score>=threshold?'warm-outlier':score<=-threshold?'cold-outlier':'supported',
    temperature,estimate:prediction.temperature,error,deviation,score,
    nearby:prediction.contributions.map(row=>row.station)};
}

interface Streak {
  from:string;
  to:string;
  state:'warm-outlier'|'cold-outlier';
  count:number;
  maximum:number;
  rangeHours:number;
}

function sequences(checks:Residual[],opts:Behavior) {
  const found:Streak[]=[];
  let run:Streak|null=null;
  const flush=()=>{
    if(run && run.count>=opts.minimum) {
      found.push(run);
    }
    run=null;
  };
  for(const row of checks) {
    if(row.state!=='cold-outlier' && row.state!=='warm-outlier') {
      flush();
      continue;
    }
    if(run && (run.state!==row.state ||
       Date.parse(row.time)-Date.parse(run.to)>opts.maxGapHours*3600_000)) {
      flush();
    }
    if(run) {
      run.to=row.time;
      run.rangeHours=(Date.parse(run.to)-Date.parse(run.from))/3600_000;
      run.maximum=Math.max(run.maximum,Math.abs(row.score!));
      run.count++;
    } else {
      run={from:row.time,to:row.time,state:row.state,count:1,maximum:Math.abs(row.score!),rangeHours:0};
    }
  }
  flush();
  return found;
}

export function surveillance(data:Observations,model:Model,requested:string[],options:Partial<Behavior>={}) {
  const opts={
    maxGapHours:number(options.maxGapHours??12,.01,200,'maxGapHours'),
    signal:number(options.signal??2.5,.1,20,'signal'),
    minimum:integer(options.minimum??2,1,64,'minimum'),
    maxTimes:integer(options.maxTimes??32,1,64,'maxTimes'),
  };
  requireThat(requested.length>=1 && requested.length<=36 && new Set(requested).size===requested.length,
    'stations','需要一至 36 个不重复站点');
  requireThat(data.times.length<=opts.maxTimes,'times','超过巡查时段数上限，可拆分输入');
  const dictionary=new Map(data.dataset.stations.map(s=>[s.id,s]));
  const stations=ordered(requested).map(id=>{
    const station=dictionary.get(id);
    requireThat(station,'station','未登记 '+id);
    const values=data.times.map(time=>outlier(data,model,station,time,opts.signal));
    const error=values.flatMap(row=>row.error===null?[]:[row.error]);
    const count:Record<Flag,number>={unavailable:0,'suspect-source':0,supported:0,'warm-outlier':0,'cold-outlier':0};
    for(const row of values) {
      count[row.state]++;
    }
    return {id,zone:station.zone,count,values,runs:sequences(values,opts),
      medianBias:quantiles(error,[.5])[0],standardized:quantiles(values.flatMap(row=>row.score===null?[]:[row.score]),[.1,.5,.9])};
  });
  return {source:data.signature,profile:model.id,times:data.times,options:opts,stations};
}
