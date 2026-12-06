
import { ordered, type Station } from '../data/contract.js';
import { type Frame, type Observations, type Sample } from '../data/samples.js';
import {
  type LayerPlan,type LayerRule,pointInGeometry,
} from './plan.js';

export type EvidenceStatus='reliable'|'limited'|'absent';
export type ResolvedSign='warming'|'cooling'|'flat';
export type LayerMode='default'|'single-default'|'layered';

export interface LayerEvidence {
  id:string;
  name:string|null;
  regions:string[];
  lowerM:number;
  upperM:number;
  markerLapsePerKm:number;
  status:EvidenceStatus;
  reasons:string[];
  stationIds:string[];
  /** 各分区内参与该层证据的站点数（按站点 zone 与几何归属）。 */
  zoneCounts:Record<string,number>;
  n:number;
  estimatedCount:number;
  elevationMinM:number|null;
  elevationMaxM:number|null;
  spreadM:number;
  /** 加权线性拟合 T = intercept + slope*(z/1000)，slope 即 °C/km。 */
  slopePerKm:number|null;
  interceptC:number|null;
  slopeInterval:[number,number]|null;
  residualRmsC:number|null;
  resolvedSign:ResolvedSign|null;
  markerSignAgreement:boolean|null;
}

export interface CrossBandPair {
  a:string;
  b:string;
  zoneA:string;
  zoneB:string;
  elevationA:number;
  elevationB:number;
  /** 高海拔端相对低海拔端的隐含梯度 °C/km。 */
  gradientPerKm:number;
  kind:'same-band'|'cross-band'|'outside-marker';
  bands:string[];
}

export interface ZoneDensity {
  zone:string;
  regionId:string|null;
  registered:number;
  available:number;
  normal:number;
  estimated:number;
  missing:string[];
  elevationMinM:number|null;
  elevationMaxM:number|null;
}

export interface SpanInterpretation {
  id:string;
  /** 覆盖的相邻标记层编号；表示“这些高度其实属于同一层”的合并解释。 */
  layerIds:string[];
  label:string;
  stationIds:string[];
  n:number;
  lowerM:number;
  upperM:number;
  slopePerKm:number;
  slopeInterval:[number,number];
  residualRmsC:number;
  reliable:boolean;
}

export interface LayerAnalysis {
  kind:'layer-analysis';
  version:1;
  planId:string;
  planName:string;
  time:string;
  dataHash:string;
  blendKm:number;
  z:number;
  mode:LayerMode;
  evidence:LayerEvidence[];
  reliableIds:string[];
  /** 由站点直接支持的合并层解释（跨相邻标记段的单梯度拟合）。 */
  spans:SpanInterpretation[];
  crossBandPairs:CrossBandPair[];
  zones:ZoneDensity[];
  unmarkedZones:string[];
  missing:string[];
  counts:Record<EvidenceStatus,number>;
}

interface Fit {
  n:number;
  slope:number;
  intercept:number;
  interval:[number,number];
  residualRms:number;
}

/** 已知观测方差下的加权一元线性回归；权重为 1/方差。 */
function weightedFit(samples:Sample[],z:number):Fit|null {
  if(samples.length<2) {
    return null;
  }
  let w0=0,wz=0,wt=0,wzz=0,wzt=0;
  for(const sample of samples) {
    const weight=1/sample.variance;
    const elevationKm=sample.station.elevation/1000;
    w0+=weight;
    wz+=weight*elevationKm;
    wt+=weight*sample.temperature;
    wzz+=weight*elevationKm*elevationKm;
    wzt+=weight*elevationKm*sample.temperature;
  }
  const denominator=w0*wzz-wz*wz;
  if(!(denominator>0) || !Number.isFinite(denominator)) {
    return null;
  }
  const slope=(w0*wzt-wz*wt)/denominator;
  const intercept=(wt-slope*wz)/w0;
  const slopeVariance=w0/denominator;
  const se=Math.sqrt(Math.max(0,slopeVariance));
  const halfWidth=z*se;
  let squared=0;
  for(const sample of samples) {
    const predicted=intercept+slope*sample.station.elevation/1000;
    squared+=(sample.temperature-predicted)**2;
  }
  return {n:samples.length,slope,intercept,
    interval:[slope-halfWidth,slope+halfWidth],residualRms:Math.sqrt(squared/samples.length)};
}

