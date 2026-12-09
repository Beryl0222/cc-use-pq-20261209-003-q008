import { manufacture,scriptFrom } from "./author.js";
import { circuit,circuitTeam } from "./circuit.js";
import { blackoutAudit,density } from "./diagnostics.js";
import { assertRelease,release,releaseRequest } from "./release.js";
import { compareTracks,loadTrack,readConfig,trackIdentity,type Track } from "./assets.js";
import { compareVersions,ranges } from "./compare.js";
import { dashboard,pageCues } from "./desk.js";
import { delivery,verifyDeliverable,writeResult } from "./delivery.js";
import { locate,showEvidence } from "./evidence.js";
import { demand,MaterialError } from "./line.js";
import { quality } from "./quality.js";
import { id,integer,language,Registry } from "./registry.js";
import { preview,schedule,venuesForFilm } from "./schedule.js";

import { libraryReview,readLibrary } from "./library.js";
import { compareShows } from "./compare-show.js";

import { agenda,readAgenda } from "./agenda.js";
import {
  paginate,paginateWindows,replayReport,writePageBundle,PAGE_SCHEMA,
  type PagePackage,type PageWindowReport,type TimeWindow,
} from "./paging.js";

const pageOptions=["limit","page-bytes","page-limit","max-bytes","max-page-bytes","max-page-size",
  "page-size","cap","from","to","ranges","output","dir","partial","strict","registry","show"] as const;
const replayOptions=["package"] as const;

const commands={
  agenda:["agenda"],
  library:["catalog"],
  "show-diff":["show","other-show"],
  author:["script","output"],
  script:[],
  circuit:["team"],
  density:["show","from","to","width"],
  blackout:["show"],
  release:["request","output"],
  "release-check":["request","receipt"],
  inspect:["partial","after","limit","from","to"],
  compare:["widths"],
  variants:["other-file","other-track","unchanged"],
  venues:["film","language"],
  dashboard:[],
  schedule:["show"],
  preview:["show","from","to"],
  quality:["show"],
  evidence:["cue"],
  locate:["from","to"],
  coverage:["from","to"],
  deliver:["show","output"],
  verify:["show","delivery"],
  pages:pageOptions,
  page:pageOptions,
  paging:pageOptions,
  paginate:pageOptions,
  packet:pageOptions,
  bundle:pageOptions,
  "page-replay":replayOptions,
  "page-verify":replayOptions,
  "replay-pages":replayOptions,
  replay:replayOptions,
} as const;

type Command=keyof typeof commands;

class Options{
  private readonly values=new Map<string,string>();
  constructor(args:string[],allowed:readonly string[]){
    demand(args.length%2===0,"option",0,0,"每项选项都要指定一个值");
    for(let i=0;i<args.length;i+=2){
      const name=args[i].slice(2);
      const value=args[i+1];
      demand(args[i].startsWith("--")&&allowed.includes(name)&&!this.values.has(name)&&value&&!value.startsWith("--"),
        "option",0,0,"出现未知参数、重复参数或缺少数值");
      this.values.set(name,value);
    }
  }

  optional(name:string){
    return this.values.get(name);
  }

  value(name:string,fallback?:string){
    const value=this.values.get(name)??fallback;
    demand(value!==undefined,"option",0,0,"缺少 --"+name);
    return value;
  }

  yes(name:string){
    const value=this.value(name,"no");
    demand(value==="yes"||value==="no","option",0,0,"请输入 yes 或 no");
    return value==="yes";
  }

  number(name:string,high:number,fallback?:number){
    const value=this.value(name,fallback?.toString());
    demand(/^(0|[1-9][0-9]{0,14})$/.test(value),"option",0,0,"需要无前导零的非负整数");
    return integer(Number(value),0,high,name);
  }
}

const PAGE_COMMANDS=new Set<string>(["pages","page","paging","paginate","packet","bundle"]);
const REPLAY_COMMANDS=new Set<string>(["page-replay","page-verify","replay-pages","replay"]);

function resolvePageLimit(options:Options):number|undefined{
  const raw=["limit","page-bytes","page-limit","max-bytes","max-page-bytes","max-page-size","page-size","cap"]
    .map(name=>options.optional(name)).find(value=>value!==undefined);
  if(raw===undefined) return undefined;
  demand(/^[1-9][0-9]{0,9}$/.test(raw),"page_limit",0,0,"每页字节上限需要正整数");
  return integer(Number(raw),1,1024*1024,"page_limit");
}

