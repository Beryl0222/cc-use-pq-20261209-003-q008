import { constants } from "node:fs";
import { open,type FileHandle } from "node:fs/promises";
import { createHash } from "node:crypto";
import type { Track } from "./assets.js";
import { demand,spanOverlap,type Span } from "./line.js";

export async function readRange(source:FileHandle,range:Span){
  demand(Number.isSafeInteger(range.from)&&Number.isSafeInteger(range.to)&&range.from>=0&&range.to>range.from
    && range.to-range.from<=225*1024,"evidence_span",range.from,0,"原文范围超出允许容量");
  const bytes=Buffer.alloc(range.to-range.from);
  let at=0;
  while(at<bytes.length){
    const {bytesRead}=await source.read(bytes,at,bytes.length-at,range.from+at);
    demand(bytesRead,"evidence_short",range.from+at,0,"字幕原件已经截短");
    at+=bytesRead;
  }
  return bytes;
}

async function bind(source:FileHandle,length:number){
  const hash=createHash("sha256");
  const bytes=Buffer.alloc(65536);
  let offset=0;
  for(;;){
    const {bytesRead}=await source.read(bytes,0,bytes.length,offset);
    if(!bytesRead) break;
    offset+=bytesRead;
    demand(offset<=length,"evidence_size",offset,0,"字节回查时发现原始文件已增长");
    hash.update(bytes.subarray(0,bytesRead));
  }
  demand(offset===length,"evidence_size",offset,0,"字节回查时发现原始文件已截短");
  return hash.digest("hex");
}

export async function showEvidence(path:string,track:Track,cue:string){
  const row=track.cues.find(item=>item.id===cue);
  demand(row,"cue_missing",0,0,"字幕编号不在已读记录内");
  const fd=await open(path,constants.O_RDONLY|constants.O_NONBLOCK);
  try{
    const previous=await fd.stat();
    demand(previous.isFile()&&previous.size===track.size,"evidence_size",0,0,"字幕原件与已读文件不匹配");
    const fingerprint=await bind(fd,track.size);
    demand(fingerprint===track.digest,"evidence_digest",0,0,"字幕原件摘要已变化");
    const raw=await readRange(fd,row.original);
    const after=await fd.stat();
    demand(after.mtimeMs===previous.mtimeMs&&after.size===previous.size,"evidence_changed",0,0,"字幕原件在读取过程中被更改");
    const text=new TextDecoder("utf-8",{fatal:true,ignoreBOM:true}).decode(raw);
    return {cue:row,fileVersion:track.version,digest:fingerprint,text};
  }finally{
    await fd.close();
  }
}

export function locate(track:Track,range:Span){
  demand(range.from>=0&&range.to<=track.size&&range.to>range.from,"range",range.from,0,"字幕原文范围无效");
  return {range,notes:track.notes.filter(row=>spanOverlap(row,range)),
    cues:track.cues.filter(row=>spanOverlap(row.original,range)).map(row=>({
      cue:row.id,overlaps:{from:Math.max(range.from,row.original.from),to:Math.min(range.to,row.original.to)},
      original:row.original,rows:row.rows.filter(line=>spanOverlap(line.bytes,range)),
    }))};
}