export function stationInRule(rule:LayerRule,plan:LayerPlan,station:Station):boolean {
  if(station.elevation<rule.lowerM || station.elevation>rule.upperM) {
    return false;
  }
  return rule.regions.some(rid=>{
    const region=plan.regions.find(r=>r.id===rid);
    if(!region) {
      return false;
    }
    if(region.id===station.zone) {
      return true;
    }
    return region.geometry!==null && pointInGeometry(region.geometry,station.x,station.y);
  });
}

function sampleInSpan(sample:Sample,group:LayerRule[],plan:LayerPlan,lowerM:number,upperM:number):boolean {
  const station=sample.station;
  if(station.elevation<lowerM || station.elevation>upperM) {
    return false;
  }
  return group.some(rule=>stationInRule(rule,plan,station));
}

function signOf(value:number):ResolvedSign {
  return value>0?'warming':value<0?'cooling':'flat';
}

function assessRule(rule:LayerRule,plan:LayerPlan,frame:Frame,zOverride?:number):LayerEvidence {
  const z=zOverride??plan.evidence.z;
  const members=frame.samples.filter(sample=>stationInRule(rule,plan,sample.station));
  const elevations=members.map(sample=>sample.station.elevation);
  const elevationMinM=members.length?Math.min(...elevations):null;
  const elevationMaxM=members.length?Math.max(...elevations):null;
  const spreadM=(elevationMaxM??0)-(elevationMinM??0);
  const zoneCounts:Record<string,number>={};
  for(const member of members) {
    zoneCounts[member.station.zone]=(zoneCounts[member.station.zone]??0)+1;
  }
  const reasons:string[]=[];
  const fit=weightedFit(members,z);
  let status:EvidenceStatus='absent';
  if(members.length>0) {
    status='limited';
    if(members.length<plan.evidence.minStations) {
      reasons.push('同时可用站点不足 '+plan.evidence.minStations+' 个（现有 '+members.length+' 个）');
    }
    if(spreadM<plan.evidence.minSpreadM) {
      reasons.push('高度跨度不足 '+plan.evidence.minSpreadM+' 米（现有 '+Math.round(spreadM)+' 米）');
    }
    if(!fit) {
      reasons.push('站点高度无法构成垂直梯度');
    } else {
      const [lo,hi]=fit.interval;
      if(!(lo>0 || hi<0)) {
        reasons.push('梯度置信区间跨零，方向不可靠');
      }
      if(fit.residualRms>plan.evidence.maxResidualC) {
        reasons.push('层内残差偏大（'+fit.residualRms.toFixed(2)+'°C）');
      }
      if(!reasons.length) {
        status='reliable';
      }
    }
    if(status==='limited' && !reasons.length) {
      reasons.push('证据未达到可靠标准');
    }
  } else {
    reasons.push('该高度段在允许地点没有同时可用站点');
  }
  const resolvedSign=fit?(fit.interval[0]>0?'warming':fit.interval[1]<0?'cooling':'flat'):null;
  const markerSign=signOf(rule.lapsePerKm);
  const markerSignAgreement=resolvedSign && resolvedSign!=='flat'?resolvedSign===markerSign:null;
  return {
    id:rule.id,name:rule.name,regions:[...rule.regions],lowerM:rule.lowerM,upperM:rule.upperM,
    markerLapsePerKm:rule.lapsePerKm,status,reasons,
    stationIds:members.map(m=>m.station.id).sort(),zoneCounts,
    n:members.length,estimatedCount:members.filter(m=>m.quality==='estimated').length,
    elevationMinM,elevationMaxM,spreadM,
    slopePerKm:fit?fit.slope:null,interceptC:fit?fit.intercept:null,
    slopeInterval:fit?fit.interval:null,residualRmsC:fit?fit.residualRms:null,
    resolvedSign,markerSignAgreement,
  };
}

function bandIdsAt(plan:LayerPlan,elevation:number):string[] {
  return plan.layers.filter(layer=>elevation>=layer.lowerM && elevation<=layer.upperM).map(layer=>layer.id);
}

