
import { cell,integer,number,type Grid,type Model,type Point } from '../data/contract.js';
import { type Frame,type Observations } from '../data/samples.js';

type Support='outside'|'no-samples'|'few-samples'|'one-sided'|'spread';

interface SupportCell {
  status:Support;
  nearest:number|null;
  angleGap:number|null;
  samples:string[];
  zones:string[];
}

function maximumArc(angles:number[]) {
  if(!angles.length) {
    return null;
  }
  angles.sort((a,b)=>a-b);
  let result=angles[0]+360-angles.at(-1)!;
  for(let i=1;i<angles.length;i++) {
    result=Math.max(result,angles[i]-angles[i-1]);
  }
  return result;
}

export function at(frame:Frame,model:Model,target:Point|null,limit:number):SupportCell {
  if(!target) {
    return {status:'outside',nearest:null,angleGap:null,samples:[],zones:[]};
  }
  const candidates=frame.samples.map(({station})=>{
    const dx=station.x-target.x;
    const dy=station.y-target.y;
    return {id:station.id,zone:station.zone,distance:Math.hypot(dx,dy),angle:Math.atan2(dy,dx)*180/Math.PI};
  }).filter(row=>row.distance<=model.horizonKm)
    .sort((a,b)=>a.distance-b.distance || a.id.localeCompare(b.id,'en'))
    .slice(0,model.neighbors);
  const nearest=candidates[0]?.distance??null;
  const angleGap=maximumArc(candidates.filter(s=>s.distance>0).map(s=>s.angle));
  const zones=[...new Set(candidates.map(s=>s.zone))].sort();
  const samples=candidates.map(s=>s.id);
  let status:Support;
  if(nearest===null) {
    status='no-samples';
  } else if(samples.length<model.minNeighbors) {
    status='few-samples';
  } else if(angleGap===null || angleGap>limit) {
    status='one-sided';
  } else {
    status='spread';
  }
  return {status,nearest,angleGap,samples,zones};
}

interface Box {
  row:number;
  col:number;
  rows:number;
  columns:number;
}
function window(grid:Grid,part?:Partial<Box>):Box {
  const row=integer(part?.row??0,0,grid.rows-1,'row');
  const col=integer(part?.col??0,0,grid.columns-1,'col');
  return {row,col,rows:integer(part?.rows??grid.rows-row,1,grid.rows-row,'rows'),
    columns:integer(part?.columns??grid.columns-col,1,grid.columns-col,'columns')};
}

export function coverage(obs:Observations,model:Model,time:string,options:{maxArc?:number;box?:Partial<Box>}={}) {
  const limit=number(options.maxArc??190,90,360,'maxArc');
  const frame=obs.frame(time);
  const grid=obs.dataset.grid;
  const box=window(grid,options.box);
  const counts:Record<Support,number>={outside:0,'no-samples':0,'few-samples':0,'one-sided':0,spread:0};
  const rows=[];
  const use=new Map<string,number>();
  for(let row=box.row;row<box.row+box.rows;row++) {
    for(let col=box.col;col<box.col+box.columns;col++) {
      const prediction=at(frame,model,cell(grid,row*grid.columns+col),limit);
      counts[prediction.status]++;
      rows.push({row,col,...prediction});
      for(const site of prediction.samples) {
        use.set(site,(use.get(site)??0)+1);
      }
    }
  }
  const stations=[...use].sort(([a],[b])=>a.localeCompare(b,'en')).map(([id,cells])=>({id,cells}));
  return {data:obs.signature,time,model:model.id,box,maxArc:limit,counts,rows,stations,missing:frame.missing};
}
