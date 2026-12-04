
import { createHash,randomUUID } from 'node:crypto';
import { closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,renameSync,statSync,unlinkSync,writeFileSync } from 'node:fs';
import { dirname,join,resolve } from 'node:path';
import { identifier,integer,instant,number,object,records,requireThat,type Grid } from '../data/contract.js';
import { stable } from '../data/samples.js';
import { type Surface,reportHash } from '../operator/surface.js';

const MAX_FILE=48*1024*1024;
const states=['outside','unsupported','unstable','estimated','uncertain'];
const keyPattern=/^[a-f0-9]{64}$/;

function sha(content:string):string {
  return createHash('sha256').update(content).digest('hex');
}

function key(value:unknown,field:string):string {
  requireThat(typeof value==='string' && keyPattern.test(value),field,'摘要无效');
  return value;
}

export function bounded(path:string):string {
  requireThat(statSync(path).size<=MAX_FILE,'size','文件超过本地处理上限');
  const content=readFileSync(path);
  requireThat(content.length<=MAX_FILE,'size','读取文件超过本地处理上限');
  return content.toString('utf8');
}

function loadJSON(path:string):unknown {
  try {
    return JSON.parse(bounded(path));
  } catch(error) {
    if(error instanceof SyntaxError) {
      requireThat(false,path,'JSON 无效');
    }
    throw error;
  }
}

export function atomic(path:string,value:string):void {
  const file=resolve(path);
  const temp=file+'.'+randomUUID()+'.tmp';
  const fd=openSync(temp,'wx',0o600);
  try {
    try {
      writeFileSync(fd,value);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp,file);
    const dir=openSync(dirname(file),'r');
    try {
      fsyncSync(dir);
    } finally {
      closeSync(dir);
    }
  } finally {
    if(existsSync(temp)) {
      unlinkSync(temp);
    }
  }
}

function readGrid(value:unknown):Grid {
  const raw=object(value,'grid');
  const columns=integer(raw.columns,1,256,'columns');
  const rows=integer(raw.rows,1,256,'rows');
  return {
    columns,rows,
    x:number(raw.x,-10000,10000,'x'),y:number(raw.y,-10000,10000,'y'),
    dx:number(raw.dx,.001,500,'dx'),dy:number(raw.dy,.001,500,'dy'),
    terrain:records(raw.terrain,columns*rows,columns*rows,'terrain')
      .map(v=>v===null?null:number(v,-500,9000,'elevation')),
  };
}

function verify(raw:unknown):Surface {
  const row=object(raw,'surface');
  requireThat(row.version===1,'version','报告版本无效');
  identifier(row.id,'dataset');
  identifier(row.model,'model');
  instant(row.time,'time');
  for(const field of ['resultHash','modelHash','dataHash']) {
    key(row[field],field);
  }
  const grid=readGrid(row.grid);
  const n=grid.columns*grid.rows;
  const values=records(row.values,n,n,'values');
  const positions=records(row.state,n,n,'state');
  const size:Record<string,number>=Object.fromEntries(states.map(state=>[state,0]));
  for(const [i,state] of positions.entries()) {
    requireThat(typeof state==='string' && states.includes(state),'state','无效栅格状态');
    size[state]++;
    requireThat((state==='outside')===(grid.terrain[i]===null),'terrain','栅格状态和地形不一致');
    if(state==='estimated' || state==='uncertain') {
      const value=object(values[i],'值');
      number(value.value,-1_000_000_000,1_000_000_000,'value');
      number(value.deviation,0,1e9,'deviation');
      const sites=records(value.stations,2,32,'stations');
      for(const member of sites) {
        identifier(member,'station');
      }
      requireThat(new Set(sites).size===sites.length,'stations','贡献站重复');
    } else {
      requireThat(values[i]===null,'values','未知像素不能携带预测值');
    }
  }
  requireThat(stable(size)===stable(row.counts),'counts','栅格状态数量不符');
  const report=raw as Surface;
  requireThat(reportHash(report)===report.resultHash,'resultHash','报告计算摘要不符');
  return report;
}

interface Slot {
  id:string;
  sha256:string;
  resultHash:string;
  time:string;
  model:string;
}

function readSlot(value:unknown):Slot {
  const row=object(value,'登记');
  return {id:identifier(row.id,'保存编号'),sha256:key(row.sha256,'sha256'),
    resultHash:key(row.resultHash,'resultHash'),time:instant(row.time,'time'),model:identifier(row.model,'model')};
}

