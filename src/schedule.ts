import type { Film, Registry, Show } from "./registry.js";
import type { Cue } from "./vtt.js";
import { demand } from "./line.js";

interface Interval {
  start:number;
  end:number;
}

export interface ScreenCue {
  id:string;
  start:number;
  end:number;
  filmStart:number;
  filmEnd:number;
  cue:Cue;
  status:"regular" | "clipped" | "muted" | "outside";
  reasons:string[];
}

function intersects(left:Interval,right:Interval) {
  return left.start<right.end && left.end>right.start;
}

function clip(cue:Cue,show:Show,film:Film):ScreenCue[] {
  const base={cue,id:cue.id,filmStart:cue.start,filmEnd:cue.end};
  if(cue.start>=film.duration || cue.end>film.duration) return [{
    ...base,start:cue.start+show.start,end:cue.end+show.start,status:"outside",reasons:["out_of_film"],
  }];
  const overlapping=show.skip.filter(skip=>intersects(skip,cue));
  const visible=[];
  const hidden:ScreenCue[]=[];
  let position=cue.start;
  for(const item of overlapping){
    const start=Math.max(item.start,cue.start);
    const end=Math.min(item.end,cue.end);
    if(position<start) visible.push({start:position,end:start});
    hidden.push({...base,start:start+show.start,end:end+show.start,status:"muted",reasons:[item.reason]});
    position=end;
  }
  if(position<cue.end) visible.push({start:position,end:cue.end});
  return [...visible.map(({start,end}):ScreenCue=>({
    ...base,start:start+show.start,end:end+show.start,status:overlapping.length?"clipped":"regular",
    reasons:overlapping.map(item=>item.reason),
  })),...hidden];
}

export function orderCue(a:ScreenCue,b:ScreenCue) {
  const order=a.id<b.id?-1:Number(a.id>b.id);
  return a.start-b.start || a.end-b.end || order;
}

export function schedule(registry: Registry,showId:string,track:{film:string;language:string;cues:Cue[]}) {
  const {show,film,venue}=registry.forShow(showId);
  demand(show.film===track.film,"track_film",0,0,"轨道不属于本场影片");
  demand(show.language===track.language,"track_language",0,0,"轨道语种与本场不符");
  const pieces:ScreenCue[]=[];
  for(const cue of track.cues) {
    const parts=clip(cue,show,film);
    demand(pieces.length+parts.length<=75000,"schedule_limit",cue.original.from,cue.lineNumber,"放映区间清单过大");
    pieces.push(...parts);
  }
  pieces.sort(orderCue);
  const active=pieces.filter(row=>row.status==="regular"||row.status==="clipped");
  const inactive=pieces.filter(row=>row.status==="muted"||row.status==="outside");
  return {show,film,venue,active,inactive};
}

export type Schedule=ReturnType<typeof schedule>;

export function preview(plan:Schedule,window:Interval) {
  demand(window.end>window.start && Number.isSafeInteger(window.start) && Number.isSafeInteger(window.end),
    "preview",0,0,"预览窗口的时间范围不合法");
  const compile=(pieces:ScreenCue[])=>pieces.filter(row=>intersects(window,row)).map(row=>({
    id:row.id,start:Math.max(row.start,window.start),end:Math.min(row.end,window.end),
    original:row.cue.original,status:row.status,text:row.cue.rows.map(line=>line.text),reasons:row.reasons,
  }));
  return {show:plan.show.id,window,display:compile(plan.active),unshown:compile(plan.inactive)};
}

export function venuesForFilm(registry:Registry,film:string,locale?:string) {
  const rows=registry.entries().filter(item=>item.film===film && (!locale||item.language===locale));
  return rows.map(item=>{
    const {venue,film}=registry.forShow(item.id);
    return {show:item.id,film:film.id,venue:venue.id,start:item.start,end:item.start+film.duration,
      language:item.language,blackouts:item.skip.length};
  });
}
