
import { integer,number,requireThat,type Point,type Model } from '../data/contract.js';
import { type Observations } from '../data/samples.js';
import { Predictor,usable,type Prediction } from '../operator/kriging.js';

type Marks='outside'|'unlocated'|'suspect'|'comparable';
type Gradient='cooling'|'warming'|'unclear'|'unavailable';

interface ProfilePoint {
  index:number;
  stationing:number;
  segment:number;
  point:Point;
  status:Marks;
  temperature:number|null;
  deviation:number|null;
  contributors:string[];
}

interface Shift {
  index:number;
  direction:Gradient;
  slope:number|null;
  interval:[number,number]|null;
  common:number;
}

interface Portion {
  from:number;
  to:number;
  direction:'warming'|'cooling';
  kilometers:number;
  mostExtreme:number;
  segments:number;
}

function pointBetween(a:Point,b:Point,t:number):Point {
  return {x:a.x+(b.x-a.x)*t,y:a.y+(b.y-a.y)*t,elevation:a.elevation+(b.elevation-a.elevation)*t};
}

export function locate(route:Point[],spacing:number) {
  requireThat(route.length>=2 && route.length<=50,'route','路线需要 2 至 50 个拐点');
  number(spacing,.01,500,'spacing');
  const targets=[];
  let position=0;
  for(let i=1;i<route.length;i++) {
    const a=route[i-1];
    const b=route[i];
    const length=Math.hypot(b.x-a.x,b.y-a.y);
    requireThat(length>0,'route','相邻拐点不能在同一位置');
    const divisions=Math.max(1,Math.ceil(length/spacing));
    requireThat(targets.length+divisions+1<=2000,'route','路线采样点超过上限');
    for(let j=i===1?0:1;j<=divisions;j++) {
      const step=j/divisions;
      targets.push({point:pointBetween(a,b,step),stationing:position+length*step,segment:i-1});
    }
    position+=length;
  }
  return {length:position,targets};
}

function stamp(node:ReturnType<typeof locate>['targets'][number],index:number,prediction:Prediction):ProfilePoint {
  const base={...node,index};
  if(!usable(prediction)) {
    return {...base,status:prediction.state==='outside'?'outside':'unlocated',
      temperature:null,deviation:null,contributors:[]};
  }
  return {...base,status:prediction.state==='estimated'?'comparable':'suspect',temperature:prediction.temperature,
    deviation:prediction.deviation,contributors:prediction.contributions.map(point=>point.station)};
}

function link(left:ProfilePoint,right:ProfilePoint,limit:number,scale:number):Shift {
  const index=left.index;
  if(left.temperature===null || right.temperature===null || left.deviation===null || right.deviation===null) {
    return {index,direction:'unavailable',slope:null,interval:null,common:0};
  }
  const distance=right.stationing-left.stationing;
  const slope=(right.temperature-left.temperature)/distance;
  const gap=scale*(left.deviation+right.deviation)/distance;
  const interval:[number,number]=[slope-gap,slope+gap];
  const ready=left.status==='comparable' && right.status==='comparable';
  let direction:Gradient='unclear';
  if(ready && interval[0]>=limit) {
    direction='warming';
  } else if(ready && interval[1]<=-limit) {
    direction='cooling';
  }
  const prior=new Set(left.contributors);
  const common=right.contributors.filter(site=>prior.has(site)).length;
  return {index,direction,slope,interval,common};
}

function spans(points:ProfilePoint[],changes:Shift[],minimum:number):Portion[] {
  let current:Portion|null=null;
  const result:Portion[]=[];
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

export function transect(data:Observations,profile:Model,time:string,route:Point[],options:{
  spacing?:number; minimumGradient?:number; z?:number; minimumSegments?:number; cache?:number;
}={}) {
  const spacing=number(options.spacing??5,.01,500,'spacing');
  const limit=number(options.minimumGradient??.2,0,100,'minimumGradient');
  const z=number(options.z??1.96,.1,8,'z');
  const minimum=integer(options.minimumSegments??1,1,2000,'minimumSegments');
  const worker=new Predictor(data.frame(time),profile,integer(options.cache??128,0,4096,'cache'));
  const {targets,length}=locate(route,spacing);
  const points=targets.map((target,i)=>stamp(target,i,worker.evaluate(target.point)));
  const changes=points.slice(1).map((point,i)=>link(points[i],point,limit,z));
  const counts:Record<Gradient,number>={cooling:0,warming:0,unclear:0,unavailable:0};
  for(const piece of changes) {
    counts[piece.direction]++;
  }
  return {length,time,model:profile.id,source:data.signature,spacing,limit,z,points,changes,counts,
    runs:spans(points,changes,minimum),cache:worker.metrics()};
}
