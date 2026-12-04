
import { readDataset,readModel } from '../src/data/contract.js';
import { Observations } from '../src/data/samples.js';

export const times=['2026-12-04T00:00:00Z','2026-12-04T06:00:00Z','2026-12-04T12:00:00Z','2026-12-05T06:00:00Z'];
export const profile=readModel({id:'local',rangeKm:23,crossRangeKm:18,sill:9,nugget:.08,
  neighbors:5,minNeighbors:3,horizonKm:25,maxStdDev:5});
export function input() {
  const stations=[
    {id:'A',x:0,y:0,elevation:100,zone:'low',noise:.04},
    {id:'B',x:10,y:0,elevation:300,zone:'low',noise:.04},
    {id:'C',x:0,y:10,elevation:500,zone:'low',noise:.09},
    {id:'D',x:10,y:10,elevation:600,zone:'high',noise:.05},
    {id:'E',x:16,y:4,elevation:100,zone:'high',noise:.08},
    {id:'F',x:4,y:16,elevation:800,zone:'high',noise:.06},
    {id:'Z',x:90,y:70,elevation:150,zone:'far',noise:.06},
  ];
  const observations=times.flatMap((time,t)=>stations.map((s,i)=>({
    station:s.id,time,
    temperature:i===6&&t===1?null:20-t*10+Math.cos(i)*.4-profile.lapsePerKm*-s.elevation/1000,
    quality:i===6&&t===1?'missing':i===4&&t===2?'estimated':'normal',
  })));
  observations.push({...observations[0]});
  const grid={x:0,y:0,columns:7,rows:5,dx:4,dy:4,
    terrain:Array.from({length:35},(_,i)=>i===3||i===29?null:100+(i%5)*100)};
  return {id:'test-valley',stations,observations,grid};
}
export function data() {
  return new Observations(readDataset(input()));
}
