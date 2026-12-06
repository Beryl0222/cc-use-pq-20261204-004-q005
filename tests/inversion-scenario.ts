
import { readDataset,readModel,type Dataset,type Model,type Point } from '../src/data/contract.js';
import { readLayerPlan,type LayerPlan } from '../src/layers/plan.js';

/** 夜间逆温复核标准资料：谷底冷、山腰暖、山顶无观测、半山跨分区。 */
export const SCENARIO_TIME='2026-12-04T02:00:00Z';

export const scenarioProfile:Model=readModel({
  id:'inversion-night',rangeKm:18,crossRangeKm:14,azimuthDegrees:0,sill:6,nugget:.05,
  lapsePerKm:-6.5,horizonKm:30,neighbors:8,minNeighbors:3,maxStdDev:5,
});

export const scenarioPlan:LayerPlan=readLayerPlan({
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
});

export const scenarioRoute:Point[]=[
  {x:0.8,y:0.8,elevation:150},
  {x:5,y:4,elevation:300},
  {x:8,y:4,elevation:520},
  {x:11,y:6,elevation:660},
  {x:4,y:7,elevation:560},
  {x:9,y:9,elevation:680},
  {x:14,y:14,elevation:1360},
];

const grid={
  x:0,y:0,columns:11,rows:11,dx:2,dy:2,
  terrain:Array.from({length:121},(_,i)=>100+90*(i%11+Math.floor(i/11))),
};

const baseStations=[
  {id:'V01',x:1.5,y:1.0,elevation:110,zone:'valley',noise:.05},
  {id:'V02',x:3.5,y:2.5,elevation:180,zone:'valley',noise:.05},
  {id:'V03',x:5.5,y:3.5,elevation:260,zone:'valley',noise:.08},
  {id:'V04',x:2.0,y:5.5,elevation:320,zone:'valley',noise:.07},
  {id:'W01',x:8.5,y:4.5,elevation:560,zone:'slope',noise:.05},
];

const addedStation={id:'W02',x:11.5,y:6.5,elevation:700,zone:'slope',noise:.04};

const temperatures:Record<string,number>={V01:-4.0,V02:-3.5,V03:-2.9,V04:-2.5,W01:1.8,W02:3.0};

function build(stations:typeof baseStations | (typeof baseStations)[number][]):Dataset {
  const list=stations as typeof baseStations;
  return readDataset({
    id:list.length===baseStations.length?'inversion-base':'inversion-with-w02',
    stations:list,
    observations:list.map(s=>({station:s.id,time:SCENARIO_TIME,temperature:temperatures[s.id],quality:'normal' as const})),
    grid,
  });
}

export function baseScenario():Dataset {
  return build(baseStations);
}

export function addedScenario():Dataset {
  return build([...baseStations,addedStation]);
}

/** 两个有依据但方向相反的层解释共用的待核小资料。 */
export function ambiguityScenario():{dataset:Dataset;plan:LayerPlan;model:Model;route:Point[];options:{spacing:number;minimumGradient:number;z:number}} {
  const stations=[
    {id:'L1',x:2,y:2,elevation:100,zone:'county',noise:.02,t:10},
    {id:'L2',x:4,y:2,elevation:300,zone:'county',noise:.02,t:8.4},
    {id:'I1',x:6,y:2,elevation:500,zone:'county',noise:.02,t:-2},
    {id:'I2',x:8,y:2,elevation:800,zone:'county',noise:.02,t:1.6},
  ];
  const dataset=readDataset({
    id:'ambiguity',
    stations:stations.map(({t:_,...site})=>site),
    observations:stations.map(s=>({station:s.id,time:SCENARIO_TIME,temperature:s.t,quality:'normal' as const})),
    grid:{x:0,y:0,columns:20,rows:20,dx:2,dy:2,terrain:new Array(400).fill(0)},
  });
  const plan=readLayerPlan({
    id:'ambiguity-plan',blendKm:.5,
    evidence:{minStations:2,minSpreadM:100,z:.5,maxResidualC:5,pairSpreadM:100},
    regions:[{id:'county',geometry:{type:'polygon',points:[[0,0],[40,0],[40,40],[0,40]]}}],
    layers:[
      {id:'low-cool',regions:['county'],lowerM:-500,upperM:400,lapsePerKm:-8},
      {id:'high-warm',regions:['county'],lowerM:400,upperM:1000,lapsePerKm:12},
    ],
  });
  const model=readModel({id:'ambiguity-model',rangeKm:30,crossRangeKm:30,sill:4,nugget:.02,
    lapsePerKm:-6.5,horizonKm:60,neighbors:8,minNeighbors:3,maxStdDev:20});
  const route:Point[]=[{x:14,y:2,elevation:400},{x:15,y:2,elevation:900}];
  return {dataset,plan,model,route,options:{spacing:.5,minimumGradient:.05,z:.2}};
}
