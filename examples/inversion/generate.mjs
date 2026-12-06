#!/usr/bin/env node
// 生成“谷底冷、山腰暖、山顶无观测、半山跨分区”的夜间逆温复核资料。
// 运行：node examples/inversion/generate.mjs
// 产出与本目录下的 dataset.json / dataset-added.json / profile.json /
// layers.json / route.json；CLI 与 tests/inversion-acceptance.ts 直接读取它们。
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root=dirname(fileURLToPath(import.meta.url));
mkdirSync(join(root,'out'),{recursive:true});

const TIME='2026-12-04T02:00:00Z';

const profile={
  id:'inversion-night',
  rangeKm:18,
  crossRangeKm:14,
  azimuthDegrees:0,
  sill:6,
  nugget:0.05,
  lapsePerKm:-6.5,
  horizonKm:30,
  neighbors:8,
  minNeighbors:3,
  maxStdDev:5,
};

// 分区边界为 x+y=12（公里）：西南三角是 valley，其余域内是 slope。
const layers={
  id:'north-ridge-county-layers',
  name:'北岭县域夜间多海拔层标记',
  blendKm:1.2,
  evidence:{minStations:2,minSpreadM:120,z:1.96,maxResidualC:1.5,pairSpreadM:200},
  regions:[
    {id:'valley',geometry:{type:'polygon',points:[[0,0],[12,0],[0,12]]}},
    {id:'slope',geometry:{type:'polygon',points:[[12,0],[20,0],[20,20],[0,20],[0,12]]}},
  ],
  layers:[
    {id:'cold-pool',name:'谷底冷空气层',regions:['valley'],lowerM:-500,upperM:350,lapsePerKm:7},
    {id:'warm-inversion',name:'半山逆温暖层',regions:['valley','slope'],lowerM:350,upperM:900,lapsePerKm:10},
    {id:'free-air',name:'山顶以上正常递减层',regions:['slope'],lowerM:900,upperM:9000,lapsePerKm:-6.5},
  ],
};

// 路线：谷底起步 -> 半山三次跨越 x+y=12 分区边界（含来回）-> 山顶无观测段。
const route=[
  {x:0.8,y:0.8,elevation:150},
  {x:5,y:4,elevation:300},
  {x:8,y:4,elevation:520},   // 正好在分界线上（第一次进入 slope）
  {x:11,y:6,elevation:660}, // 暖层内，base 时高于最高站 W01(560)
  {x:4,y:7,elevation:560},   // 跨回 valley（来回）
  {x:9,y:9,elevation:680},   // 再次进入 slope
  {x:14,y:14,elevation:1360},// 山顶：所有站点都远低于此
];

const grid={
  x:0,y:0,columns:11,rows:11,dx:2,dy:2,
  terrain:Array.from({length:121},(_,i)=>{
    const col=i%11;
    const row=Math.floor(i/11);
    return 100+90*(col+row); // 与路线同一抬升趋势：(x,y)=(2c,2r) -> 100+45(x+y)
  }),
};

const baseStations=[
  {id:'V01',x:1.5,y:1.0,elevation:110,zone:'valley',noise:0.05},
  {id:'V02',x:3.5,y:2.5,elevation:180,zone:'valley',noise:0.05},
  {id:'V03',x:5.5,y:3.5,elevation:260,zone:'valley',noise:0.08},
  {id:'V04',x:2.0,y:5.5,elevation:320,zone:'valley',noise:0.07},
  {id:'W01',x:8.5,y:4.5,elevation:560,zone:'slope',noise:0.05},
];

// 补的“一个可靠站”：暖层内第二个正常、低噪声站点。
const addedStation={id:'W02',x:11.5,y:6.5,elevation:700,zone:'slope',noise:0.04};

const readings=(stations)=>stations.map(s=>{
  let temperature;
  if(s.id==='V01') temperature=-4.0;
  else if(s.id==='V02') temperature=-3.5;
  else if(s.id==='V03') temperature=-2.9;
  else if(s.id==='V04') temperature=-2.5;
  else if(s.id==='W01') temperature=1.8;
  else temperature=3.0; // W02：与 W01 构成约 +8.6°C/km 的可靠逆温梯度
  return {station:s.id,time:TIME,temperature,quality:'normal'};
});

const dataset=(stations,id)=>({id,stations,observations:readings(stations),grid});

writeFileSync(join(root,'profile.json'),JSON.stringify(profile,null,2)+'\n');
writeFileSync(join(root,'layers.json'),JSON.stringify(layers,null,2)+'\n');
writeFileSync(join(root,'route.json'),JSON.stringify(route,null,2)+'\n');
writeFileSync(join(root,'dataset.json'),JSON.stringify(dataset(baseStations,'inversion-base'),null,2)+'\n');
writeFileSync(join(root,'dataset-added.json'),
  JSON.stringify(dataset([...baseStations,addedStation],'inversion-with-w02'),null,2)+'\n');
console.log('wrote example inputs to',root);