function missing(err:unknown):boolean {
  return (err as NodeJS.ErrnoException).code==='ENOENT';
}

export class Reports {
  readonly root:string;
  constructor(path:string) {
    this.root=resolve(path);
  }

  private indexPath():string {
    return join(this.root,'index.json');
  }

  private payload(key:string):string {
    return join(this.root,'reports',key+'.json');
  }

  private manifest():Slot[] {
    let raw:unknown;
    try {
      raw=loadJSON(this.indexPath());
    } catch(error) {
      if(missing(error)) {
        return [];
      }
      throw error;
    }
    const list=records(raw,0,5000,'index').map(readSlot);
    requireThat(new Set(list.map(slot=>slot.id)).size===list.length,'index','保存编号重复');
    return list;
  }

  list():Slot[] {
    return this.manifest();
  }

  save(id:string,raw:Surface):Slot {
    identifier(id,'保存编号');
    const report=verify(raw);
    // Exclude incidental execution data from archive identity. The saved
    // report still contains the measurements and reproducible counts.
    const body=stable({...report,stats:{tiles:0,hits:0,misses:0,resident:0}});
    requireThat(Buffer.byteLength(body)<=MAX_FILE,'report','报告超过保存上限');
    const digest=sha(body);
    const target=this.payload(digest);
    const lock=join(this.root,'write.lock');
    mkdirSync(dirname(target),{recursive:true});
    let fd:number;
    try {
      fd=openSync(lock,'wx',0o600);
    } catch(error) {
      requireThat((error as NodeJS.ErrnoException).code!=='EEXIST','archive','正在保存或需检查写入锁');
      throw error;
    }
    try {
      writeFileSync(fd,String(process.pid)+'\n');
      const all=this.manifest();
      const prior=all.find(slot=>slot.id===id);
      if(prior) {
        requireThat(prior.sha256===digest,'id','该编号已引用其他报告');
        this.read(prior);
        return prior;
      }
      requireThat(all.length<5000,'archive','报告目录已满');
      if(existsSync(target)) {
        requireThat(sha(bounded(target))===digest,'archive','存档中已有损坏的报告');
      } else {
        atomic(target,body);
      }
      const item={id,sha256:digest,resultHash:report.resultHash,time:report.time,model:report.model};
      atomic(this.indexPath(),stable([...all,item])+'\n');
      return item;
    } finally {
      closeSync(fd);
      unlinkSync(lock);
    }
  }

  private read(slot:Slot):Surface {
    const content=bounded(this.payload(slot.sha256));
    requireThat(sha(content)===slot.sha256,'archive','报告摘要不符');
    const result=verify(JSON.parse(content));
    requireThat(result.resultHash===slot.resultHash && result.time===slot.time
      && result.model===slot.model,'index','索引与报告不一致');
    return result;
  }

  get(id:string):Surface {
    const found=this.manifest().find(slot=>slot.id===identifier(id,'保存编号'));
    requireThat(found,'id','没有该编号的报告');
    return this.read(found);
  }

  audit() {
    const slots=this.manifest();
    const hashes=new Set<string>();
    for(const slot of slots) {
      this.read(slot);
      hashes.add(slot.sha256);
    }
    return {entries:slots.length,objects:hashes.size};
  }

  recover():boolean {
    const lock=join(this.root,'write.lock');
    let pid:number;
    let old:ReturnType<typeof statSync>;
    try {
      old=statSync(lock);
      pid=Number(bounded(lock).trim());
    } catch(error) {
      if(missing(error)) {
        return false;
      }
      throw error;
    }
    requireThat(Number.isSafeInteger(pid) && pid>0,'lock','无可核验的持有者');
    try {
      process.kill(pid,0);
      requireThat(false,'lock','持有进程仍在运行');
    } catch(error) {
      if((error as NodeJS.ErrnoException).code!=='ESRCH') {
        throw error;
      }
    }
    this.audit();
    const current=statSync(lock);
    requireThat(old.ino===current.ino && old.dev===current.dev && old.mtimeMs===current.mtimeMs
      && pid===Number(bounded(lock).trim()),'lock','锁已变化，请重查');
    unlinkSync(lock);
    return true;
  }
}
