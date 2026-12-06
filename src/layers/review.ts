
import { integer,number,requireThat,type Model,type Point } from '../data/contract.js';
import { type Observations } from '../data/samples.js';
import { locate } from '../validation/transect.js';
import {
  type LayerPlan,classifyRegion,layerHorizontalWeight,
} from './plan.js';
import {
  type LayerAnalysis,type LayerMode,assessFrame,analyzeLayers,
} from './evidence.js';
import {
  type VerticalBasis,ConstantProfile,LayeredProfile,buildProfiles,
  reweightedTemperature,
} from './profile.js';
import { LayerPredictor,layerUsable,type LayerPrediction,type VerticalCoverage } from './predictor.js';

export type LayerGradient='warming'|'cooling'|'unclear'|'unavailable'|'pending';
export type RouteMarks='outside'|'unlocated'|'suspect'|'comparable';
export type ProfileMode='auto'|'default'|'layered';

export interface PointLayerBasis {
  id:string;
  weight:number;
  status:string;
  slopePerKm:number|null;
  resolvedSign:string|null;
}

export interface LayerRoutePoint {
  index:number;
  stationing:number;
  segment:number;
  point:Point;
  status:RouteMarks;
  /** 经高度覆盖闸门后的温度；未知高度段为 null，不得参与梯度判定。 */
  temperature:number|null;
  estimateTemperature:number|null;
  estimateState:string|null;
  deviation:number|null;
  contributors:string[];
  region:string|null;
  regionWeights:Record<string,number>;
  heightCovered:boolean;
  heightReason:VerticalCoverage['reason']|'no-prediction';
  stationElevationRange:[number,number]|null;
  layers:PointLayerBasis[];
  interpretationTemperatures:Record<string,number|null>;
}

export interface InterpretationShift {
  id:string;
  basis:VerticalBasis['basis'];
  evidenceIds:string[];
  direction:Exclude<LayerGradient,'pending'>;
  slope:number|null;
  interval:[number,number]|null;
}

export interface LayerShift {
  index:number;
  direction:LayerGradient;
  reason:string|null;
  slope:number|null;
  interval:[number,number]|null;
  common:number;
  activeProfile:string;
  interpretations:InterpretationShift[];
  conflict:boolean;
  conflictIds:string[];
}

export interface BoundaryCrossing {
  index:number;
  from:string;
  to:string;
  stationing:number;
  x:number;
  y:number;
  elevation:number;
  transition:string;
}

export interface RegionCoverage {
  region:string;
  points:number;
  coveredPoints:number;
  comparablePoints:number;
  stationingFrom:number|null;
  stationingTo:number|null;
}

export interface LayerRun {
  from:number;
  to:number;
  direction:'warming'|'cooling';
  kilometers:number;
  mostExtreme:number;
  segments:number;
}

export interface LayerTransectReport {
  kind:'layer-transect';
  version:1;
  length:number;
  time:string;
  model:string;
  plan:string;
  planName:string;
  source:string;
  spacing:number;
  limit:number;
  z:number;
  minimumSegments:number;
  mode:LayerMode;
  profileModeSelection:ProfileMode;
  activeProfile:string;
  analysis:LayerAnalysis;
  profiles:{id:string;basis:VerticalBasis['basis'];evidenceIds:string[]}[];
  points:LayerRoutePoint[];
  changes:LayerShift[];
  counts:Record<LayerGradient,number>;
  runs:LayerRun[];
  boundaryCrossings:BoundaryCrossing[];
  crossingCounts:Record<string,number>;
  regionCoverage:RegionCoverage[];
  cache:{hits:number;misses:number;resident:number};
}

export interface LayerTransectOptions {
  spacing?:number;
  minimumGradient?:number;
  z?:number;
  minimumSegments?:number;
  cache?:number;
  mode?:ProfileMode;
  /** 复用已有分析（例如同一时刻多次复核）；默认现场评估。 */
  analysis?:LayerAnalysis;
}

function pointRegion(plan:LayerPlan,p:Point):{id:string|null;weights:Record<string,number>} {
  return classifyRegion(plan,p.x,p.y);
}

