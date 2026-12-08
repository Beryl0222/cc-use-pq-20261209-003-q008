import type { Schedule,ScreenCue } from "./schedule.js";
import { demand } from "./line.js";
import { quality } from "./quality.js";

function section(row:ScreenCue,offset:number){
  return {from:row.start,to:row.end,onFilm:{start:row.start-offset,end:row.end-offset},
    state:row.status,reasons:row.reasons,proof:row.cue.original};
}

function segments(plan:Schedule){
  const byCue=new Map<string,{id:string;active:ScreenCue[];inactive:ScreenCue[]}>();
  function register(row:ScreenCue,kind:"active"|"inactive"){
    const stored=byCue.get(row.id)??{id:row.id,active:[],inactive:[]};
    stored[kind].push(row);
    byCue.set(row.id,stored);
  }
  for(const row of plan.active) register(row,"active");
  for(const row of plan.inactive) register(row,"inactive");
  return byCue;
}

function snapshot(plan:Schedule){
  const clips=segments(plan);
  const flags=quality(plan).violations;
  const issues=new Map<string,string[]>();
  for(const row of flags){
    const list=issues.get(row.id)??[];
    list.push(row.code);
    issues.set(row.id,list);
  }
  return {clips,issues};
}

function examine(source:ReturnType<typeof snapshot>,offset:number,id:string){
  const rows=source.clips.get(id);
  const active=rows?.active??[];
  const inactive=rows?.inactive??[];
  const kinds=(parts:ScreenCue[])=>parts.map(row=>({
    from:row.start-offset,to:row.end-offset,status:row.status,
  }));
  const flags=source.issues.get(id)??[];
  return {absolute:{on:active.map(row=>section(row,offset)),off:inactive.map(row=>section(row,offset))},
    relative:{on:kinds(active),off:kinds(inactive),flags}};
}

export function compareShows(left:Schedule,right:Schedule){
  demand(left.film.id===right.film.id&&left.show.language===right.show.language&&left.show.id!==right.show.id,
    "show_comparison",0,0,"需要同影片和语种的两个不同场次");
  const first=snapshot(left);
  const second=snapshot(right);
  const cues=new Set([...first.clips.keys(),...second.clips.keys()]);
  const differences=[];
  const equal=[];
  for(const id of cues){
    const before=examine(first,left.show.start,id);
    const after=examine(second,right.show.start,id);
    const screens=JSON.stringify(before.relative.on)!==JSON.stringify(after.relative.on)
      || JSON.stringify(before.relative.off)!==JSON.stringify(after.relative.off);
    const rules=JSON.stringify(before.relative.flags)!==JSON.stringify(after.relative.flags);
    if(screens||rules) differences.push({id,screens,rules,before,after});
    else equal.push(id);
  }
  return {film:left.film.id,language:left.show.language,reference:left.show.id,comparison:right.show.id,
    relativeUnchanged:equal,differences};
}
