
import { integer,number,ordered,requireThat,type Model } from '../data/contract.js';
import { type Observations } from '../data/samples.js';
import { Predictor,usable } from '../operator/kriging.js';
import { quantiles } from '../operator/surface.js';

type Mode='station'|'zone';
type Decision='measured'|'no-support'|'invalid'|'source-estimated';

interface Check {
  station:string;
  zone:string;
  observed:number;
  predicted:number|null;
  deviation:number|null;
  error:number|null;
  covered:boolean|null;
  decision:Decision;
}

class Aggregate {
  total=0;
  measured=0;
  unavailable=0;
  estimatedSource=0;
  covered=0;
  signed=0;
  absolute=0;
  squared=0;
  readonly errors:number[]=[];

  add(check:Check):void {
    this.total++;
    if(check.decision==='source-estimated') {
      this.estimatedSource++;
      return;
    }
    if(check.error===null) {
      this.unavailable++;
      return;
    }
    this.measured++;
    this.covered+=Number(check.covered);
    this.signed+=check.error;
    this.absolute+=Math.abs(check.error);
    this.squared+=check.error*check.error;
    this.errors.push(Math.abs(check.error));
  }

  read() {
    return {total:this.total,measured:this.measured,unavailable:this.unavailable,estimatedSource:this.estimatedSource,
      meanError:this.measured?this.signed/this.measured:null,
      meanAbsoluteError:this.measured?this.absolute/this.measured:null,
      rootMeanSquaredError:this.measured?Math.sqrt(this.squared/this.measured):null,
      coverage:this.measured?this.covered/this.measured:null,quantiles:quantiles(this.errors,[.5,.9,1])};
  }
}

export function validation(obs:Observations,profile:Model,time:string,mode:Mode,z=1.96) {
  requireThat(mode==='station' || mode==='zone','mode','需要 station 或 zone');
  number(z,.1,8,'z');
  const origin=obs.frame(time);
  const shared=new Map<string,Predictor>();
  const results:Check[]=[];
  const groups=new Map<string,Aggregate>();
  const whole=new Aggregate();
  for(const sample of origin.samples) {
    const {id,zone}=sample.station;
    const key=mode==='zone'?zone:id;
    const partial={station:id,zone,observed:sample.temperature};
    let checked:Check;
    if(sample.quality==='estimated') {
      checked={...partial,predicted:null,deviation:null,error:null,covered:null,decision:'source-estimated'};
    } else {
      let engine=shared.get(key);
      if(!engine) {
        const excluded=mode==='zone'?obs.exclusions(zone):new Set([id]);
        engine=new Predictor(obs.frame(time,excluded),profile,12);
        shared.set(key,engine);
      }
      const prediction=engine.evaluate(sample.station);
      if(usable(prediction)) {
        const error=prediction.temperature-sample.temperature;
        const deviation=Math.sqrt(prediction.variance+sample.variance);
        checked={...partial,predicted:prediction.temperature,deviation,error,covered:Math.abs(error)<=z*deviation,
          decision:'measured'};
      } else {
        checked={...partial,predicted:null,deviation:null,error:null,covered:null,
          decision:prediction.state==='unstable'?'invalid':'no-support'};
      }
    }
    whole.add(checked);
    let group=groups.get(zone);
    if(!group) {
      group=new Aggregate();
      groups.set(zone,group);
    }
    group.add(checked);
    results.push(checked);
  }
  return {time,model:profile.id,mode,z,missing:origin.missing,complete:whole.read(),
    zones:ordered(groups.keys()).map(zone=>({zone,...groups.get(zone)!.read()})),results};
}

interface Rule {
  minShare:number;
  penalty:number;
  desiredCoverage:number;
  requireZones:number;
}

export function compareModels(obs:Observations,models:Model[],time:string,mode:Mode,opts:Partial<Rule>={}) {
  requireThat(models.length>0 && models.length<=10,'models','需要一至十个配置');
  requireThat(new Set(models.map(p=>p.id)).size===models.length,'models','配置编号重复');
  const minShare=number(opts.minShare??.75,0,1,'minShare');
  const penalty=number(opts.penalty??4,0,100,'penalty');
  const desiredCoverage=number(opts.desiredCoverage??.85,0,1,'desiredCoverage');
  const requireZones=integer(opts.requireZones??1,1,300,'requireZones');
  const reports=models.map(model=>validation(obs,model,time,mode));
  const commonIds=reports[0].results.filter(row=>row.error!==null).filter(row=>
    reports.every(report=>report.results.some(other=>other.station===row.station && other.error!==null)))
    .map(row=>row.station);
  const common=new Set(commonIds);
  const candidates=reports.map(report=>{
    const aggregate=new Aggregate();
    const zones=new Set<string>();
    for(const row of report.results) {
      if(common.has(row.station)) {
        aggregate.add(row);
        zones.add(row.zone);
      }
    }
    const metrics=aggregate.read();
    const possible=report.complete.total-report.complete.estimatedSource;
    const share=possible?report.complete.measured/possible:0;
    const reasons:string[]=[];
    if(share<minShare) {
      reasons.push('有效留出站点比例不足');
    }
    if(zones.size<requireZones) {
      reasons.push('共同可比分区不足');
    }
    if(metrics.meanAbsoluteError===null) {
      reasons.push('无共同可比站点');
    }
    const cost=metrics.meanAbsoluteError===null?null:
      metrics.meanAbsoluteError+penalty*Math.max(0,desiredCoverage-(metrics.coverage??0));
    return {model:report.model,share,common:metrics,zones:[...zones].sort(),cost,reasons,report};
  });
  candidates.sort((a,b)=>Number(Boolean(a.reasons.length))-Number(Boolean(b.reasons.length))
    || (a.cost??Infinity)-(b.cost??Infinity) || a.model.localeCompare(b.model,'en'));
  return {time,mode,commonIds,selected:candidates.find(item=>!item.reasons.length)?.model??null,candidates};
}
