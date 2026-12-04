
import type { Model,Point } from '../data/contract.js';
import type { Frame,Sample } from '../data/samples.js';
import { dot,factor,solve,SingularMatrix,type Factor } from './matrix.js';

interface Member {
  sample:Sample;
  distance:number;
}

interface Prepared {
  factor:Factor;
  ones:Float64Array;
  total:number;
  jitter:number;
}

export interface Contribution {
  station:string;
  distance:number;
  weight:number;
  reading:number;
  adjusted:number;
  variance:number;
}

export type Prediction =
  | {state:'outside'|'unsupported'|'unstable'; available:number}
  | {state:'estimated'|'uncertain'; available:number; temperature:number; variance:number;
      deviation:number; contributions:Contribution[]; jitter:number; conditionHint:number};

export class Covariance {
  private readonly sin:number;
  private readonly cos:number;

  constructor(readonly settings:Model) {
    const theta=settings.azimuthDegrees*Math.PI/180;
    this.sin=Math.sin(theta);
    this.cos=Math.cos(theta);
  }

  distance(a:Point,b:Point):number {
    return Math.hypot(a.x-b.x,a.y-b.y);
  }

  value(a:Point,b:Point):number {
    const x=a.x-b.x;
    const y=a.y-b.y;
    const along=(x*this.cos+y*this.sin)/this.settings.rangeKm;
    const across=(-x*this.sin+y*this.cos)/this.settings.crossRangeKm;
    const distance=Math.hypot(along,across)*Math.sqrt(3);
    return this.settings.sill*(1+distance)*Math.exp(-distance);
  }
}

function covarianceMatrix(group:Sample[],kernel:Covariance,jitter:number):Float64Array {
  const size=group.length;
  const out=new Float64Array(size*size);
  for(let row=0;row<size;row++) {
    const first=group[row];
    for(let col=0;col<row;col++) {
      const value=kernel.value(first.station,group[col].station);
      out[row*size+col]=value;
      out[col*size+row]=value;
    }
    out[row*size+row]=kernel.settings.sill+kernel.settings.nugget+first.variance+jitter;
  }
  return out;
}

function prepare(group:Sample[],kernel:Covariance):Prepared {
  const one=new Float64Array(group.length).fill(1);
  for(const jitter of [0,1e-10*kernel.settings.sill,1e-8*kernel.settings.sill]) {
    try {
      const decomposition=factor(covarianceMatrix(group,kernel,jitter),group.length);
      const ones=solve(decomposition,one);
      const total=dot(one,ones);
      if(total>0 && Number.isFinite(total)) {
        return {factor:decomposition,ones,total,jitter};
      }
    } catch(error) {
      if(!(error instanceof SingularMatrix)) {
        throw error;
      }
    }
  }
  throw new SingularMatrix('站点组合无法稳定求解');
}

export class Predictor {
  private readonly kernel:Covariance;
  private readonly cache=new Map<string,Prepared>();
  private hits=0;
  private misses=0;

  constructor(readonly frame:Frame,readonly model:Model,private readonly cacheLimit=128) {
    this.kernel=new Covariance(model);
  }

  private neighbors(point:Point):Member[] {
    return this.frame.samples.map(sample=>({sample,distance:this.kernel.distance(point,sample.station)}))
      .filter(row=>row.distance<=this.model.horizonKm)
      .sort((a,b)=>a.distance-b.distance || a.sample.station.id.localeCompare(b.sample.station.id,'en'))
      .slice(0,this.model.neighbors);
  }

  private system(group:Sample[]):Prepared {
    const key=group.map(row=>row.station.id).join('/');
    const current=this.cache.get(key);
    if(current) {
      this.hits++;
      this.cache.delete(key);
      this.cache.set(key,current);
      return current;
    }
    this.misses++;
    const built=prepare(group,this.kernel);
    if(this.cacheLimit>0) {
      this.cache.set(key,built);
      if(this.cache.size>this.cacheLimit) {
        const evict=this.cache.keys().next();
        if(!evict.done) {
          this.cache.delete(evict.value);
        }
      }
    }
    return built;
  }

  evaluate(point:Point|null):Prediction {
    if(!point) {
      return {state:'outside',available:0};
    }
    const nearby=this.neighbors(point);
    if(nearby.length<this.model.minNeighbors) {
      return {state:'unsupported',available:nearby.length};
    }
    // Fix matrix order independently of the order in which the target found
    // its neighbors. Equal member sets then reuse a single factorization.
    nearby.sort((a,b)=>a.sample.station.id.localeCompare(b.sample.station.id,'en'));
    const group=nearby.map(item=>item.sample);
    let prep:Prepared;
    try {
      prep=this.system(group);
    } catch(error) {
      if(error instanceof SingularMatrix) {
        return {state:'unstable',available:nearby.length};
      }
      throw error;
    }
    const rhs=Float64Array.from(group,row=>this.kernel.value(point,row.station));
    const weights=solve(prep.factor,rhs);
    const correction=(1-weights.reduce((n,x)=>n+x,0))/prep.total;
    const observations=new Float64Array(group.length);
    const contributions=nearby.map(({sample,distance},i)=>{
      weights[i]+=prep.ones[i]*correction;
      const difference=(point.elevation-sample.station.elevation)/1000;
      observations[i]=sample.temperature+this.model.lapsePerKm*difference;
      return {station:sample.station.id,distance,weight:weights[i],reading:sample.temperature,
        adjusted:observations[i],variance:sample.variance};
    });
    // Error variance of predicting the latent temperature, not a new
    // station measurement. The ordinary-mean constraint adds a penalty.
    const variance=this.model.sill-dot(rhs,weights)+correction;
    const tolerance=this.model.sill*1e-8;
    if(variance < -tolerance || !Number.isFinite(variance) || weights.some(n=>!Number.isFinite(n))) {
      return {state:'unstable',available:nearby.length};
    }
    const deviation=Math.sqrt(Math.max(0,variance));
    return {
      state:deviation>this.model.maxStdDev?'uncertain':'estimated',
      available:group.length,
      temperature:dot(weights,observations),
      variance:Math.max(0,variance),
      deviation,
      contributions,
      jitter:prep.jitter,
      conditionHint:prep.factor.conditionHint,
    };
  }

  metrics() {
    return {hits:this.hits,misses:this.misses,resident:this.cache.size};
  }
}

export function usable(prediction:Prediction):prediction is Extract<Prediction,{temperature:number}> {
  return prediction.state==='estimated' || prediction.state==='uncertain';
}