function pairAudit(plan:LayerPlan,frame:Frame):CrossBandPair[] {
  const pairs:CrossBandPair[]=[];
  const samples=frame.samples;
  for(let i=0;i<samples.length;i++) {
    for(let j=i+1;j<samples.length;j++) {
      const a=samples[i].station;
      const b=samples[j].station;
      const low=a.elevation<=b.elevation?a:b;
      const high=a.elevation<=b.elevation?b:a;
      const deltaM=high.elevation-low.elevation;
      if(deltaM<plan.evidence.pairSpreadM) {
        continue;
      }
      const tLow=samples.find(s=>s.station.id===low.id)!.temperature;
      const tHigh=samples.find(s=>s.station.id===high.id)!.temperature;
      const gradient=(tHigh-tLow)/(deltaM/1000);
      const bandsLow=bandIdsAt(plan,low.elevation);
      const bandsHigh=bandIdsAt(plan,high.elevation);
      let kind:CrossBandPair['kind'];
      let bands:string[];
      if(bandsLow.length && bandsHigh.length && bandsLow.some(id=>bandsHigh.includes(id))) {
        kind='same-band';
        bands=ordered(new Set([...bandsLow,...bandsHigh]));
      } else if(bandsLow.length && bandsHigh.length) {
        kind='cross-band';
        bands=ordered(new Set([...bandsLow,...bandsHigh]));
      } else {
        kind='outside-marker';
        bands=ordered(new Set([...bandsLow,...bandsHigh]));
      }
      pairs.push({a:a.id,b:b.id,zoneA:a.zone,zoneB:b.zone,
        elevationA:a.elevation,elevationB:b.elevation,gradientPerKm:gradient,kind,bands});
    }
  }
  return pairs.sort((x,y)=>
    Math.abs(y.elevationB-y.elevationA)-Math.abs(x.elevationB-x.elevationA)
    || x.a.localeCompare(y.a,'en') || x.b.localeCompare(y.b,'en')).slice(0,120);
}

/**
 * 合并层解释：对每一段连续相邻标记层的高度并集做一次单梯度拟合。
 * 若上下两个高度的读数其实同属一层，这个合并解释会得到可靠梯度；
 * 若它与分段解释在路线上给出相反变化，复核端会保持待核。
 */
function spanInterpretations(plan:LayerPlan,frame:Frame,zOverride?:number):SpanInterpretation[] {
  const z=zOverride??plan.evidence.z;
  const result:SpanInterpretation[]=[];
  const layers=[...plan.layers].sort((a,b)=>a.lowerM-b.lowerM || a.upperM-b.upperM);
  for(let start=0;start<layers.length;start++) {
    for(let end=start;end<layers.length;end++) {
      if(end===start) {
        continue;
      }
      const group=layers.slice(start,end+1);
      const lowerM=Math.min(...group.map(l=>l.lowerM));
      const upperM=Math.max(...group.map(l=>l.upperM));
      const ids=group.map(l=>l.id);
      const members=frame.samples.filter(sample=>sampleInSpan(sample,group,plan,lowerM,upperM));
      const fit=weightedFit(members,z);
      if(!fit) {
        continue;
      }
      const resolved=fit.interval[0]>0 || fit.interval[1]<0;
      const reliable=members.length>=plan.evidence.minStations &&
        (upperM-lowerM)>=plan.evidence.minSpreadM && resolved &&
        fit.residualRms<=plan.evidence.maxResidualC;
      result.push({id:'span:'+ids.join('+'),layerIds:ids,
        label:'合并层 '+ids.join('+'),stationIds:members.map(m=>m.station.id).sort(),
        n:members.length,lowerM,upperM,slopePerKm:fit.slope,slopeInterval:fit.interval,
        residualRmsC:fit.residualRms,reliable});
    }
  }
  return result.sort((a,b)=>Number(b.reliable)-Number(a.reliable)
    || b.n-a.n || a.id.localeCompare(b.id,'en'));
}