function buildPoint(
  node:ReturnType<typeof locate>['targets'][number],index:number,
  prediction:LayerPrediction,plan:LayerPlan,profiles:VerticalBasis[],
  stationPoints:ReadonlyMap<string,Point>,
):LayerRoutePoint {
  const base={...node,index};
  const region=pointRegion(plan,node.point);
  const layerBasis:PointLayerBasis[]=[];
  for(const layer of plan.layers) {
    const weight=layerHorizontalWeight(plan,layer,node.point.x,node.point.y);
    if(weight>1e-9 && node.point.elevation>=layer.lowerM && node.point.elevation<=layer.upperM) {
      layerBasis.push({id:layer.id,weight,status:'unknown',slopePerKm:null,resolvedSign:null});
    }
  }
  if(!layerUsable(prediction)) {
    return {
      ...base,status:prediction.state==='outside'?'outside':'unlocated',
      temperature:null,estimateTemperature:null,estimateState:prediction.state,deviation:null,
      contributors:[],region:region.id,regionWeights:region.weights,
      heightCovered:false,heightReason:'no-prediction',stationElevationRange:null,
      layers:layerBasis,interpretationTemperatures:{},
    };
  }
  const vertical=prediction.vertical;
  const interpretations:Record<string,number|null>={};
  for(const profile of profiles) {
    if(profile.id===prediction.profile) {
      interpretations[profile.id]=prediction.temperature;
      continue;
    }
    const points=prediction.contributions.map(c=>stationPoints.get(c.station)??{x:c.x,y:c.y,elevation:c.elevation});
    interpretations[profile.id]=reweightedTemperature(
      prediction.contributions.map(c=>c.weight),
      prediction.contributions.map(c=>c.reading),
      points,node.point,profile);
  }
  return {
    ...base,
    status:prediction.state==='estimated'?'comparable':'suspect',
    temperature:vertical.covered?prediction.temperature:null,
    estimateTemperature:prediction.temperature,estimateState:prediction.state,
    deviation:prediction.deviation,
    contributors:prediction.contributions.map(c=>c.station),
    region:region.id,regionWeights:region.weights,
    heightCovered:vertical.covered,heightReason:vertical.reason,
    stationElevationRange:[vertical.stationElevationMinM!,vertical.stationElevationMaxM!],
    layers:layerBasis,interpretationTemperatures:interpretations,
  };
}

/** 用分析证据补全点上的层口径状态。 */
function attachLayerEvidence(points:LayerRoutePoint[],analysis:LayerAnalysis):void {
  const byId=new Map(analysis.evidence.map(row=>[row.id,row]));
  for(const point of points) {
    for(const basis of point.layers) {
      const evidence=byId.get(basis.id);
      if(evidence) {
        basis.status=evidence.status;
        basis.slopePerKm=evidence.slopePerKm;
        basis.resolvedSign=evidence.resolvedSign;
      }
    }
  }
}

function classifySlope(left:LayerRoutePoint,right:LayerRoutePoint,
  leftTemperature:number|null,rightTemperature:number|null,deviation:number|null,
  limit:number,z:number):{slope:number|null;interval:[number,number]|null;direction:InterpretationShift['direction']} {
  if(leftTemperature===null || rightTemperature===null || deviation===null ||
    left.deviation===null || right.deviation===null) {
    return {slope:null,interval:null,direction:'unavailable'};
  }
  const distance=right.stationing-left.stationing;
  const slope=(rightTemperature-leftTemperature)/distance;
  const gap=z*(left.deviation+right.deviation)/distance;
  const interval:[number,number]=[slope-gap,slope+gap];
  const ready=left.status==='comparable' && right.status==='comparable';
  let direction:InterpretationShift['direction']='unclear';
  if(ready && interval[0]>=limit) {
    direction='warming';
  } else if(ready && interval[1]<=-limit) {
    direction='cooling';
  }
  return {slope,interval,direction};
}

