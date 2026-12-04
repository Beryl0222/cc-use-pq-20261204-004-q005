
import { cell,requireThat } from '../data/contract.js';
import { type Surface } from './surface.js';

interface StationUse {
  id:string;
  cells:number;
  certain:number;
  uncertain:number;
  xmin:number;
  xmax:number;
  ymin:number;
  ymax:number;
}

function first(id:string,x:number,y:number):StationUse {
  return {id,cells:0,certain:0,uncertain:0,xmin:x,xmax:x,ymin:y,ymax:y};
}

function update(row:StationUse,x:number,y:number,uncertain:boolean):void {
  row.cells++;
  row[uncertain?'uncertain':'certain']++;
  row.xmin=Math.min(row.xmin,x);
  row.xmax=Math.max(row.xmax,x);
  row.ymin=Math.min(row.ymin,y);
  row.ymax=Math.max(row.ymax,y);
}

export function contributors(report:Surface) {
  requireThat(report.values.length===report.grid.columns*report.grid.rows,'report','网格和数值不一致');
  const use=new Map<string,StationUse>();
  let computed=0;
  let evidence=0;
  for(const [index,item] of report.values.entries()) {
    if(!item) {
      continue;
    }
    const position=cell(report.grid,index)!;
    const uncertain=report.state[index]==='uncertain';
    computed++;
    evidence+=item.stations.length;
    for(const name of item.stations) {
      const prior=use.get(name)??first(name,position.x,position.y);
      update(prior,position.x,position.y,uncertain);
      use.set(name,prior);
    }
  }
  return {
    source:report.resultHash,time:report.time,overGrid:computed,stationContributions:evidence,
    stations:[...use.values()].sort((a,b)=>b.cells-a.cells || a.id.localeCompare(b.id,'en'))
      .map(row=>({id:row.id,cells:row.cells,certain:row.certain,uncertain:row.uncertain,box:{xmin:row.xmin,xmax:row.xmax,ymin:row.ymin,ymax:row.ymax}})),
  };
}
