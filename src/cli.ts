
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { instant,integer,number,object,point,records,identifier,readDataset,readModel,requireThat } from './data/contract.js';
import { Observations } from './data/samples.js';
import { explain,extract,statistics,surface } from './operator/surface.js';
import { compareModels,validation } from './validation/cross.js';
import { changes,timeline } from './validation/front.js';
import { variogram } from './validation/pairs.js';
import { transect } from './validation/transect.js';
import { surveillance } from './validation/stations.js';
import { sensitivity,altitudeRange } from './operator/sensitivity.js';
import { compareSurfaces } from './operator/compare-surfaces.js';
import { contributors } from './operator/contributions.js';
import { coverage } from './operator/coverage.js';
import { calibrate } from './validation/calibration.js';
import { inventory,subset } from './data/selection.js';
import { atomic,bounded,Reports } from './storage/reports.js';
import { analyzeLayers,layerTransect,layerValidation,readLayerPlan,type ProfileMode } from './layers/index.js';

const commands={
  surface:'--data DATA --profile MODEL --time UTC [--tile N --cache N --out FILE]',
  explain:'--data DATA --profile MODEL --time UTC --x KM --y KM --elevation M',
  validate:'--data DATA --profile MODEL --time UTC [--mode station|zone --z N] [--layers PLAN]',
  compare:'--data DATA --profiles MODELS --time UTC [--mode station|zone --share N]',
  changes:'--data DATA --profile MODEL --from UTC --to UTC [--threshold N --z N --minimum N --diagonal 0|1]',
  timeline:'--data DATA --profile MODEL --times UTC,UTC [--threshold N]',
  variogram:'--data DATA --profile MODEL --time UTC --edges N,N [--direction N --tolerance N --estimated 0|1]',
  transect:'--data DATA --profile MODEL --time UTC --route FILE [--spacing KM --gradient N --z N] [--layers PLAN --out FILE]',
  'layer-route':'--data DATA --layers PLAN --time UTC --route FILE [--profile MODEL] [--spacing KM --gradient N --z N --minimum N --basis auto|default|layered] [--out FILE]',
  review:'layer-route 的别名（层位路线复核）：参数同 layer-route',
  'inversion-route':'layer-route 的别名（逆温路线复核）：参数同 layer-route',
  layers:'--data DATA --layers PLAN --time UTC [--profile MODEL] [--z N] [--out FILE]',
  layer:'layers 的别名：--data DATA --layers PLAN --time UTC [--profile MODEL] [--z N] [--out FILE]',
  'layer-check':'layers 的别名（层证据分析）：参数同 layers',
  inversion:'layers 的别名：--data DATA --layers PLAN --time UTC [--profile MODEL] [--z N] [--out FILE]',
  surveillance:'--data DATA --profile MODEL --stations ID,ID [--gap HOURS --signal N]',
  sensitivity:'--data DATA --profile MODEL --time UTC --x KM --y KM --elevation M [--threshold N]',
  altitude:'--data DATA --profile MODEL --time UTC --x KM --y KM --elevation M --low N --high N --offsets N,N',
  'compare-surfaces':'--data DATA --profile MODEL --candidate MODEL --time UTC [--threshold N]',
  coverage:'--data DATA --profile MODEL --time UTC [--arc DEGREES]',
  calibrate:'--data DATA --profile MODEL --training UTC,UTC --verification UTC [--mode station|zone]',
  inventory:'--data DATA [--from UTC --until UTC --limit N]',
  subset:'--data DATA --selection JSON --out FILE',
  save:'--data DATA --profile MODEL --time UTC --archive DIR --id NAME',
  list:'--archive DIR',
  show:'--archive DIR --id NAME',
  crop:'--archive DIR --id NAME --x N --y N --columns N --rows N',
  stats:'--archive DIR --id NAME',
  contributors:'--archive DIR --id NAME',
  audit:'--archive DIR',
  recover:'--archive DIR',
};

