import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { createHash } from "node:crypto";
import { MaterialError,demand } from "./line.js";
import { id,language,integer,object } from "./registry.js";
import { createVtt,type Captions } from "./vtt.js";

function hex(value:unknown) {
  demand(typeof value==="string" && /^[a-f0-9]{64}$/.test(value),"digest",0,0,"需要小写 SHA-256");
  return value;
}

export interface Identity {
  film:string;
  language:string;
  version:string;
  digest:string;
  size:number;
}

export function trackIdentity(value:unknown):Identity {
  const row=object(value,["film","language","version","digest","size"],"track");
  return {film:id(row.film,"film"),language:language(row.language),version:id(row.version,"version"),
    digest:hex(row.digest),size:integer(row.size,1,32*1024*1024,"size")};
}

export interface Track extends Identity,Captions {
  completed:boolean;
  fault:{code:string;offset:number;line:number;message:string}|null;
  scanned:number;
}

export async function loadTrack(filePath:string,identity:Identity,chunk:number,partial=false):Promise<Track> {
  const file=await open(filePath,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
  try {
    const before=await file.stat();
    demand(before.isFile()&&before.size===identity.size,"size",0,0,"字幕文件大小与登记不符");
    const parser=createVtt();
    const block=Buffer.alloc(integer(chunk,1,1024*1024,"chunk"));
    const hash=createHash("sha256");
    let cursor=0;
    let fault:Track["fault"]=null;
    let captions:Captions|undefined;
    function save(reason:unknown){
      if(!partial||!(reason instanceof MaterialError)) throw reason;
      fault={code:reason.code,offset:reason.offset,line:reason.line,message:reason.message};
    }
    for(;;){
      const {bytesRead}=await file.read(block,0,block.length,cursor);
      if(!bytesRead) break;
      const bytes=block.subarray(0,bytesRead);
      cursor+=bytesRead;
      demand(cursor<=identity.size,"size",cursor,0,"字幕文件增长超过登记上限");
      hash.update(bytes);
      if(fault) continue;
      try {parser.push(bytes);} catch(reason){save(reason);}
    }
    const after=await file.stat();
    demand(after.size===before.size && after.mtimeMs===before.mtimeMs && cursor===identity.size,
      "file_changed",cursor,0,"字幕文件读取期间发生变化");
    demand(hash.digest("hex")===identity.digest,"digest",0,0,"字幕原件与摘要不匹配");
    if(!fault) {
      try {captions=parser.finish();} catch(reason){save(reason);}
    }
    const material=captions??parser.reader.prefix();
    return {...identity,...material,completed:!fault,fault,scanned:parser.lines.offset};
  } finally {
    await file.close();
  }
}

export async function readConfig(path:string,max=1024*1024) {
  const fd=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
  try {
    const stat=await fd.stat();
    demand(stat.isFile()&&stat.size<=max,"config",0,0,"配置文件超出容量或不是普通文件");
    const data=Buffer.alloc(max+1);
    let offset=0;
    while(offset<data.length){
      const {bytesRead}=await fd.read(data,offset,data.length-offset,offset);
      if(!bytesRead) break;
      offset+=bytesRead;
    }
    demand(offset<=max,"config",0,0,"配置文件超出容量");
    try {
      return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(data.subarray(0,offset))) as unknown;
    } catch {
      throw new MaterialError("config",0,0,"输入不是 UTF-8 JSON");
    }
  } finally {
    await fd.close();
  }
}

export async function compareTracks(path:string,identity:Identity,widths:number[]){
  demand(widths.length>=2&&widths.length<=6&&new Set(widths).size===widths.length,
    "widths",0,0,"请选择两到六种不同的读取宽度");
  const observed:{width:number;events:number;signature:string;firstError:Track["fault"] | null}[]=[];
  for(const width of widths){
    const result=await loadTrack(path,identity,width,true);
    const body={cues:result.cues,notes:result.notes,fault:result.fault,scanned:result.scanned};
    observed.push({width,events:result.cues.length,signature:createHash("sha256").update(JSON.stringify(body)).digest("hex"),
      firstError:result.fault});
  }
  return {same:observed.every(row=>row.signature===observed[0].signature),observed};
}
