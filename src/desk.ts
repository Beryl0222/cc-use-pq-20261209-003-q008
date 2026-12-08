import type { Registry } from "./registry.js";
import type { Track } from "./assets.js";
import { quality } from "./quality.js";
import { schedule } from "./schedule.js";

export function dashboard(registry:Registry,track:Track){
  const entries=[];
  let ready=0;
  let review=0;
  let mismatch=0;
  for(const show of registry.entries()){
    if(show.film!==track.film||show.language!==track.language){
      mismatch++;
      continue;
    }
    const schedulePlan=schedule(registry,show.id,track);
    const report=quality(schedulePlan);
    if(track.completed&&report.ready) ready++;
    else review++;
    const first=report.violations[0];
    entries.push({show:show.id,venue:show.venue,startingAt:show.start,
      decision:!track.completed?"incomplete":report.ready?"ready":"review",
      visible:report.visible,muted:report.muted,codes:report.codes,
      earliest:first?{id:first.id,start:first.start,code:first.code}:null});
  }
  return {version:track.version,track:track.digest,registry:registry.digest,ready,review,mismatch,entries};
}

export function pageCues(track:Track,after:number,limit:number,from?:number,to?:number){
  const rows=track.cues;
  if(after<0||after>rows.length||limit<1||limit>200) throw new RangeError("字幕分页偏移无效");
  const result=[];
  let next=after;
  while(next<rows.length&&result.length<limit){
    const row=rows[next++];
    if(from!==undefined&&row.end<=from || to!==undefined&&row.start>=to) continue;
    result.push({number:next,id:row.id,start:row.start,end:row.end,original:row.original,text:row.rows.map(row=>row.text)});
  }
  return {version:track.version,next:next<rows.length?next:null,result};
}
