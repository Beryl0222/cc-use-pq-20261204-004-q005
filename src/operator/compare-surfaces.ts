
import { number,requireThat } from '../data/contract.js';
import { hash } from '../data/samples.js';
import { quantiles,type Surface } from './surface.js';

type Outcome='outside'|'absent'|'uncertain'|'shifted'|'comparable';

interface Tag {
  index:number;
  row:number;
  column:number;
  state:Outcome;
  reference:number|null;
  candidate:number|null;
  shift:number|null;
  shared:number;
  added:string[];
  removed:string[];
}

export interface Group {
  id:string;
  row:number;
  column:number;
  rows:number;
  columns:number;
}

function run(before:Surface,after:Surface,tolerance:number,index:number):Tag {
  const columns=before.grid.columns;
  const row=Math.floor(index/columns);
  const column=index%columns;
  const first=before.values[index];
  const second=after.values[index];
  const record={index,row,column,reference:first?.value??null,candidate:second?.value??null};
  if(before.state[index]==='outside') {
    return {...record,state:'outside',shift:null,shared:0,added:[],removed:[]};
  }
  const a=new Set(first?.stations??[]);
  const b=new Set(second?.stations??[]);
  const removed=[...a].filter(item=>!b.has(item));
  const added=[...b].filter(item=>!a.has(item));
  const shared=a.size-removed.length;
  if(!first || !second) {
    return {...record,state:'absent',shift:null,shared,added,removed};
  }
  const shift=second.value-first.value;
  const state=before.state[index]==='uncertain' || after.state[index]==='uncertain' ? 'uncertain'
    : Math.abs(shift)>tolerance ? 'shifted':'comparable';
  return {...record,state,shift,shared,added,removed};
}

class Evidence {
  private readonly selected:number[]=[];
  private readonly concerning:number[]=[];
  private readonly swaps=new Map<string,{added:number;removed:number}>();
  private readonly counts:Record<Outcome,number>={outside:0,absent:0,uncertain:0,shifted:0,comparable:0};
  private squared=0;

  write(tag:Tag):void {
    this.counts[tag.state]++;
    if(tag.shift!==null) {
      if(tag.state==='uncertain') {
        this.concerning.push(tag.shift);
      } else {
        this.selected.push(tag.shift);
        this.squared+=tag.shift*tag.shift;
      }
    }
    for(const id of tag.added) {
      const swap=this.swaps.get(id)??{added:0,removed:0};
      swap.added++;
      this.swaps.set(id,swap);
    }
    for(const id of tag.removed) {
      const swap=this.swaps.get(id)??{added:0,removed:0};
      swap.removed++;
      this.swaps.set(id,swap);
    }
  }

  read() {
    const {selected,concerning,squared}=this;
    return {counts:this.counts,numeric:quantiles(selected,[0,.25,.5,.75,1]),
      uncertain:quantiles(concerning,[0,.25,.5,.75,1]),
      rootMeanSquaredShift:selected.length?Math.sqrt(squared/selected.length):null,
      support:[...this.swaps].sort(([a],[b])=>a.localeCompare(b,'en')).map(([station,m])=>({station,...m}))};
  }
}

function group(tags:Tag[],grid:Surface['grid'],item:Group) {
  requireThat(Number.isSafeInteger(item.rows) && Number.isSafeInteger(item.row) && item.row>=0 &&
    item.rows>0 && item.row+item.rows<=grid.rows && Number.isSafeInteger(item.columns)
    && Number.isSafeInteger(item.column) && item.column>=0 && item.columns>0 &&
    item.column+item.columns<=grid.columns,'group','格区超出范围');
  const data=new Evidence();
  for(let y=item.row;y<item.row+item.rows;y++) {
    for(let x=item.column;x<item.column+item.columns;x++) {
      data.write(tags[y*grid.columns+x]);
    }
  }
  return {area:item,...data.read()};
}

export function compareSurfaces(before:Surface,after:Surface,threshold:number,groups:Group[]=[]) {
  const tolerance=number(threshold,0,100,'tolerance');
  requireThat(before.time===after.time && before.dataHash===after.dataHash && hash(before.grid)===hash(after.grid),
    'surface','只能比较同时间和同输入的模型');
  requireThat(groups.length<=32 && new Set(groups.map(g=>g.id)).size===groups.length,'groups','分区太多或使用相同编号');
  const all=new Evidence();
  const tags=before.values.map((_,index)=>{
    const tag=run(before,after,tolerance,index);
    all.write(tag);
    return tag;
  });
  return {before:before.resultHash,after:after.resultHash,time:before.time,tolerance,
    whole:all.read(),groups:groups.map(item=>group(tags,before.grid,item)),tags};
}