class Args {
  readonly command:string;
  private readonly values=new Map<string,string>();
  constructor(input:string[]) {
    this.command=input[0]??'--help';
    for(let i=1;i<input.length;i+=2) {
      const key=input[i];
      const value=input[i+1];
      requireThat(/^--[a-z]+$/.test(key) && value && !value.startsWith('--') && !this.values.has(key),
        'options','参数无值或重复 '+key);
      this.values.set(key,value);
    }
  }

  take(key:string,fallback?:string):string {
    const value=this.values.get(key)??fallback;
    requireThat(value!==undefined,key,'需要指定该参数');
    this.values.delete(key);
    return value;
  }

  num(key:string,fallback?:number):number {
    const value=this.take(key,fallback===undefined?undefined:String(fallback));
    requireThat(/^-?\d+(?:\.\d+)?$/.test(value),key,'需要十进制数字');
    return number(Number(value),-1e10,1e10,key);
  }

  whole(key:string,fallback?:number):number {
    return integer(this.num(key,fallback),0,Number.MAX_SAFE_INTEGER,key);
  }

  flag(key:string):boolean {
    return integer(this.num(key,0),0,1,key)===1;
  }

  end():void {
    requireThat(!this.values.size,'options','未知选项 '+[...this.values.keys()].join('、'));
  }
}

function json(path:string):unknown {
  return JSON.parse(bounded(path));
}

function inputs(args:Args) {
  return new Observations(readDataset(json(args.take('--data'))));
}

function model(args:Args) {
  return readModel(json(args.take('--profile')));
}

/** 未提供 --profile 时的内置默认参数，等价于 README 记录的单一天气尺度口径。 */
function defaultModel() {
  return readModel({id:'layer-default',rangeKm:20,crossRangeKm:20,azimuthDegrees:0,
    sill:9,nugget:.04,lapsePerKm:-6.5,horizonKm:200,neighbors:12,minNeighbors:3,maxStdDev:5});
}

function single(args:Args) {
  return {observations:inputs(args),profile:model(args),time:instant(args.take('--time'),'time')};
}

function mode(args:Args) {
  const text=args.take('--mode','station');
  requireThat(text==='zone' || text==='station','mode','使用 station 或 zone');
  return text;
}

function archive(args:Args) {
  return new Reports(args.take('--archive'));
}

function target(args:Args) {
  return point({x:args.num('--x'),y:args.num('--y'),elevation:args.num('--elevation')});
}

function compareOptions(args:Args) {
  return {threshold:args.num('--threshold',8),z:args.num('--z',1.96),
    minimum:args.whole('--minimum',1),diagonal:args.flag('--diagonal')};
}

