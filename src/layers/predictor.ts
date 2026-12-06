
import type { Model, Point } from '../data/contract.js';
import type { Frame, Sample } from '../data/samples.js';
import { Covariance } from '../operator/kriging.js';
import { dot,factor,solve,SingularMatrix,type Factor } from '../operator/matrix.js';
import type { VerticalBasis } from './profile.js';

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

export interface LayerContribution {
  station:string;
  x:number;
  y:number;
  elevation:number;
  distance:number;
  weight:number;
  reading:number;
  /** 采用当前垂直口径校正后的读数。 */
  adjusted:number;
  /** 当前口径相对原始读数的高度校正量（°C）。 */
  correction:number;
  variance:number;
}

export interface VerticalCoverage {
  covered:boolean;
  reason:'bracketed'|'above-stations'|'below-stations'|'no-contributors';
  stationElevationMinM:number|null;
  stationElevationMaxM:number|null;
}

export type LayerPrediction =
  | {state:'outside'|'unsupported'|'unstable'; available:number}
  | {state:'estimated'|'uncertain'; available:number; temperature:number; variance:number;
      deviation:number; contributions:LayerContribution[]; jitter:number; conditionHint:number;
      profile:string; vertical:VerticalCoverage};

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

/**
 * 与 operator/kriging.ts 的 Predictor 使用同一套方向核、邻站选择和普通
 * 克里金约束；唯一区别是把“单一固定递减率校正”替换为可按地点/高度
 * 平滑变化的垂直层口径。权重与方差不依赖垂直校正，因此同一邻站组
 * 可以在多个层解释之间无损重算温度。
 */
export class LayerPredictor {
  private readonly kernel:Covariance;
  private readonly cache=new Map<string,Prepared>();
  private hits=0;
  private misses=0;

  constructor(readonly frame:Frame,readonly model:Model,private readonly profile:VerticalBasis,
    private readonly cacheLimit=128) {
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

  evaluate(point:Point|null):LayerPrediction {
    if(!point) {
      return {state:'outside',available:0};
    }
    const nearby=this.neighbors(point);
    if(nearby.length<this.model.minNeighbors) {
      return {state:'unsupported',available:nearby.length};
    }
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
    const solved=solve(prep.factor,rhs);
    const meanCorrection=(1-solved.reduce((n,x)=>n+x,0))/prep.total;
    const weights=Float64Array.from(solved,(w,i)=>w+prep.ones[i]*meanCorrection);
    const contributions:LayerContribution[]=nearby.map(({sample,distance},i)=>{
      const stationPoint:Point={x:sample.station.x,y:sample.station.y,elevation:sample.station.elevation};
      const correction=this.profile.correction(stationPoint,point);
      return {station:sample.station.id,x:sample.station.x,y:sample.station.y,
        elevation:sample.station.elevation,distance,weight:weights[i],reading:sample.temperature,
        adjusted:sample.temperature+correction,correction,variance:sample.variance};
    });
    const variance=this.model.sill-dot(rhs,weights)+meanCorrection;
    const tolerance=this.model.sill*1e-8;
    if(variance < -tolerance || !Number.isFinite(variance) || weights.some(n=>!Number.isFinite(n))) {
      return {state:'unstable',available:nearby.length};
    }
    const deviation=Math.sqrt(Math.max(0,variance));
    const elevations=contributions.map(row=>row.elevation);
    const minElevation=Math.min(...elevations);
    const maxElevation=Math.max(...elevations);
    let coverageReason:VerticalCoverage['reason']='bracketed';
    if(point.elevation<minElevation) {
      coverageReason='below-stations';
    } else if(point.elevation>maxElevation) {
      coverageReason='above-stations';
    }
    const vertical:VerticalCoverage={covered:coverageReason==='bracketed',reason:coverageReason,
      stationElevationMinM:minElevation,stationElevationMaxM:maxElevation};
    return {
      state:deviation>this.model.maxStdDev?'uncertain':'estimated',
      available:group.length,temperature:dot(weights,Float64Array.from(contributions,row=>row.adjusted)),
      variance:Math.max(0,variance),deviation,contributions,jitter:prep.jitter,
      conditionHint:prep.factor.conditionHint,profile:this.profile.id,vertical,
    };
  }

  metrics() {
    return {hits:this.hits,misses:this.misses,resident:this.cache.size};
  }
}

export function layerUsable(prediction:LayerPrediction):prediction is Extract<LayerPrediction,{temperature:number}> {
  return prediction.state==='estimated' || prediction.state==='uncertain';
}
