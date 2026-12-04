
import { integer,number,requireThat,type Grid,type Model } from '../data/contract.js';
import { hash,type Observations } from '../data/samples.js';
import { type Surface,surface } from '../operator/surface.js';

type CellState='outside'|'unsupported'|'possible-cooling'|'cooling'|'possible-warming'|'warming'|'quiet';
type ZoneType='cooling'|'warming'|'possible-cooling'|'possible-warming';
export interface Cell {
  state:CellState;
  difference:number|null;
  bounds:[number,number]|null;
  stationOverlap:number|null;
}

export interface Area {
  id:string;
  type:ZoneType;
  cells:number;
  first:number;
  x:number;
  y:number;
  columns:number;
  rows:number;
  mean:number;
  peak:number;
  tightest:[number,number];
  leastOverlap:number;
}

function common(a:string[],b:string[]):number {
  const left=new Set(a);
  return b.filter(station=>left.has(station)).length;
}

export function assess(before:Surface,after:Surface,offset:number,threshold:number,z:number):Cell {
  const a=before.values[offset];
  const b=after.values[offset];
  if(before.state[offset]==='outside' || after.state[offset]==='outside') {
    return {state:'outside',difference:null,bounds:null,stationOverlap:null};
  }
  if(!a || !b) {
    return {state:'unsupported',difference:null,bounds:null,stationOverlap:null};
  }
  const difference=b.value-a.value;
  // Sum of marginal deviations is a conservative scale when between-time
  // covariance is unknown. It is not an estimated temporal covariance.
  const margin=z*(a.deviation+b.deviation);
  const bounds:[number,number]=[difference-margin,difference+margin];
  const certain=before.state[offset]==='estimated' && after.state[offset]==='estimated';
  let state:CellState='quiet';
  if(bounds[1]<=-threshold && certain) {
    state='cooling';
  } else if(bounds[0]>=threshold && certain) {
    state='warming';
  } else if(bounds[0]<=-threshold && difference<0) {
    state='possible-cooling';
  } else if(bounds[1]>=threshold && difference>0) {
    state='possible-warming';
  }
  return {state,difference,bounds,stationOverlap:common(a.stations,b.stations)};
}

const types:ReadonlySet<CellState>=new Set(['cooling','warming','possible-cooling','possible-warming']);

function eachNeighbor(index:number,width:number,height:number,diagonal:boolean,visitor:(i:number)=>void):void {
  const x=index%width;
  const y=Math.floor(index/width);
  for(let dy=-1;dy<=1;dy++) {
    for(let dx=-1;dx<=1;dx++) {
      if((dx===0 && dy===0) || (!diagonal && dx!==0 && dy!==0)) {
        continue;
      }
      const xx=x+dx;
      const yy=y+dy;
      if(xx>=0 && yy>=0 && xx<width && yy<height) {
        visitor(yy*width+xx);
      }
    }
  }
}

function visit(grid:Grid,rows:Cell[],visited:Uint8Array,queue:Int32Array,first:number,diagonal:boolean):Area {
  const firstRow=rows[first];
  const type=firstRow.state as ZoneType;
  let minimumX=grid.columns;
  let maximumX=-1;
  let minimumY=grid.rows;
  let maximumY=-1;
  let total=0;
  let peak=firstRow.difference!;
  let tight=firstRow.bounds!;
  let least=firstRow.stationOverlap!;
  let size=1;
  queue[0]=first;
  visited[first]=1;
  for(let read=0;read<size;read++) {
    const i=queue[read];
    const x=i%grid.columns;
    const y=Math.floor(i/grid.columns);
    minimumX=Math.min(minimumX,x);
    maximumX=Math.max(maximumX,x);
    minimumY=Math.min(minimumY,y);
    maximumY=Math.max(maximumY,y);
    const item=rows[i];
    total+=item.difference!;
    least=Math.min(least,item.stationOverlap!);
    if(Math.abs(item.difference!)>Math.abs(peak)) {
      peak=item.difference!;
    }
    if(item.bounds![1]-item.bounds![0]<tight[1]-tight[0]) {
      tight=item.bounds!;
    }
    eachNeighbor(i,grid.columns,grid.rows,diagonal,next=>{
      if(!visited[next] && rows[next].state===type) {
        visited[next]=1;
        queue[size++]=next;
      }
    });
  }
  return {id:type+'-'+first,type,cells:size,first,x:minimumX,y:minimumY,
    columns:maximumX-minimumX+1,rows:maximumY-minimumY+1,mean:total/size,peak,tightest:tight,leastOverlap:least};
}

export function areas(grid:Grid,rows:Cell[],minimum:number,diagonal:boolean) {
  const visited=new Uint8Array(rows.length);
  const queue=new Int32Array(rows.length);
  const regions:Area[]=[];
  let small=0;
  for(let i=0;i<rows.length;i++) {
    if(!visited[i] && types.has(rows[i].state)) {
      const region=visit(grid,rows,visited,queue,i,diagonal);
      if(region.cells>=minimum) {
        regions.push(region);
      } else {
        small++;
      }
    }
  }
  regions.sort((a,b)=>b.cells-a.cells || a.first-b.first);
  return {regions,small};
}

interface Options {
  threshold:number;
  z:number;
  minimum:number;
  diagonal:boolean;
}

export function changes(before:Surface,after:Surface,options:Partial<Options>={}) {
  requireThat(before.time<after.time,'time','起始时刻须早于结束时刻');
  requireThat(before.dataHash===after.dataHash && before.modelHash===after.modelHash
    && hash(before.grid)===hash(after.grid),'surface','两个时刻必须来自同一资料、模型与网格');
  const threshold=number(options.threshold??8,.01,70,'threshold');
  const z=number(options.z??1.96,.1,8,'z');
  const minimum=integer(options.minimum??1,1,before.values.length,'minimum');
  const counts:Record<CellState,number>={outside:0,unsupported:0,'possible-cooling':0,cooling:0,
    'possible-warming':0,warming:0,quiet:0};
  const cells=before.values.map((_,i)=>{
    const item=assess(before,after,i,threshold,z);
    counts[item.state]++;
    return item;
  });
  return {from:before.time,to:after.time,model:before.model,before:before.resultHash,after:after.resultHash,
    threshold,z,counts,cells,...areas(before.grid,cells,minimum,options.diagonal??false)};
}

export function timeline(obs:Observations,model:Model,times:string[],options:Partial<Options>={}) {
  requireThat(times.length>=2 && times.length<=16 && times.every((time,i)=>i===0 || time>times[i-1]),
    'times','需要按时间排序的不重复时刻');
  const done=[];
  let before=surface(obs,model,times[0]);
  for(const time of times.slice(1)) {
    const after=surface(obs,model,time);
    const {cells,...report}=changes(before,after,options);
    done.push({...report,unsupported:cells.filter(c=>c.state==='unsupported').length});
    before=after;
  }
  return {data:obs.signature,model:model.id,times,intervals:done};
}
