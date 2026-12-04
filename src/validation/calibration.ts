
import { integer,number,ordered,requireThat,type Model } from '../data/contract.js';
import { hash,type Observations } from '../data/samples.js';
import { validation } from './cross.js';
import { quantiles } from '../operator/surface.js';

interface Reading {
  time:string;
  zone:string;
  station:string;
  deviation:number;
  error:number;
}

interface Request {
  training:string[];
  verification:string[];
  mode:'station'|'zone';
  coverage:number;
  minimum:number;
  minScale:number;
  maxScale:number;
}

class IntervalQuality {
  count=0;
  contained=0;
  squared=0;
  absolute=0;
  widths=0;
  maximum=0;
  readonly scores:number[]=[];

  add(row:Reading,scale:number):void {
    const width=scale*row.deviation;
    const error=Math.abs(row.error);
    this.count++;
    this.contained+=Number(error<=width);
    this.widths+=2*width;
    this.squared+=error*error;
    this.absolute+=error;
    this.maximum=Math.max(this.maximum,error);
    this.scores.push(error/row.deviation);
  }

  view() {
    const n=this.count;
    return {count:n,contained:this.contained,coverage:n?this.contained/n:null,
      meanWidth:n?this.widths/n:null,rmse:n?Math.sqrt(this.squared/n):null,
      meanAbsoluteError:n?this.absolute/n:null,maximumError:n?this.maximum:null,
      scaledErrors:quantiles(this.scores,[.5,.75,.9,.95,1])};
  }
}

function timeSet(obs:Observations,times:string[],field:string):Set<string> {
  const known=new Set(obs.times);
  requireThat(times.length>=1 && times.length<=24,field,'需要一至 24 个时刻');
  const selection=new Set(times);
  requireThat(selection.size===times.length && times.every(t=>known.has(t)),field,'时刻重复或未登记');
  return selection;
}

export function configuration(obs:Observations,req:Request) {
  const training=timeSet(obs,req.training,'training');
  const verification=timeSet(obs,req.verification,'verification');
  requireThat([...verification].every(time=>!training.has(time)),'verification','拟合与核查时刻不能重叠');
  requireThat(req.mode==='station' || req.mode==='zone','mode','需要 station 或 zone');
  const minimum=integer(req.minimum,2,7200,'minimum');
  const coverage=number(req.coverage,.1,.9999,'coverage');
  const minScale=number(req.minScale,.1,8,'minScale');
  const maxScale=number(req.maxScale,minScale,30,'maxScale');
  return {training:ordered(training),verification:ordered(verification),mode:req.mode,minimum,coverage,minScale,maxScale};
}

interface Gathered {
  time:string;
  records:Reading[];
  absent:string[];
  missing:string[];
  estimated:string[];
}
function gather(obs:Observations,model:Model,time:string,mode:Request['mode']):Gathered {
  const result=validation(obs,model,time,mode);
  const records:Reading[]=[];
  const absent:string[]=[];
  const estimated:string[]=[];
  for(const row of result.results) {
    if(row.error!==null && row.deviation!==null && row.deviation>0) {
      records.push({time,station:row.station,zone:row.zone,error:row.error,deviation:row.deviation});
    } else if(row.decision==='source-estimated') {
      estimated.push(row.station);
    } else {
      absent.push(row.station);
    }
  }
  return {time,records,absent,missing:result.missing,estimated};
}

function summarize(times:Gathered[],scale:number) {
  const complete=new IntervalQuality();
  const zones=new Map<string,IntervalQuality>();
  const partitions=[];
  for(const time of times) {
    const current=new IntervalQuality();
    for(const row of time.records) {
      const zone=zones.get(row.zone)??new IntervalQuality();
      zone.add(row,scale);
      zones.set(row.zone,zone);
      current.add(row,scale);
      complete.add(row,scale);
    }
    partitions.push({time:time.time,summary:current.view(),
      absent:time.absent,missing:time.missing,estimated:time.estimated});
  }
  return {all:complete.view(),times:partitions,zones:ordered(zones.keys()).map(zone=>({zone,...zones.get(zone)!.view()}))};
}

function choose(calibrated:Reading[],target:number,limit:{minimum:number;minScale:number;maxScale:number}) {
  const errors=calibrated.map(row=>Math.abs(row.error/row.deviation)).sort((a,b)=>a-b);
  if(errors.length<limit.minimum) {
    return {state:'insufficient' as const,selected:null,support:errors.length,target,empirical:null,needed:null};
  }
  const quantileRank=Math.ceil(errors.length*target)-1;
  const needed=errors[quantileRank];
  const selected=Math.min(limit.maxScale,Math.max(limit.minScale,needed));
  const observations=errors.filter(x=>x<=selected).length;
  return {state:(observations/errors.length>=target?'estimated':'under-target') as 'estimated'|'under-target',
    selected,support:errors.length,target,empirical:observations/errors.length,needed};
}

export function calibrate(obs:Observations,model:Model,request:Request) {
  const options=configuration(obs,request);
  const training=options.training.map(time=>gather(obs,model,time,options.mode));
  const verification=options.verification.map(time=>gather(obs,model,time,options.mode));
  const result=choose(training.flatMap(time=>time.records),options.coverage,options);
  const scale=result.selected;
  return {
    data:obs.signature,model:model.id,configHash:hash({model,options}),options,
    estimate:result,
    training:scale===null?null:summarize(training,scale),
    verification:scale===null?null:summarize(verification,scale),
    sampleSizes:{training:training.map(x=>[x.time,x.records.length]),verification:verification.map(x=>[x.time,x.records.length])},
  };
}