function buildLink(left:LayerRoutePoint,right:LayerRoutePoint,index:number,
  limit:number,z:number,profiles:VerticalBasis[],activeProfileId:string):LayerShift {
  const reasonForGate=()=>{
    if(left.estimateState==='outside' || right.estimateState==='outside') {
      return '路线点在地形外';
    }
    if(left.estimateTemperature===null || right.estimateTemperature===null) {
      return '邻站数量不足或求解不稳定，无水平估计';
    }
    if(!left.heightCovered || !right.heightCovered) {
      const bad=[left,right].find(p=>!p.heightCovered)!;
      return bad.heightReason==='above-stations'?'目标高度高于所有参与站点，缺少高度覆盖，不能外推为降温':
        bad.heightReason==='below-stations'?'目标高度低于所有参与站点，缺少高度覆盖':'高度段无覆盖';
    }
    return null;
  };
  const interpretationShifts:InterpretationShift[]=profiles.map(profile=>{
    const result=classifySlope(left,right,
      left.interpretationTemperatures[profile.id]??null,
      right.interpretationTemperatures[profile.id]??null,
      left.deviation,limit,z);
    return {id:profile.id,basis:profile.basis,evidenceIds:[...(profile.evidenceIds??[])],
      direction:result.direction,slope:result.slope,interval:result.interval};
  });
  const prior=new Set(left.contributors);
  const common=right.contributors.filter(site=>prior.has(site)).length;
  const gated=reasonForGate();
  if(gated) {
    return {index,direction:'unavailable',reason:gated,slope:null,interval:null,common,
      activeProfile:activeProfileId,interpretations:interpretationShifts,conflict:false,conflictIds:[]};
  }
  const active=interpretationShifts.find(row=>row.id===activeProfileId)??interpretationShifts[0];
  // 仅当两个“有站点证据的层解释”给出方向确定且相反的变化时才保持待核；
  // 默认单递减率口径与分层口径的分歧作为解释清单保留，不覆盖运行口径。
  const evidenceDirections=interpretationShifts.filter(row=>row.basis!=='default-parameter' &&
    (row.direction==='warming' || row.direction==='cooling'));
  const warmIds=evidenceDirections.filter(row=>row.direction==='warming').map(row=>row.id);
  const coolIds=evidenceDirections.filter(row=>row.direction==='cooling').map(row=>row.id);
  if(warmIds.length>0 && coolIds.length>0) {
    return {index,direction:'pending',
      reason:'多个有依据的层解释给出相反变化（'+warmIds.join('、')+' 偏暖、'+coolIds.join('、')+' 偏冷），保持待核',
      slope:active.slope,interval:active.interval,common,activeProfile:activeProfileId,
      interpretations:interpretationShifts,conflict:true,conflictIds:[...warmIds,...coolIds]};
  }
  return {index,direction:active.direction==='unavailable'?'unavailable':active.direction,
    reason:null,slope:active.slope,interval:active.interval,common,
    activeProfile:activeProfileId,interpretations:interpretationShifts,conflict:false,conflictIds:[]};
}

function layerSpans(points:LayerRoutePoint[],changes:LayerShift[],minimum:number):LayerRun[] {
  let current:LayerRun|null=null;
  const result:LayerRun[]=[];
  const add=()=>{
    if(current && current.segments>=minimum) {
      result.push(current);
    }
    current=null;
  };
  for(const shift of changes) {
    if(shift.direction==='warming' || shift.direction==='cooling') {
      if(current && current.direction!==shift.direction) {
        add();
      }
      if(!current) {
        current={from:shift.index,to:shift.index+1,direction:shift.direction,kilometers:0,
          mostExtreme:shift.slope!,segments:0};
      }
      current.segments++;
      current.to=shift.index+1;
      current.kilometers=points[current.to].stationing-points[current.from].stationing;
      if(Math.abs(shift.slope!)>Math.abs(current.mostExtreme)) {
        current.mostExtreme=shift.slope!;
      }
    } else {
      add();
    }
  }
  add();
  return result;
}

