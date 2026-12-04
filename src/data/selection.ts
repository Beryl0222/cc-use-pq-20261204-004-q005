
import { instant,integer,identifier,records,requireThat,type Dataset } from './contract.js';
import { Observations } from './samples.js';

interface ArchiveRow {
  time:string;
  available:number;
  estimated:number;
  missing:number;
  duplicates:number;
  zones:{id:string;normal:number;estimated:number;missing:number}[];
}

export function inventory(data:Observations,range:{from?:string;until?:string;limit?:number}={}) {
  const from=range.from??data.times[0];
  const until=range.until??data.times.at(-1)!;
  instant(from,'from');
  instant(until,'until');
  requireThat(from<=until,'range','结束早于开始');
  const cap=integer(range.limit??50,1,500,'limit');
  const stations=new Map(data.dataset.stations.map(site=>[site.id,site]));
  const times=data.times.filter(t=>t>=from && t<=until);
  const zones=data.zones();
  const rows:ArchiveRow[]=[];
  for(const time of times.slice(0,cap)) {
    const frame=data.frame(time);
    const stats=new Map(zones.map(id=>[id,{id,normal:0,estimated:0,missing:0}]));
    for(const row of frame.samples) {
      stats.get(row.station.zone)![row.quality]++;
    }
    for(const id of frame.missing) {
      stats.get(stations.get(id)!.zone)!.missing++;
    }
    rows.push({time,available:frame.samples.length,estimated:frame.samples.filter(m=>m.quality==='estimated').length,
      missing:frame.missing.length,duplicates:frame.duplicates,zones:[...stats.values()]});
  }
  return {id:data.dataset.id,source:data.signature,from,until,more:rows.length<times.length,
    stations:data.dataset.stations.length,rows};
}

export function subset(data:Observations,condition:{name:string;zones?:unknown;times?:unknown}):Observations {
  const name=identifier(condition.name,'新采集编号');
  const rule=new Set(data.zones());
  const zones=condition.zones===undefined?rule:new Set(records(condition.zones,1,300,'zones')
    .map(zone=>identifier(zone,'zone')));
  requireThat([...zones].every(zone=>rule.has(zone)),'zone','至少一个未登记分区');
  const available=new Set(data.times);
  const times=condition.times===undefined?available:new Set(records(condition.times,1,500,'times').map(t=>instant(t,'time')));
  requireThat([...times].every(time=>available.has(time)),'time','至少一个未登记时刻');
  const stations=data.dataset.stations.filter(site=>zones.has(site.zone));
  const ids=new Set(stations.map(row=>row.id));
  const observations=data.dataset.observations.filter(row=>times.has(row.time) && ids.has(row.station));
  requireThat(observations.length,'subset','选择范围没有记录');
  requireThat(new Set(observations.map(row=>row.time)).size===times.size,'subset','有选定时刻在所选站点无记录');
  const dataset:Dataset={id:name,stations,observations,grid:data.dataset.grid};
  return new Observations(dataset);
}
