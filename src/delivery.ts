import { basename,dirname,join } from "node:path";
import { randomUUID,createHash } from "node:crypto";
import { link,open,unlink } from "node:fs/promises";
import { demand } from "./line.js";
import { quality } from "./quality.js";
import { type Schedule } from "./schedule.js";
import type { Registry } from "./registry.js";
import type { Track } from "./assets.js";
import { clock } from "./vtt.js";

function sha(value:Uint8Array|string) {
  return createHash("sha256").update(value).digest("hex");
}

function text(value:string) {
  return value.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;")
    .replaceAll("\u00a0","&nbsp;").replaceAll("\u200e","&lrm;").replaceAll("\u200f","&rlm;");
}

export function delivery(registry:Registry,track:Track,plan:Schedule) {
  demand(track.completed,"incomplete",0,0,"材料未读完整，不能出具放映包");
  const review=quality(plan);
  demand(review.ready,"quality",0,0,"该场次仍有字幕待复核");
  const chosen=[];
  const blocks=["WEBVTT",""];
  for(const [index,row] of plan.active.entries()){
    const identity="s"+String(index+1).padStart(5,"0");
    const localStart=row.start-plan.show.start;
    const localEnd=row.end-plan.show.start;
    const settings=" align:"+row.cue.align+(row.cue.line!==null?" line:"+row.cue.line:"");
    blocks.push(identity,clock(localStart)+" --> "+clock(localEnd)+settings,...row.cue.rows.map(r=>text(r.text)),"");
    chosen.push({id:identity,from:localStart,to:localEnd,cue:row.id,source:row.cue.original,status:row.status});
  }
  const output=blocks.join("\n")+"\n";
  const proof={schema:1,show:plan.show.id,film:track.film,language:track.language,version:track.version,
    assets:track.digest,registry:registry.digest,content:sha(output),count:chosen.length,chosen};
  return {output,proof:{...proof,seal:sha(JSON.stringify(proof))}};
}

export function verifyDeliverable(draft:ReturnType<typeof delivery>,content:string,proof:unknown) {
  demand(content===draft.output,"delivery_content",0,0,"上传的放映材料与复算不符");
  demand(JSON.stringify(proof)===JSON.stringify(draft.proof),"delivery_proof",0,0,"放映回执与原登记不符");
  return {verified:true,show:draft.proof.show,seal:draft.proof.seal,count:draft.proof.count};
}

export async function writeResult(path:string,content:string):Promise<void> {
  const parent=dirname(path);
  const target=join(parent,"."+basename(path)+"-"+randomUUID()+".tmp");
  const file=await open(target,"wx",0o600);
  try {
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await link(target,path);
    } catch(error) {
      demand((error as NodeJS.ErrnoException).code!=="EEXIST","output_exists",0,0,"请使用未存在的输出路径");
      throw error;
    }
    const folder=await open(parent,"r");
    try {await folder.sync();} finally {await folder.close();}
  } finally {
    await unlink(target);
  }
}