function boundaryEvents(points:LayerRoutePoint[]):{crossings:BoundaryCrossing[];counts:Record<string,number>;coverage:RegionCoverage[]} {
  const crossings:BoundaryCrossing[]=[];
  const counts:Record<string,number>={};
  const coverageMap=new Map<string,{points:number;covered:number;comparable:number;first:number;last:number}>();
  for(const point of points) {
    const region=point.region??'outside';
    const row=coverageMap.get(region)??{points:0,covered:0,comparable:0,first:point.stationing,last:point.stationing};
    row.points++;
    if(point.heightCovered) {
      row.covered++;
    }
    if(point.status==='comparable') {
      row.comparable++;
    }
    row.first=Math.min(row.first,point.stationing);
    row.last=Math.max(row.last,point.stationing);
    coverageMap.set(region,row);
  }
  for(let i=1;i<points.length;i++) {
    const left=points[i-1];
    const right=points[i];
    if(left.region && right.region && left.region!==right.region) {
      const transition=left.region+'->'+right.region;
      counts[transition]=(counts[transition]??0)+1;
      crossings.push({index:i-1,from:left.region,to:right.region,
        stationing:(left.stationing+right.stationing)/2,
        x:(left.point.x+right.point.x)/2,y:(left.point.y+right.point.y)/2,
        elevation:(left.point.elevation+right.point.elevation)/2,transition});
    }
  }
  const coverage:RegionCoverage[]=[...coverageMap.entries()].map(([region,row])=>({
    region,points:row.points,coveredPoints:row.covered,comparablePoints:row.comparable,
    stationingFrom:row.first,stationingTo:row.last,
  })).sort((a,b)=>a.region.localeCompare(b.region,'en'));
  return {crossings,counts,coverage};
}

export function layerTransect(obs:Observations,model:Model,time:string,route:Point[],
  plan:LayerPlan,options:LayerTransectOptions={}):LayerTransectReport {
  const spacing=number(options.spacing??5,.01,500,'spacing');
  const limit=number(options.minimumGradient??.2,0,100,'minimumGradient');
  const z=number(options.z??plan.evidence.z,.1,8,'z');
  const minimum=integer(options.minimumSegments??1,1,2000,'minimumSegments');
  const modeSelection:ProfileMode=options.mode??'auto';
  requireThat(modeSelection==='auto'||modeSelection==='default'||modeSelection==='layered','mode','使用 auto、default 或 layered');
  const analysis=options.analysis??analyzeLayers(obs,plan,time,z);
  const profiles=buildProfiles(plan,analysis,model.lapsePerKm);
  const activeProfileId=modeSelection==='default'?'default':
    modeSelection==='layered'?'layered':analysis.mode==='layered'?'layered':'default';
  const activeProfile=profiles.find(profile=>profile.id===activeProfileId)??profiles[0];
  const frame=obs.frame(time);
  const worker=new LayerPredictor(frame,model,activeProfile,integer(options.cache??128,0,4096,'cache'));
  const {targets,length}=locate(route,spacing);
  const stationPoints=new Map<string,Point>(obs.dataset.stations.map(s=>[s.id,{x:s.x,y:s.y,elevation:s.elevation}]));
  const points=targets.map((target,i)=>{
    const prediction=worker.evaluate(target.point);
    return buildPoint(target,i,prediction,plan,profiles,stationPoints);
  });
  attachLayerEvidence(points,analysis);
  const changes=points.slice(1).map((point,i)=>buildLink(points[i],point,i,limit,z,profiles,activeProfileId));
  const counts:Record<LayerGradient,number>={warming:0,cooling:0,unclear:0,unavailable:0,pending:0};
  for(const change of changes) {
    counts[change.direction]++;
  }
  const boundary=boundaryEvents(points);
  return {
    kind:'layer-transect',version:1,length,time,model:model.id,plan:plan.id,planName:plan.name,
    source:obs.signature,spacing,limit,z,minimumSegments:minimum,mode:analysis.mode,
    profileModeSelection:modeSelection,activeProfile:activeProfile.id,analysis,
    profiles:profiles.map(profile=>({id:profile.id,basis:profile.basis,
      evidenceIds:[...(profile.evidenceIds??[])]})),
    points,changes,counts,runs:layerSpans(points,changes,minimum),
    boundaryCrossings:boundary.crossings,crossingCounts:boundary.counts,
    regionCoverage:boundary.coverage,cache:worker.metrics(),
  };
}

/* ---------------- 带层口径的分区/留站核查 ---------------- */

interface HoldoutCheck {
  station:string;
  zone:string;
  observed:number;
  predicted:number|null;
  deviation:number|null;
  error:number|null;
  covered:boolean|null;
  decision:'measured'|'no-support'|'invalid'|'source-estimated';
  activeProfile:string;
  layerMode:LayerMode;
}

class HoldoutAggregate {
  total=0;
  measured=0;
  unavailable=0;
  estimatedSource=0;
  covered=0;
  signed=0;
  absolute=0;
  errors:number[]=[];

