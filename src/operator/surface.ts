
import { cell,integer,requireThat,type Grid,type Model,type Point } from '../data/contract.js';
import { type Observations,hash } from '../data/samples.js';
import { Predictor,type Prediction,usable } from './kriging.js';

export interface Preview {
  value:number;
  deviation:number;
  stations:string[];
}

export interface Surface {
  version:1;
  id:string;
  time:string;
  model:string;
  dataHash:string;
  modelHash:string;
  resultHash:string;
  grid:Grid;
  values:(Preview|null)[];
  state:Prediction['state'][];
  missing:string[];
  duplicateReadings:number;
  counts:Record<Prediction['state'],number>;
  stats:{tiles:number;hits:number;misses:number;resident:number};
}

function counters():Surface['counts'] {
  return {outside:0,unsupported:0,unstable:0,estimated:0,uncertain:0};
}

interface Range {
  x:number;
  y:number;
  xEnd:number;
  yEnd:number;
}

export function* tiles(grid:Grid,size:number):Iterable<Range> {
  integer(size,1,256,'tile');
  for(let y=0;y<grid.rows;y+=size) {
    for(let x=0;x<grid.columns;x+=size) {
      yield {x,y,xEnd:Math.min(x+size,grid.columns),yEnd:Math.min(y+size,grid.rows)};
    }
  }
}

export function reportHash(surface:Omit<Surface,'resultHash'>):string {
  const {grid,values,state,time,modelHash,dataHash}=surface;
  return hash({grid,values,state,time,modelHash,dataHash});
}

export function surface(obs:Observations,model:Model,time:string,options:{tile?:number;cache?:number}={}):Surface {
  const block=integer(options.tile??24,1,256,'tile');
  const resident=integer(options.cache??128,0,4096,'cache');
  const grid=obs.dataset.grid;
  const frame=obs.frame(time);
  const worker=new Predictor(frame,model,resident);
  const values:Surface['values']=new Array(grid.terrain.length).fill(null);
  const state:Surface['state']=new Array(grid.terrain.length);
  const counts=counters();
  let count=0;
  for(const tile of tiles(grid,block)) {
    count++;
    for(let y=tile.y;y<tile.yEnd;y++) {
      for(let x=tile.x;x<tile.xEnd;x++) {
        const offset=y*grid.columns+x;
        const item=worker.evaluate(cell(grid,offset));
        state[offset]=item.state;
        counts[item.state]++;
        if(usable(item)) {
          values[offset]={value:item.temperature,deviation:item.deviation,
            stations:item.contributions.map(source=>source.station)};
        }
      }
    }
  }
  const report:Omit<Surface,'resultHash'>={
    version:1,id:obs.dataset.id,time,model:model.id,dataHash:obs.signature,modelHash:hash(model),
    grid,values,state,counts,missing:frame.missing,duplicateReadings:frame.duplicates,
    stats:{tiles:count,...worker.metrics()},
  };
  return {...report,resultHash:reportHash(report)};
}

export function explain(obs:Observations,model:Model,time:string,target:Point) {
  const frame=obs.frame(time);
  const prediction=new Predictor(frame,model).evaluate(target);
  return {dataHash:obs.signature,modelHash:hash(model),time,target,prediction,missing:frame.missing};
}

export function extract(report:Surface,opts:{x:number;y:number;columns:number;rows:number}) {
  const grid=report.grid;
  const x=integer(opts.x,0,grid.columns-1,'window.x');
  const y=integer(opts.y,0,grid.rows-1,'window.y');
  const columns=integer(opts.columns,1,grid.columns-x,'window.columns');
  const rows=integer(opts.rows,1,grid.rows-y,'window.rows');
  const values=[];
  for(let row=y;row<y+rows;row++) {
    for(let col=x;col<x+columns;col++) {
      const index=row*grid.columns+col;
      values.push({row,col,terrain:grid.terrain[index],state:report.state[index],value:report.values[index]});
    }
  }
  return {x,y,columns,rows,values,time:report.time,source:report.resultHash};
}

export function quantiles(values:number[],fractions:number[]):(number|null)[] {
  requireThat(fractions.every(n=>Number.isFinite(n) && n>=0 && n<=1),'quantiles','分位数需在 0 至 1');
  if(!values.length) {
    return fractions.map(()=>null);
  }
  const sorted=values.slice().sort((a,b)=>a-b);
  return fractions.map(p=>{
    const index=p*(sorted.length-1);
    const lower=Math.floor(index);
    return sorted[lower]+(sorted[Math.ceil(index)]-sorted[lower])*(index-lower);
  });
}

export function statistics(report:Surface) {
  const measured=report.values.flatMap((item,i)=>item && report.state[i]==='estimated'?[item.value]:[]);
  const uncertain=report.values.flatMap((item,i)=>item && report.state[i]==='uncertain'?[item.value]:[]);
  return {time:report.time,source:report.resultHash,counts:report.counts,
    verifiedQuantiles:quantiles(measured,[0,.1,.5,.9,1]),
    uncertainQuantiles:quantiles(uncertain,[0,.1,.5,.9,1])};
}
