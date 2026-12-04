
import { createHash } from 'node:crypto';
import { type Dataset, type Observation, type Station, ordered, requireThat } from './contract.js';

export interface Sample {
  station:Station;
  temperature:number;
  variance:number;
  quality:'normal'|'estimated';
}

export interface Frame {
  time:string;
  samples:Sample[];
  missing:string[];
  duplicates:number;
}

export function stable(value:unknown):string {
  return JSON.stringify(value,(_,v)=>{
    if(v===null || typeof v!=='object' || Array.isArray(v)) {
      return v;
    }
    return Object.fromEntries(ordered(Object.keys(v)).map(key=>[key,v[key]]));
  });
}

export function hash(value:unknown):string {
  return createHash('sha256').update(stable(value)).digest('hex');
}

function key(obs:Observation):string {
  return obs.time+'/'+obs.station;
}

export class Observations {
  readonly times:string[];
  readonly signature:string;
  readonly duplicates:number;
  private readonly byTime=new Map<string,Map<string,Observation>>();
  private readonly repeated=new Map<string,number>();
  private readonly stations=new Map<string,Station>();

  constructor(readonly dataset:Dataset) {
    dataset.stations.forEach(site=>this.stations.set(site.id,site));
    const exact=new Map<string,Observation>();
    let duplicates=0;
    for(const row of dataset.observations) {
      const index=key(row);
      const old=exact.get(index);
      if(old) {
        requireThat(old.temperature===row.temperature && old.quality===row.quality,'observations',
          '同站同一时刻有冲突 '+index);
        duplicates++;
        this.repeated.set(row.time,(this.repeated.get(row.time)??0)+1);
        continue;
      }
      exact.set(index,row);
      let time=this.byTime.get(row.time);
      if(!time) {
        time=new Map();
        this.byTime.set(row.time,time);
      }
      time.set(row.station,row);
    }
    this.times=ordered(this.byTime.keys());
    this.duplicates=duplicates;
    this.signature=hash({id:dataset.id,stations:dataset.stations,grid:dataset.grid,
      observations:ordered(exact.keys()).map(id=>exact.get(id))});
  }

  frame(time:string,excluded:ReadonlySet<string>=new Set()):Frame {
    const records=this.byTime.get(time);
    requireThat(records,'time','采集中未登记该时刻');
    const samples:Sample[]=[];
    const missing:string[]=[];
    for(const key of ordered(this.stations.keys())) {
      if(excluded.has(key)) {
        continue;
      }
      const obs=records.get(key);
      const station=this.stations.get(key)!;
      if(!obs || obs.quality==='missing' || obs.temperature===null) {
        missing.push(key);
        continue;
      }
      samples.push({station,temperature:obs.temperature,variance:station.noise*(obs.quality==='estimated'?4:1),
        quality:obs.quality});
    }
    return {time,samples,missing,duplicates:this.repeated.get(time)??0};
  }

  zones():string[] {
    return ordered(new Set([...this.stations.values()].map(station=>station.zone)));
  }

  exclusions(zone:string):Set<string> {
    const ids=new Set<string>();
    for(const station of this.stations.values()) {
      if(station.zone===zone) {
        ids.add(station.id);
      }
    }
    requireThat(ids.size,'zone','未登记该分区');
    return ids;
  }
}
