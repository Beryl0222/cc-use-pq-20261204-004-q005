
export class DataError extends Error {
  constructor(readonly field:string, message:string) {
    super(field+' · '+message);
  }
}

export function requireThat(ok:unknown,field:string,message:string):asserts ok {
  if(!ok) {
    throw new DataError(field,message);
  }
}

export function object(value:unknown, field:string):Record<string,unknown> {
  requireThat(value!==null && typeof value==='object' && !Array.isArray(value),field,'需要对象');
  return value as Record<string,unknown>;
}

export function number(value:unknown, floor:number, ceiling:number, field:string):number {
  requireThat(typeof value==='number' && Number.isFinite(value) && value>=floor && value<=ceiling,field,'数值超出范围');
  return value===0?0:value;
}

export function integer(value:unknown, floor:number, ceiling:number, field:string):number {
  const n=number(value,floor,ceiling,field);
  requireThat(Number.isSafeInteger(n),field,'需要整数');
  return n;
}

export function identifier(value:unknown,field:string):string {
  requireThat(typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,47}$/.test(value),field,'编号无效');
  return value;
}

export function records(value:unknown,floor:number,ceiling:number,field:string):unknown[] {
  requireThat(Array.isArray(value) && value.length>=floor && value.length<=ceiling,field,'条目数量超出范围');
  return value;
}

export function instant(value:unknown,field:string):string {
  requireThat(typeof value==='string' && /^20\d\d-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value),field,'需要精确到秒的 UTC 时间');
  const date=new Date(value);
  requireThat(Number.isFinite(date.getTime()) && date.toISOString().replace('.000Z','Z')===value,field,'时间无效');
  return value;
}

export function ordered(keys:Iterable<string>):string[] {
  return [...keys].sort((a,b)=>a<b?-1:a>b?1:0);
}

export interface Point {
  x:number;
  y:number;
  elevation:number;
}

export interface Station extends Point {
  id:string;
  zone:string;
  noise:number;
}

export interface Observation {
  station:string;
  time:string;
  temperature:number|null;
  quality:'normal'|'estimated'|'missing';
}

export interface Grid {
  x:number;
  y:number;
  columns:number;
  rows:number;
  dx:number;
  dy:number;
  terrain:(number|null)[];
}

export interface Dataset {
  id:string;
  stations:Station[];
  observations:Observation[];
  grid:Grid;
}

export interface Model {
  id:string;
  rangeKm:number;
  crossRangeKm:number;
  azimuthDegrees:number;
  sill:number;
  nugget:number;
  lapsePerKm:number;
  horizonKm:number;
  neighbors:number;
  minNeighbors:number;
  maxStdDev:number;
}

export function point(input:unknown):Point {
  const raw=object(input,'位置');
  return {x:number(raw.x,-10000,10000,'x'),y:number(raw.y,-10000,10000,'y'),
    elevation:number(raw.elevation,-500,9000,'elevation')};
}

function station(input:unknown):Station {
  const raw=object(input,'站点');
  return {id:identifier(raw.id,'station'),zone:identifier(raw.zone,'zone'),...point(raw),
    noise:number(raw.noise,.001,25,'noise')};
}

function observation(input:unknown):Observation {
  const raw=object(input,'读数');
  const quality=raw.quality??(raw.temperature===null?'missing':'normal');
  requireThat(quality==='normal' || quality==='estimated' || quality==='missing','quality','状态无效');
  const temperature=quality==='missing'?null:number(raw.temperature,-100,100,'temperature');
  requireThat(quality!=='missing' || raw.temperature===null,'temperature','缺测行必须用 null');
  return {station:identifier(raw.station,'station'),time:instant(raw.time,'time'),temperature,quality};
}

export function cell(grid:Grid,i:number):Point|null {
  const elevation=grid.terrain[i];
  return elevation===null?null:{
    x:grid.x+(i%grid.columns)*grid.dx,
    y:grid.y+Math.floor(i/grid.columns)*grid.dy,
    elevation,
  };
}

function grid(input:unknown):Grid {
  const raw=object(input,'栅格');
  const columns=integer(raw.columns,1,256,'columns');
  const rows=integer(raw.rows,1,256,'rows');
  const terrain=records(raw.terrain,columns*rows,columns*rows,'terrain');
  const x=number(raw.x,-10000,10000,'x');
  const y=number(raw.y,-10000,10000,'y');
  const dx=number(raw.dx,.001,500,'dx');
  const dy=number(raw.dy,.001,500,'dy');
  requireThat(x+(columns-1)*dx<=10000 && y+(rows-1)*dy<=10000,'grid','坐标超出范围');
  return {x,y,columns,rows,dx,dy,terrain:terrain.map((value,i)=>value===null?null:number(value,-500,9000,'terrain '+i))};
}

export function readDataset(input:unknown):Dataset {
  const raw=object(input,'资料');
  const sites=records(raw.stations,1,300,'stations').map(station);
  const known=new Set(sites.map(s=>s.id));
  requireThat(known.size===sites.length,'stations','重复站点');
  const observations=records(raw.observations,1,100_000,'observations').map(observation);
  for(const item of observations) {
    requireThat(known.has(item.station),'observations','未注册的站点 '+item.station);
  }
  sites.sort((a,b)=>a.id<b.id?-1:a.id>b.id?1:0);
  return {id:identifier(raw.id,'dataset'),stations:sites,observations,grid:grid(raw.grid)};
}

export function readModel(input:unknown):Model {
  const raw=object(input,'模型');
  const neighbors=integer(raw.neighbors??12,2,32,'neighbors');
  return {
    id:identifier(raw.id,'profile'),
    rangeKm:number(raw.rangeKm,1,5000,'rangeKm'),
    crossRangeKm:number(raw.crossRangeKm??raw.rangeKm,1,5000,'crossRangeKm'),
    azimuthDegrees:number(raw.azimuthDegrees??0,0,359.999999,'azimuthDegrees'),
    sill:number(raw.sill,.01,10000,'sill'),
    nugget:number(raw.nugget??.04,0,100,'nugget'),
    lapsePerKm:number(raw.lapsePerKm??-6.5,-20,10,'lapsePerKm'),
    horizonKm:number(raw.horizonKm??200,.001,10000,'horizonKm'),
    neighbors,
    minNeighbors:integer(raw.minNeighbors??3,2,neighbors,'minNeighbors'),
    maxStdDev:number(raw.maxStdDev??5,.001,100,'maxStdDev'),
  };
}
