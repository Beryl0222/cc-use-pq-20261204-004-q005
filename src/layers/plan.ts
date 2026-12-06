
import { identifier,number,object,ordered,records,requireThat } from '../data/contract.js';

/**
 * 海拔温度层标记（县域层位计划）。
 *
 * 观测员用一份 JSON 说明：县域内哪些地点（分区几何）、哪些高度段可能存在
 * 多个温度层（例如谷底冷空气层与半山逆温暖层）。标记只是待核查的假设，
 * 哪些高度段有可靠证据由 evidence.ts 按当时同时可用的站点判定。
 */

export type Geometry =
  | { type:'polygon'; points:[number,number][] }
  | { type:'circle'; x:number; y:number; radiusKm:number }
  | { type:'box'; x:number; y:number; width:number; height:number };

export interface Region {
  id:string;
  geometry:Geometry | null;
}

export interface LayerRule {
  id:string;
  name:string | null;
  /** 允许该层生效的分区编号（对应 Region.id，也对应站点 zone 标签）。 */
  regions:string[];
  /** 高度段上下界，米；null 表示沿用合同允许的 -500 / 9000 边界。 */
  lowerM:number;
  upperM:number;
  /** 观测员标记的候选垂直梯度 dT/dz（°C/km），逆温为正。仅作先验与符号对照。 */
  lapsePerKm:number;
}

export interface LayerEvidenceOptions {
  minStations:number;
  minSpreadM:number;
  z:number;
  maxResidualC:number;
  pairSpreadM:number;
}

export interface LayerPlan {
  id:string;
  name:string;
  /** 分区边界两侧的水平软过渡宽度（公里），避免密度不同造成硬切跳变。 */
  blendKm:number;
  evidence:LayerEvidenceOptions;
  regions:Region[];
  layers:LayerRule[];
}

const MIN_ELEVATION=-500;
const MAX_ELEVATION=9000;

function pair(value:unknown,field:string):[number,number] {
  requireThat(Array.isArray(value) && value.length===2,field,'需要 [x,y] 坐标对');
  return [number(value[0],-10000,10000,field+' x'),number(value[1],-10000,10000,field+' y')];
}

function geometry(value:unknown,field:string):Geometry {
  const raw=object(value,field);
  const kind=raw.type;
  if(kind==='polygon') {
    const points=records(raw.points,3,64,field+'.points').map((item,i)=>pair(item,field+'.points['+i+']'));
    return {type:'polygon',points};
  }
  if(kind==='circle') {
    return {type:'circle',x:number(raw.x,-10000,10000,field+'.x'),y:number(raw.y,-10000,10000,field+'.y'),
      radiusKm:number(raw.radiusKm,.001,500,field+'.radiusKm')};
  }
  if(kind==='box') {
    const x=number(raw.x,-10000,10000,field+'.x');
    const y=number(raw.y,-10000,10000,field+'.y');
    const width=number(raw.width,.001,500,field+'.width');
    const height=number(raw.height,.001,500,field+'.height');
    requireThat(x+width<=10000 && y+height<=10000,field,'几何坐标超出范围');
    return {type:'box',x,y,width,height};
  }
  requireThat(false,field+'.type','几何类型只能是 polygon、circle 或 box');
}

export function readLayerPlan(input:unknown):LayerPlan {
  const raw=object(input,'层标记');
  const id=identifier(raw.id,'layers.id');
  const name=typeof raw.name==='string' && raw.name.trim()?raw.name.trim().slice(0,80):id;
  const blendKm=number(raw.blendKm??1.5,.01,50,'blendKm');
  const ev=object(raw.evidence??{},'evidence');
  const evidence:LayerEvidenceOptions={
    minStations:integerish(ev.minStations??2,1,10,'evidence.minStations'),
    minSpreadM:number(ev.minSpreadM??150,0,5000,'evidence.minSpreadM'),
    z:number(ev.z??1.96,.1,8,'evidence.z'),
    maxResidualC:number(ev.maxResidualC??2.5,.01,100,'evidence.maxResidualC'),
    pairSpreadM:number(ev.pairSpreadM??200,50,5000,'evidence.pairSpreadM'),
  };
  const regions=records(raw.regions,1,64,'regions').map((item,i)=>{
    const row=object(item,'regions['+i+']');
    const regionId=identifier(row.id,'region.id');
    return {id:regionId,geometry:row.geometry===undefined?null:geometry(row.geometry,'region '+regionId)};
  });
  const regionIds=new Set(regions.map(r=>r.id));
  requireThat(regionIds.size===regions.length,'regions','分区编号重复');
  const layers=records(raw.layers,1,32,'layers').map((item,i)=>{
    const row=object(item,'layers['+i+']');
    const layerId=identifier(row.id,'layer.id');
    const regionList=records(row.regions,1,32,'layer.regions')
      .map(value=>identifier(value,'layer.regions'));
    requireThat(new Set(regionList).size===regionList.length,'layer.regions','同一层重复引用分区');
    requireThat(regionList.every(rid=>regionIds.has(rid)),'layer.regions','层引用了未登记分区');
    const lowerM=row.lowerM===null || row.lowerM===undefined?MIN_ELEVATION:
      number(row.lowerM,MIN_ELEVATION,MAX_ELEVATION,'layer.lowerM');
    const upperM=row.upperM===null || row.upperM===undefined?MAX_ELEVATION:
      number(row.upperM,MIN_ELEVATION,MAX_ELEVATION,'layer.upperM');
    requireThat(lowerM<upperM,'layer.altitude','高度段下界必须小于上界');
    const lapsePerKm=number(row.lapsePerKm??0,-30,30,'layer.lapsePerKm');
    return {id:layerId,name:typeof row.name==='string'?row.name.slice(0,80):null,
      regions:regionList,lowerM,upperM,lapsePerKm};
  });
  const layerIds=new Set(layers.map(l=>l.id));
  requireThat(layerIds.size===layers.length,'layers','层编号重复');
  return {id,name,blendKm,evidence,regions,layers};
}

