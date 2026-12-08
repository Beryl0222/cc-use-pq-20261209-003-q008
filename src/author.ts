import { createHash } from "node:crypto";
import { createVtt,clock,type Cue } from "./vtt.js";
import { demand } from "./line.js";
import { id,integer,language,object } from "./registry.js";
import type { Track } from "./assets.js";

function readRows(value:unknown,index:number){
  demand(Array.isArray(value)&&value.length>0&&value.length<=12,"rows",index,0,"每条最多可登记十二行字幕");
  let visible=false;
  const result=value.map((text,line)=>{
    demand(typeof text==="string" && !/[\u0000-\u001f\uD800-\uDFFF]/u.test(text),
      "cue_text",index,line,"字幕正文含非法字符");
    const normal=text.normalize("NFC");
    demand(Buffer.byteLength(normal)<=14000&&normal.trim().length>0,
      "cue_text",index,line,"字幕正文是空行或超出容量");
    visible ||= Boolean(normal.replace(/[\s\u200e\u200f]/g,""));
    return normal;
  });
  demand(visible,"cue_text",index,0,"必须有可显示的文字");
  return result;
}

interface Seed {
  id:string;
  start:number;
  end:number;
  line:number|null;
  align:Cue["align"];
  rows:string[];
}

function seed(value:unknown,index:number):Seed{
  const row=object(value,["id","start","end","line","align","rows"],"cue",index);
  const start=integer(row.start,0,35_999_998,"start");
  const align=row.align;
  demand(align==="start"||align==="center"||align==="end","align",index,0,"字幕对齐位置未知");
  return {id:id(row.id,"cue"),start,end:integer(row.end,start+1,35_999_999,"end"),
    line:row.line===null?null:integer(row.line,1,12,"line"),align,rows:readRows(row.rows,index)};
}

function escape(value:string){
  return value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replaceAll("\u00a0","&nbsp;").replaceAll("\u200e","&lrm;").replaceAll("\u200f","&rlm;");
}

function encoded(row:Seed){
  const style=" align:"+row.align+(row.line===null?"":" line:"+row.line);
  return [row.id,clock(row.start)+" --> "+clock(row.end)+style,...row.rows.map(escape),""].join("\n")+"\n";
}

export function manufacture(input:unknown) {
  const row=object(input,["film","language","version","cues"],"script");
  demand(Array.isArray(row.cues)&&row.cues.length>0&&row.cues.length<=25000,"script",0,0,"脚本需要一到两万五千条字幕");
  const info={film:id(row.film,"film"),language:language(row.language),version:id(row.version,"version")};
  const chunks=["WEBVTT\n\n"];
  let bytes=Buffer.byteLength(chunks[0]);
  for(const [index,raw] of row.cues.entries()){
    const block=encoded(seed(raw,index));
    bytes+=Buffer.byteLength(block);
    demand(bytes<=32*1024*1024,"script",index,0,"生成文件超过材料容量");
    chunks.push(block);
  }
  const vtt=chunks.join("");
  const material=Buffer.from(vtt);
  const parser=createVtt();
  parser.push(material);
  const captions=parser.finish();
  const asset={...info,size:material.length,digest:createHash("sha256").update(material).digest("hex")};
  return {asset,vtt,count:captions.cues.length};
}

export function scriptFrom(track:Track){
  demand(track.completed,"script",0,0,"材料不完整，不能作为编辑底稿");
  return {film:track.film,language:track.language,version:track.version,cues:track.cues.map(row=>({
    id:row.id,start:row.start,end:row.end,line:row.line,align:row.align,rows:row.rows.map(line=>line.text),
  }))};
}
