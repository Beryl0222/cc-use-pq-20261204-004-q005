
import { number,requireThat,type Model } from '../data/contract.js';
import { type Observations } from '../data/samples.js';
import { Covariance } from '../operator/kriging.js';
import { quantiles } from '../operator/surface.js';

export interface Pair {
  first:string;
  second:string;
  x:number;
  y:number;
  angle:number;
  distance:number;
  residual:number;
  squared:number;
  semivariance:number;
  noise:number;
}

interface Settings {
  maxDistance:number;
  edges:number[];
  direction?:number;
  tolerance?:number;
  includeEstimated?:boolean;
}

function bearing(x:number,y:number) {
  return (Math.atan2(y,x)*180/Math.PI+360)%180;
}

function angleDifference(a:number,b:number) {
  const difference=Math.abs(a-b);
  return Math.min(difference,180-difference);
}

export function distances(obs:Observations,model:Model,time:string,settings:Settings) {
  const frame=obs.frame(time);
  const samples=frame.samples.filter(row=>settings.includeEstimated || row.quality==='normal');
  const cutoff=number(settings.maxDistance,.001,20000,'maxDistance');
  const direction=settings.direction===undefined?null:number(settings.direction,0,179.999999,'direction');
  const tolerance=number(settings.tolerance??25,.01,90,'tolerance');
  const pairs:Pair[]=[];
  const omitted={outside:0,direction:0,estimated:frame.samples.length-samples.length,coincident:0};
  for(let i=0;i<samples.length;i++) {
    const one=samples[i];
    for(let j=i+1;j<samples.length;j++) {
      const two=samples[j];
      const dx=two.station.x-one.station.x;
      const dy=two.station.y-one.station.y;
      const distance=Math.hypot(dx,dy);
      const angle=bearing(dx,dy);
      if(distance===0) {
        omitted.coincident++;
        if(direction!==null) {
          continue;
        }
      }
      if(distance>cutoff) {
        omitted.outside++;
        continue;
      }
      if(direction!==null && angleDifference(direction,angle)>tolerance) {
        omitted.direction++;
        continue;
      }
      const residual=two.temperature-one.temperature-
        model.lapsePerKm*(two.station.elevation-one.station.elevation)/1000;
      const squared=residual*residual;
      const noise=(one.variance+two.variance)/2;
      pairs.push({first:one.station.id,second:two.station.id,x:dx,y:dy,angle,distance,residual,squared,
        semivariance:squared/2,noise});
    }
  }
  return {pairs,omitted};
}

interface Bin {
  start:number;
  end:number;
  size:number;
  distance:number;
  empirical:number;
  corrected:number;
  modeled:number;
  meanNoise:number;
  errors:number[];
  stations:Set<string>;
}

function create(start:number,end:number):Bin {
  return {start,end,size:0,distance:0,empirical:0,corrected:0,modeled:0,meanNoise:0,errors:[],stations:new Set()};
}

function aggregate(bin:Bin,pair:Pair,kernel:Covariance):void {
  const a={x:0,y:0,elevation:0};
  const b={x:pair.x,y:pair.y,elevation:0};
  const model=kernel.settings.sill-kernel.value(a,b)+kernel.settings.nugget;
  bin.size++;
  bin.distance+=pair.distance;
  bin.empirical+=pair.semivariance;
  bin.corrected+=pair.semivariance-pair.noise;
  bin.modeled+=model;
  bin.meanNoise+=pair.noise;
  bin.errors.push(Math.abs(pair.residual));
  bin.stations.add(pair.first);
  bin.stations.add(pair.second);
}

function describe(bin:Bin) {
  const divide=(value:number)=>bin.size?value/bin.size:null;
  return {
    start:bin.start,end:bin.end,pairs:bin.size,stations:bin.stations.size,
    averageDistance:divide(bin.distance),
    empirical:divide(bin.empirical),adjustedForNoise:divide(bin.corrected),
    meanNoise:divide(bin.meanNoise),modeled:divide(bin.modeled),
    absoluteDifferences:quantiles(bin.errors,[.25,.5,.75]),
  };
}

export function variogram(obs:Observations,model:Model,time:string,settings:Settings) {
  requireThat(settings.edges.length>=2 && settings.edges.length<=32 && settings.edges[0]===0,'edges','距离分箱从 0 开始，最多 32 个边界');
  for(let i=1;i<settings.edges.length;i++) {
    const value=number(settings.edges[i],.001,settings.maxDistance,'edges');
    requireThat(value>settings.edges[i-1],'edges','分箱边界应严格递增');
  }
  requireThat(settings.edges.at(-1)===settings.maxDistance,'edges','最终边界须与最大距离一致');
  const kernel=new Covariance(model);
  const bins=settings.edges.slice(1).map((edge,i)=>create(settings.edges[i],edge));
  const {pairs,omitted}=distances(obs,model,time,settings);
  for(const pair of pairs) {
    const index=bins.findIndex((bin,i)=>pair.distance>=bin.start &&
      (pair.distance<bin.end || (i===bins.length-1 && pair.distance===bin.end)));
    aggregate(bins[index],pair,kernel);
  }
  return {data:obs.signature,time,model:model.id,direction:settings.direction??null,
    includedPairs:pairs.length,omitted,bins:bins.map(describe)};
}