  add(check:HoldoutCheck):void {
    this.total++;
    if(check.decision==='source-estimated') {
      this.estimatedSource++;
      return;
    }
    if(check.error===null) {
      this.unavailable++;
      return;
    }
    this.measured++;
    this.covered+=Number(check.covered);
    this.signed+=check.error;
    this.absolute+=Math.abs(check.error);
    this.errors.push(Math.abs(check.error));
  }

  read() {
    return {total:this.total,measured:this.measured,unavailable:this.unavailable,
      estimatedSource:this.estimatedSource,
      meanError:this.measured?this.signed/this.measured:null,
      meanAbsoluteError:this.measured?this.absolute/this.measured:null,
      coverage:this.measured?this.covered/this.measured:null};
  }
}

export interface LayerValidationZone extends ReturnType<HoldoutAggregate['read']> {
  zone:string;
}

export interface LayerValidationReport {
  kind:'layer-validation';
  time:string;
  model:string;
  plan:string;
  mode:'station'|'zone';
  z:number;
  missing:string[];
  complete:ReturnType<HoldoutAggregate['read']>;
  zones:LayerValidationZone[];
  results:HoldoutCheck[];
  holdoutLayers:{key:string;mode:LayerMode;activeProfile:string;reliableIds:string[]}[];
}

export function layerValidation(obs:Observations,model:Model,time:string,plan:LayerPlan,
  mode:'station'|'zone',z=1.96):LayerValidationReport {
  requireThat(mode==='station' || mode==='zone','mode','使用 station 或 zone');
  number(z,.1,8,'z');
  const origin=obs.frame(time);
  const engines=new Map<string,{worker:LayerPredictor;mode:LayerMode;activeProfile:string;reliableIds:string[]}>();
  const results:HoldoutCheck[]=[];
  const groups=new Map<string,HoldoutAggregate>();
  const whole=new HoldoutAggregate();
  const holdoutLayers:LayerValidationReport['holdoutLayers']=[];
  for(const sample of origin.samples) {
    const {id,zone}=sample.station;
    const key=mode==='zone'?zone:id;
    const partial={station:id,zone,observed:sample.temperature};
    let check:HoldoutCheck;
    if(sample.quality==='estimated') {
      check={...partial,predicted:null,deviation:null,error:null,covered:null,
        decision:'source-estimated',activeProfile:'' ,layerMode:'default'};
    } else {
      let entry=engines.get(key);
      if(!entry) {
        const excluded=mode==='zone'?obs.exclusions(zone):new Set([id]);
        const frame=obs.frame(time,excluded);
        const analysis=assessFrame(frame,plan,time,obs.signature,z);
        const active=analysis.mode==='layered'
          ?new LayeredProfile('layered',plan,analysis,model.lapsePerKm)
          :new ConstantProfile('default',model.lapsePerKm);
        entry={worker:new LayerPredictor(frame,model,active,12),mode:analysis.mode,
          activeProfile:active.id,reliableIds:analysis.reliableIds};
        engines.set(key,entry);
        holdoutLayers.push({key,mode:analysis.mode,activeProfile:active.id,reliableIds:analysis.reliableIds});
      }
      const prediction=entry.worker.evaluate(sample.station);
      if(layerUsable(prediction)) {
        const error=prediction.temperature-sample.temperature;
        const deviation=Math.sqrt(prediction.variance+sample.variance);
        check={...partial,predicted:prediction.temperature,deviation,error,
          covered:Math.abs(error)<=z*deviation,decision:'measured',
          activeProfile:entry.activeProfile,layerMode:entry.mode};
      } else {
        check={...partial,predicted:null,deviation:null,error:null,covered:null,
          decision:prediction.state==='unstable'?'invalid':'no-support',
          activeProfile:entry.activeProfile,layerMode:entry.mode};
      }
    }
    whole.add(check);
    let group=groups.get(zone);
    if(!group) {
      group=new HoldoutAggregate();
      groups.set(zone,group);
    }
    group.add(check);
    results.push(check);
  }
  return {
    kind:'layer-validation',time,model:model.id,plan:plan.id,mode,z,missing:origin.missing,
    complete:whole.read(),
    zones:[...groups.keys()].sort().map(zone=>({zone,...groups.get(zone)!.read()})),
    results,holdoutLayers,
  };
}