function zoneDensity(obs:Observations,plan:LayerPlan,frame:Frame):ZoneDensity[] {
  const byZone=new Map<string,Station[]>();
  for(const station of obs.dataset.stations) {
    const list=byZone.get(station.zone)??[];
    list.push(station);
    byZone.set(station.zone,list);
  }
  const available=new Map(frame.samples.map(sample=>[sample.station.id,sample]));
  const missingByZone=new Map<string,string[]>();
  for(const id of frame.missing) {
    const zone=obs.dataset.stations.find(s=>s.id===id)?.zone;
    if(zone) {
      const list=missingByZone.get(zone)??[];
      list.push(id);
      missingByZone.set(zone,list);
    }
  }
  const zones:ZoneDensity[]=[];
  const allZones=ordered(new Set([...byZone.keys(),...plan.regions.map(r=>r.id)]));
  for(const zone of allZones) {
    const stations=byZone.get(zone)??[];
    const samples=frame.samples.filter(sample=>sample.station.zone===zone);
    const elevations=stations.map(s=>s.elevation);
    zones.push({
      zone,regionId:plan.regions.some(r=>r.id===zone)?zone:null,
      registered:stations.length,available:samples.length,
      normal:samples.filter(s=>s.quality==='normal').length,
      estimated:samples.filter(s=>s.quality==='estimated').length,
      missing:ordered(missingByZone.get(zone)??[]),
      elevationMinM:elevations.length?Math.min(...elevations):null,
      elevationMaxM:elevations.length?Math.max(...elevations):null,
    });
  }
  return zones;
}

export function assessFrame(frame:Frame,plan:LayerPlan,time:string,dataHash:string,zOverride?:number):LayerAnalysis {
  const evidence=plan.layers.map(rule=>assessRule(rule,plan,frame,zOverride));
  const reliableIds=evidence.filter(row=>row.status==='reliable').map(row=>row.id);
  const mode:LayerMode=reliableIds.length>=2?'layered':reliableIds.length===1?'single-default':'default';
  const counts:Record<EvidenceStatus,number>={reliable:0,limited:0,absent:0};
  for(const row of evidence) {
    counts[row.status]++;
  }
  return {
    kind:'layer-analysis',version:1,planId:plan.id,planName:plan.name,time,dataHash,
    blendKm:plan.blendKm,z:zOverride??plan.evidence.z,mode,evidence,reliableIds,
    spans:spanInterpretations(plan,frame,zOverride),
    crossBandPairs:pairAudit(plan,frame),
    zones:zoneDensityFromFrame(frame,plan),
    unmarkedZones:[],
    missing:[...frame.missing].sort(),
    counts,
  };
}

/** 仅基于当前帧内可用站的分区密度（留出核查时使用被排除后的帧）。 */
function zoneDensityFromFrame(frame:Frame,plan:LayerPlan):ZoneDensity[] {
  const byZone=new Map<string,{station:Station;quality:Sample['quality']}[]>();
  for(const sample of frame.samples) {
    const list=byZone.get(sample.station.zone)??[];
    list.push({station:sample.station,quality:sample.quality});
    byZone.set(sample.station.zone,list);
  }
  const zones:ZoneDensity[]=[];
  const allZones=ordered(new Set([...byZone.keys(),...plan.regions.map(r=>r.id)]));
  for(const zone of allZones) {
    const list=byZone.get(zone)??[];
    const elevations=list.map(row=>row.station.elevation);
    zones.push({zone,regionId:plan.regions.some(r=>r.id===zone)?zone:null,
      registered:list.length,available:list.length,
      normal:list.filter(row=>row.quality==='normal').length,
      estimated:list.filter(row=>row.quality==='estimated').length,
      missing:[],elevationMinM:elevations.length?Math.min(...elevations):null,
      elevationMaxM:elevations.length?Math.max(...elevations):null});
  }
  return zones;
}

export function analyzeLayers(obs:Observations,plan:LayerPlan,time:string,zOverride?:number):LayerAnalysis {
  const frame=obs.frame(time);
  const analysis=assessFrame(frame,plan,time,obs.signature,zOverride);
  // 用完整采集（含缺测站）重建分区密度与未标记分区。
  analysis.zones=zoneDensity(obs,plan,frame);
  analysis.unmarkedZones=obs.zones().filter(zone=>!plan.regions.some(r=>r.id===zone));
  analysis.missing=[...frame.missing].sort();
  return analysis;
}
