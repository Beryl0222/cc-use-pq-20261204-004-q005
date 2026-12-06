
import type { Point } from '../data/contract.js';
import { type LayerPlan,layerHorizontalWeight } from './plan.js';
import type { LayerAnalysis } from './evidence.js';

/**
 * 垂直层口径：把站点读数沿高度校正到目标点。
 * 约定与原 Predictor 一致：lapse = dT/dz（°C/km），
 * 校正量 = ∫ lapse dz（z 以公里计），逆温层 lapse 为正。
 */
export interface VerticalBasis {
  readonly id:string;
  readonly basis:'default-parameter'|'layer-evidence'|'span-evidence';
  /** 支撑该口径的可靠层编号（用于报告与冲突归因）。 */
  readonly evidenceIds?:readonly string[];
  /** 目标水平位置 (x,y)、海拔 zM 处的混合垂直梯度。 */
  lapseAt(x:number,y:number,zM:number):number;
  /** 把 from 处的读数校正到 to 海拔所需的温度增量（°C）。 */
  correction(from:Point,to:Point):number;
}

/** 原始默认参数：全高度单一递减率，与旧 Predictor 的校正逐位一致。 */
export class ConstantProfile implements VerticalBasis {
  readonly basis='default-parameter' as const;
  constructor(readonly id:string,readonly lapsePerKm:number) {}
  lapseAt(_x:number,_y:number,_zM:number):number {
    return this.lapsePerKm;
  }
  correction(from:Point,to:Point):number {
    return this.lapsePerKm*(to.elevation-from.elevation)/1000;
  }
}

/** 单个合并层解释：用站点拟合出的单一梯度贯穿整段校正。 */
export class SpanProfile implements VerticalBasis {
  readonly basis='span-evidence' as const;
  constructor(readonly id:string,readonly evidenceIds:string[],readonly lapsePerKm:number) {}
  lapseAt(_x:number,_y:number,_zM:number):number {
    return this.lapsePerKm;
  }
  correction(from:Point,to:Point):number {
    return this.lapsePerKm*(to.elevation-from.elevation)/1000;
  }
}

/**
 * 标记分层剖面：只使用当时证据可靠的层拟合梯度；同一高度被多个
 * 可靠层覆盖时，按目标点的水平软权重混合；没有可靠层覆盖的高度段
 * 回落到模型默认递减率。水平权重在分区边界上连续过渡，不产生硬跳变。
 */
export class LayeredProfile implements VerticalBasis {
  readonly basis='layer-evidence' as const;
  readonly evidenceIds:string[];
  private readonly slopes=new Map<string,number>();

  constructor(readonly id:string,readonly plan:LayerPlan,analysis:LayerAnalysis,
    readonly fallbackLapsePerKm:number,onlyLayerId?:string) {
    for(const row of analysis.evidence) {
      if(row.status==='reliable' && row.slopePerKm!==null &&
        (onlyLayerId===undefined || row.id===onlyLayerId)) {
        this.slopes.set(row.id,row.slopePerKm);
      }
    }
    this.evidenceIds=[...this.slopes.keys()];
  }

  reliableLayerIds():string[] {
    return [...this.slopes.keys()];
  }

  lapseAt(x:number,y:number,zM:number):number {
    let weight=0;
    let weighted=0;
    for(const layer of this.plan.layers) {
      if(zM<layer.lowerM || zM>layer.upperM) {
        continue;
      }
      const slope=this.slopes.get(layer.id);
      if(slope===undefined) {
        continue;
      }
      const horizontal=layerHorizontalWeight(this.plan,layer,x,y);
      if(horizontal<=0) {
        continue;
      }
      weight+=horizontal;
      weighted+=horizontal*slope;
    }
    if(weight<=0) {
      return this.fallbackLapsePerKm;
    }
    return weighted/weight;
  }

  correction(from:Point,to:Point):number {
    const deltaM=to.elevation-from.elevation;
    if(deltaM===0) {
      return 0;
    }
    const direction=deltaM>0?1:-1;
    const low=Math.min(from.elevation,to.elevation);
    const high=Math.max(from.elevation,to.elevation);
    // 收集标记层边界作为积分断点，保证每段内梯度口径不变。
    const breaks=[low];
    for(const layer of this.plan.layers) {
      for(const bound of [layer.lowerM,layer.upperM]) {
        if(bound>low && bound<high) {
          breaks.push(bound);
        }
      }
    }
    breaks.sort((a,b)=>a-b);
    let total=0;
    for(let i=0;i<breaks.length-1;i++) {
      const segmentLow=breaks[i];
      const segmentHigh=breaks[i+1];
      const mid=(segmentLow+segmentHigh)/2;
      const lapse=this.lapseAt(to.x,to.y,mid);
      total+=direction*lapse*((segmentHigh-segmentLow)/1000);
    }
    return total;
  }
}

/** 为一次路线复核组装全部候选垂直口径（默认 + 分段融合 + 单一层解释 + 可靠合并层）。 */
export function buildProfiles(plan:LayerPlan,analysis:LayerAnalysis,defaultLapse:number):VerticalBasis[] {
  const profiles:VerticalBasis[]=[
    new ConstantProfile('default',defaultLapse),
    new LayeredProfile('layered',plan,analysis,defaultLapse),
  ];
  for(const row of analysis.evidence) {
    if(row.status==='reliable') {
      profiles.push(new LayeredProfile('layer:'+row.id,plan,analysis,defaultLapse,row.id));
    }
  }
  for(const span of analysis.spans) {
    if(span.reliable) {
      profiles.push(new SpanProfile(span.id,span.layerIds,span.slopePerKm));
    }
  }
  return profiles;
}

/** 用同一组普通克里金权重，在换一套垂直校正后重算目标温度。 */
export function reweightedTemperature(
  weights:readonly number[],readings:readonly number[],
  stations:readonly Point[],target:Point,profile:VerticalBasis,
):number {
  let total=0;
  for(let i=0;i<weights.length;i++) {
    const correction=profile.correction(stations[i],target);
    total+=weights[i]*(readings[i]+correction);
  }
  return total;
}