export function run(words:string[]):unknown {
  const args=new Args(words);
  switch(args.command) {
    case '--help':
    case 'help':
      args.end();
      return {usage:'cold-front-grid <command> [--option value]',commands:Object.keys(commands),arguments:commands};
    case 'surface': {
      const {observations,profile,time}=single(args);
      const opts={tile:args.whole('--tile',24),cache:args.whole('--cache',128)};
      const output=args.take('--out','');
      args.end();
      const report=surface(observations,profile,time,opts);
      if(output) {
        atomic(output,JSON.stringify(report)+'\n');
        return {output,summary:statistics(report),stats:report.stats};
      }
      return report;
    }
    case 'explain': {
      const {observations,profile,time}=single(args);
      const position=target(args);
      args.end();
      return explain(observations,profile,time,position);
    }
    case 'validate': {
      const {observations,profile,time}=single(args);
      const selected=mode(args);
      const z=args.num('--z',1.96);
      const layersPath=args.take('--layers','');
      args.end();
      if(layersPath) {
        const plan=readLayerPlan(json(layersPath));
        return layerValidation(observations,profile,time,plan,selected,z);
      }
      return validation(observations,profile,time,selected,z);
    }
    case 'compare': {
      const observations=inputs(args);
      const time=instant(args.take('--time'),'time');
      const options=object(json(args.take('--profiles')),'profiles');
      requireThat(Array.isArray(options.models),'models','需要配置列表');
      const profiles=options.models.map(readModel);
      const selected=mode(args);
      const minShare=args.num('--share',.75);
      const requireZones=args.whole('--zones',1);
      args.end();
      return compareModels(observations,profiles,time,selected,{minShare,requireZones});
    }
    case 'changes': {
      const obs=inputs(args);
      const profile=model(args);
      const from=instant(args.take('--from'),'from');
      const to=instant(args.take('--to'),'to');
      const options=compareOptions(args);
      args.end();
      return changes(surface(obs,profile,from),surface(obs,profile,to),options);
    }
    case 'timeline': {
      const obs=inputs(args);
      const profile=model(args);
      const times=args.take('--times').split(',').map(value=>instant(value,'time'));
      const options=compareOptions(args);
      args.end();
      return timeline(obs,profile,times,options);
    }
    case 'variogram': {
      const {observations,profile,time}=single(args);
      const edges=args.take('--edges').split(',').map(text=>{
        requireThat(/^\d+(?:\.\d+)?$/.test(text),'edges','需要十进制距离');
        return Number(text);
      });
      const orientation=args.take('--direction','');
      const tolerance=args.num('--tolerance',25);
      const includeEstimated=args.flag('--estimated');
      args.end();
      return variogram(observations,profile,time,{maxDistance:edges.at(-1)!,edges,
        direction:orientation===''?undefined:Number(orientation),tolerance,includeEstimated});
    }
    case 'transect': {
      const {observations,profile,time}=single(args);
      const route=records(json(args.take('--route')),2,50,'route').map(point);
      const options={spacing:args.num('--spacing',5),minimumGradient:args.num('--gradient',.2),
        z:args.num('--z',1.96),minimumSegments:args.whole('--minimum',1)};
      const layersPath=args.take('--layers','');
      const output=args.take('--out','');
      args.end();
      if(layersPath) {
        const plan=readLayerPlan(json(layersPath));
        const report=layerTransect(observations,profile,time,route,plan,options);
        if(output) {
          atomic(output,JSON.stringify(report)+'\n');
          return {output,kind:report.kind,length:report.length,mode:report.mode,
            activeProfile:report.activeProfile,counts:report.counts};
        }
        return report;
      }
      const report=transect(observations,profile,time,route,options);
      if(output) {
        atomic(output,JSON.stringify(report)+'\n');
        return {output,length:report.length,counts:report.counts};
      }
      return report;
    }
    case 'layer-route':
    case 'review':
    case 'inversion-route': {
      const observations=inputs(args);
      const profileText=args.take('--profile','');
      const profile=profileText?readModel(json(profileText)):defaultModel();
      const time=instant(args.take('--time'),'time');
      const route=records(json(args.take('--route')),2,50,'route').map(point);
      const plan=readLayerPlan(json(args.take('--layers')));
      const basis=args.take('--basis','auto') as ProfileMode;
      requireThat(basis==='auto'||basis==='default'||basis==='layered','basis','使用 auto、default 或 layered');
      const options={spacing:args.num('--spacing',5),minimumGradient:args.num('--gradient',.2),
        z:args.num('--z',1.96),minimumSegments:args.whole('--minimum',1),mode:basis};
      const output=args.take('--out','');
      args.end();
      const report=layerTransect(observations,profile,time,route,plan,options);
      if(output) {
        atomic(output,JSON.stringify(report)+'\n');
        return {output,kind:report.kind,length:report.length,mode:report.mode,
          activeProfile:report.activeProfile,counts:report.counts,crossings:report.boundaryCrossings.length};
      }
      return report;
    }
    case 'layers':
    case 'layer':
    case 'layer-check':
    case 'inversion': {
      const observations=inputs(args);
      const plan=readLayerPlan(json(args.take('--layers')));
      const time=instant(args.take('--time'),'time');
      const profileText=args.take('--profile','');
      if(profileText) {
        readModel(json(profileText)); // 仅校验模型口径；层证据本身只依赖同期站点
      }
      const z=args.num('--z',plan.evidence.z);
      const output=args.take('--out','');
      args.end();
      const report=analyzeLayers(observations,plan,time,z);
      if(output) {
        atomic(output,JSON.stringify(report)+'\n');
        return {output,plan:report.planId,time:report.time,mode:report.mode,
          reliable:report.reliableIds,counts:report.counts};
      }
      return report;
    }
    case 'surveillance': {
      const observations=inputs(args);
      const profile=model(args);
      const stations=args.take('--stations').split(',').map(item=>identifier(item,'station'));
      const options={maxGapHours:args.num('--gap',12),signal:args.num('--signal',2.5),minimum:args.whole('--minimum',2)};
      args.end();
      return surveillance(observations,profile,stations,options);
    }
    case 'sensitivity': {
      const {observations,profile,time}=single(args);
      const position=target(args);
      const tolerance=args.num('--threshold',1);
      args.end();
      return sensitivity(observations,profile,time,position,tolerance);
    }
    case 'altitude': {
      const {observations,profile,time}=single(args);
      const position=target(args);
      const minLapse=args.num('--low');
      const maxLapse=args.num('--high');
      const offsets=args.take('--offsets').split(',').map(text=>{
        requireThat(/^-?\d+(?:\.\d+)?$/.test(text),'offsets','请输入高度差');
        return Number(text);
      });
      args.end();
      return altitudeRange(observations,profile,time,position,{minLapse,maxLapse,offsets});
    }
    case 'compare-surfaces': {
      const {observations,profile,time}=single(args);
      const candidate=readModel(json(args.take('--candidate')));
      const threshold=args.num('--threshold',1);
      args.end();
      return compareSurfaces(surface(observations,profile,time),surface(observations,candidate,time),threshold);
    }
    case 'coverage': {
      const {observations,profile,time}=single(args);
      const maxArc=args.num('--arc',190);
      args.end();
      return coverage(observations,profile,time,{maxArc});
    }
    case 'calibrate': {
      const observations=inputs(args);
      const profile=model(args);
      const training=args.take('--training').split(',').map(value=>instant(value,'time'));
      const verification=args.take('--verification').split(',').map(value=>instant(value,'time'));
      const selected=mode(args);
      const coverage=args.num('--coverage',.9);
      const minimum=args.whole('--minimum',4);
      const minScale=args.num('--minscale',.5);
      const maxScale=args.num('--maxscale',8);
      args.end();
      return calibrate(observations,profile,{training,verification,mode:selected,coverage,minimum,minScale,maxScale});
    }
    case 'inventory': {
      const observations=inputs(args);
      const from=args.take('--from',observations.times[0]);
      const until=args.take('--until',observations.times.at(-1)!);
      const limit=args.whole('--limit',50);
      args.end();
      return inventory(observations,{from,until,limit});
    }
    case 'subset': {
      const observations=inputs(args);
      const selection=object(json(args.take('--selection')),'selection');
      const destination=args.take('--out');
      args.end();
      const projected=subset(observations,{name:identifier(selection.name,'name'),
        zones:selection.zones,times:selection.times});
      atomic(destination,JSON.stringify(projected.dataset)+'\n');
      return {destination,data:projected.signature,summary:inventory(projected)};
    }
    case 'save': {
      const {observations,profile,time}=single(args);
      const storage=archive(args);
      const id=args.take('--id');
      args.end();
      return storage.save(id,surface(observations,profile,time));
    }
    case 'show':
    case 'stats':
    case 'contributors':
    case 'crop': {
      const storage=archive(args);
      const id=args.take('--id');
      const window=args.command==='crop'?{x:args.whole('--x'),y:args.whole('--y'),
        columns:args.whole('--columns'),rows:args.whole('--rows')}:null;
      args.end();
      const report=storage.get(id);
      if(window) {
        return extract(report,window);
      }
      if(args.command==='contributors') {
        return contributors(report);
      }
      return args.command==='show'?report:statistics(report);
    }
    case 'list':
    case 'audit':
    case 'recover': {
      const storage=archive(args);
      args.end();
      if(args.command==='list') {
        return storage.list();
      }
      return args.command==='recover'?{recovered:storage.recover()}:storage.audit();
    }
    default:
      requireThat(false,'command','未知操作 '+args.command);
  }
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) {
  try {
    console.log(JSON.stringify(run(process.argv.slice(2)),null,2));
  } catch(error) {
    console.error(error instanceof Error?error.message:String(error));
    process.exitCode=2;
  }
}