function readPageWindows(options:Options):TimeWindow[]|undefined{
  const raw=options.optional("ranges");
  if(raw===undefined) return undefined;
  const windows=raw.split(",").map((pair,index)=>{
    const match=/^(\d+)-(\d+)$/.exec(pair.trim());
    demand(match,"page_window",0,0,"固定范围需写成 起-止 毫秒，多条用逗号分隔");
    const from=Number(match[1]), to=Number(match[2]);
    demand(Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&from<to&&to<=36_000_000,
      "page_window",0,0,"固定时间范围无效");
    return {id:"range-"+String(index+1).padStart(2,"0"),from,to};
  });
  demand(windows.length>=1&&windows.length<=32,"page_window",0,0,"固定范围数量超出允许范围");
  demand(new Set(windows.map(row=>row.id)).size===windows.length,"page_window",0,0,"固定范围标识重复");
  return windows;
}

function reportHasRejections(report:PagePackage|PageWindowReport):boolean{
  return report.schema===PAGE_SCHEMA
    ? report.rejected.length>0
    : report.windows.some(row=>row.package.rejected.length>0);
}

async function run(command:Command,options:Options){
  if(command==="author"){
    const draft=manufacture(await readConfig(options.value("script"),32*1024*1024));
    if(options.optional("output")) await writeResult(options.value("output"),draft.vtt);
    return {asset:draft.asset,count:draft.count};
  }
  if(command==="agenda"){
    const registry=new Registry(await readConfig(options.value("registry")));
    return agenda(registry,readAgenda(await readConfig(options.value("agenda"))));
  }
  if(command==="circuit"){
    const registry=new Registry(await readConfig(options.value("registry")));
    return circuit(registry,circuitTeam(await readConfig(options.value("team"))));
  }
  if(command==="library"){
    const catalog=options.value("catalog");
    const library=readLibrary(await readConfig(catalog));
    const registry=new Registry(await readConfig(options.value("registry")));
    return libraryReview(catalog,library,registry,options.number("chunk",1024*1024,8192));
  }
  if(command==="venues"){
    const registry=new Registry(await readConfig(options.value("registry")));
    const locale=options.optional("language");
    return venuesForFilm(registry,id(options.value("film"),"film"),locale?language(locale):undefined);
  }
  if(PAGE_COMMANDS.has(command)){
    let limit=resolvePageLimit(options);
    if(limit===undefined){
      const registryPath=options.optional("registry");
      const showId=options.optional("show");
      demand(registryPath!==undefined&&showId!==undefined,
        "page_limit",0,0,"缺少 --limit；也可用 --registry 与 --show 读取场地登记的 pageBytes");
      const registry=new Registry(await readConfig(registryPath));
      const venue=registry.forShow(id(showId,"show")).venue;
      demand(venue.pageBytes!==undefined,"page_limit",0,0,"场地登记未提供每页字节上限 pageBytes");
      limit=venue.pageBytes;
    }
    const file=options.value("file");
    const trackId=trackIdentity(await readConfig(options.value("track"),32768));
    const chunk=options.number("chunk",1024*1024,8192);
    const partial=options.yes("partial");
    const parsed=await loadTrack(file,trackId,chunk,partial);
    const ranges=readPageWindows(options);
    let window:TimeWindow|undefined;
    const fromRaw=options.optional("from");
    const toRaw=options.optional("to");
    if(fromRaw!==undefined||toRaw!==undefined){
      const bound=2*24*3_600_000;
      const from=fromRaw!==undefined?options.number("from",bound):0;
      const to=toRaw!==undefined?options.number("to",bound):bound;
      demand(from<to,"time_window",0,0,"换页时间边界有误");
      window={from,to};
    }
    const report:PagePackage|PageWindowReport=ranges
      ? paginateWindows(parsed,limit,ranges)
      : paginate(parsed,{limit,window,partial});
    const output=options.optional("output");
    if(output!==undefined) await writeResult(output,JSON.stringify(report,null,2)+"\n");
    const dir=options.optional("dir");
    const bundle=dir!==undefined?await writePageBundle(dir,report):undefined;
    if(options.yes("strict")&&reportHasRejections(report)) process.exitCode=2;
    return bundle===undefined?report:{...report,bundle};
  }
  if(REPLAY_COMMANDS.has(command)){
    const saved=await readConfig(options.value("package"),128*1024*1024);
    let track:Track|undefined;
    if(options.optional("file")!==undefined&&options.optional("track")!==undefined){
      const trackId=trackIdentity(await readConfig(options.value("track"),32768));
      track=await loadTrack(options.value("file"),trackId,options.number("chunk",1024*1024,8192));
    }
    return replayReport(saved,track);
  }
  const path=options.value("file");
  const trackId=trackIdentity(await readConfig(options.value("track"),32768));
  if(command==="compare"){
    const widths=options.value("widths","1,129,8192").split(",").map(value=>{
      demand(/^[1-9][0-9]{0,6}$/.test(value),"widths",0,0,"分块宽度需要整数");
      return integer(Number(value),1,1024*1024,"widths");
    });
    return compareTracks(path,trackId,widths);
  }
  const chunk=options.number("chunk",1024*1024,8192);
  const parsed=await loadTrack(path,trackId,chunk,command==="inspect"&&options.yes("partial"));
  const bound=2*24*3_600_000;
  if(command==="inspect"){
    const from=options.optional("from")!==undefined?options.number("from",bound):undefined;
    const to=options.optional("to")!==undefined?options.number("to",bound):undefined;
    demand(from===undefined||to===undefined||from<to,"time_window",0,0,"预览时间边界有误");
    return {count:parsed.cues.length,notes:parsed.notes.length,completed:parsed.completed,
      fault:parsed.fault,scanned:parsed.scanned,
      ...pageCues(parsed,options.number("after",25000,0),options.number("limit",200,20),from,to)};
  }
  if(command==="variants"){
    const other=trackIdentity(await readConfig(options.value("other-track"),32768));
    return compareVersions(parsed,await loadTrack(options.value("other-file"),other,chunk),options.yes("unchanged"));
  }
  if(command==="script") return scriptFrom(parsed);
  if(command==="evidence") return showEvidence(path,parsed,id(options.value("cue"),"cue"));
  if(command==="locate") return locate(parsed,{from:options.number("from",parsed.size),to:options.number("to",parsed.size)});
  if(command==="coverage") return ranges(parsed,options.number("from",bound),options.number("to",bound));
  const registry=new Registry(await readConfig(options.value("registry")));
  if(command==="dashboard") return dashboard(registry,parsed);
  if(command==="release"||command==="release-check"){
    const request=releaseRequest(await readConfig(options.value("request")));
    if(command==="release-check") return assertRelease(registry,parsed,request,await readConfig(options.value("receipt")));
    const result=release(registry,parsed,request);
    if(options.optional("output")) await writeResult(options.value("output"),JSON.stringify(result,null,2)+"\n");
    return result;
  }
  const plan=schedule(registry,options.value("show"),parsed);
  switch(command){
    case "show-diff": return compareShows(plan,schedule(registry,options.value("other-show"),parsed));
    case "density": return density(plan,{start:options.number("from",bound),end:options.number("to",bound)},options.number("width",bound));
    case "blackout": return blackoutAudit(plan);
    case "schedule": return plan;
    case "preview": return preview(plan,{start:options.number("from",bound),end:options.number("to",bound)});
    case "quality": return quality(plan);
    case "deliver": {
      const draft=delivery(registry,parsed,plan);
      if(options.optional("output")) await writeResult(options.value("output"),JSON.stringify(draft,null,2)+"\n");
      return draft;
    }
    case "verify": {
      const saved=await readConfig(options.value("delivery"),64*1024*1024);
      demand(saved&&typeof saved==="object"&&"output" in saved&&typeof saved.output==="string"&&"proof" in saved,
        "delivery",0,0,"需要由接收工具保存的放映包");
      return verifyDeliverable(delivery(registry,parsed,plan),saved.output,saved.proof);
    }
  }
  throw new MaterialError("command",0,0,"未知操作");
}

try{
  const [first,...args]=process.argv.slice(2);
  if(first===undefined||first==="--help"&&!args.length){
    console.log(JSON.stringify({usage:"npm start -- COMMAND --track IDENTITY --file SOURCE",commands:Object.keys(commands),options:commands}));
  }else{
    demand(Object.hasOwn(commands,first),"command",0,0,"未知操作");
    const command=first as Command;
    const value=await run(command,new Options(args,["file","track","registry","chunk",...commands[command]]));
    process.stdout.write(JSON.stringify(value,null,2)+"\n");
  }
}catch(error){
  const info=error instanceof MaterialError?{code:error.code,offset:error.offset,line:error.line,message:error.message}:
    {code:"operation",message:error instanceof Error?error.message:String(error)};
  process.stderr.write(JSON.stringify(info)+"\n");
  process.exitCode=2;
}