function integerish(value:unknown,floor:number,ceiling:number,field:string):number {
  const n=number(value,floor,ceiling,field);
  requireThat(Number.isSafeInteger(n),field,'需要整数');
  return n;
}

/* ---------------- 几何与水平软权重 ---------------- */

export function pointInGeometry(g:Geometry,x:number,y:number):boolean {
  if(g.type==='circle') {
    return Math.hypot(x-g.x,y-g.y)<=g.radiusKm;
  }
  if(g.type==='box') {
    return x>=g.x && x<=g.x+g.width && y>=g.y && y<=g.y+g.height;
  }
  let inside=false;
  const pts=g.points;
  for(let i=0,j=pts.length-1;i<pts.length;j=i++) {
    const [xi,yi]=pts[i];
    const [xj,yj]=pts[j];
    if(((yi>y)!==(yj>y)) && x<(xj-xi)*(y-yi)/(yj-yi)+xi) {
      inside=!inside;
    }
  }
  return inside;
}

function distanceToSegment(px:number,py:number,ax:number,ay:number,bx:number,by:number):number {
  const dx=bx-ax;
  const dy=by-ay;
  const length2=dx*dx+dy*dy;
  const t=length2===0?0:Math.max(0,Math.min(1,((px-ax)*dx+(py-ay)*dy)/length2));
  return Math.hypot(px-(ax+t*dx),py-(ay+t*dy));
}

/**
 * 到区域边界的有符号距离（公里）：区域内为到最近边界的正距离，
 * 区域外为到边界的负距离。多边形用线段距离 + 射线包含判定。
 */
export function signedBoundaryDistance(g:Geometry,x:number,y:number):number {
  if(g.type==='circle') {
    return g.radiusKm-Math.hypot(x-g.x,y-g.y);
  }
  if(g.type==='box') {
    const dx=Math.max(g.x-x,0,x-(g.x+g.width));
    const dy=Math.max(g.y-y,0,y-(g.y+g.height));
    const outside=Math.hypot(dx,dy);
    if(outside>0) {
      return -outside;
    }
    return Math.min(x-g.x,g.x+g.width-x,y-g.y,g.y+g.height-y);
  }
  let edgeDistance=Infinity;
  const pts=g.points;
  for(let i=0;i<pts.length;i++) {
    const [ax,ay]=pts[i];
    const [bx,by]=pts[(i+1)%pts.length];
    edgeDistance=Math.min(edgeDistance,distanceToSegment(x,y,ax,ay,bx,by));
  }
  return pointInGeometry(g,x,y)?edgeDistance:-edgeDistance;
}

export function smoothStep(t:number):number {
  const v=Math.max(0,Math.min(1,t));
  return v*v*(3-2*v);
}

/** 单个分区在目标点的软归属度 [0,1]，边界两侧 blendKm 内平滑过渡。 */
export function regionMembership(region:Region,x:number,y:number,blendKm:number):number {
  if(!region.geometry) {
    return 0;
  }
  const sdf=signedBoundaryDistance(region.geometry,x,y);
  return smoothStep(0.5+sdf/blendKm);
}

export function regionMemberships(plan:LayerPlan,x:number,y:number):Record<string,number> {
  const out:Record<string,number>={};
  for(const region of plan.regions) {
    out[region.id]=regionMembership(region,x,y,plan.blendKm);
  }
  return out;
}

/** 一条层规则在目标水平位置的综合权重（多个允许分区取软归属之和并截断）。 */
export function layerHorizontalWeight(plan:LayerPlan,layer:LayerRule,x:number,y:number):number {
  let sum=0;
  for(const rid of layer.regions) {
    const region=plan.regions.find(r=>r.id===rid);
    if(region) {
      sum+=regionMembership(region,x,y,plan.blendKm);
    }
  }
  return Math.max(0,Math.min(1,sum));
}

export function classifyRegion(plan:LayerPlan,x:number,y:number):{id:string|null;weights:Record<string,number>} {
  const weights=regionMemberships(plan,x,y);
  // 取软归属最大的分区；边界正上方出现平局时按编号确定性地选择，
  // 使落在分界线上的路线拐点仍参与跨越事件统计。
  let best:string|null=null;
  let bestWeight=-1;
  for(const id of ordered(Object.keys(weights))) {
    const w=weights[id];
    if(w>bestWeight) {
      best=id;
      bestWeight=w;
    }
  }
  return {id:best,weights};
}
