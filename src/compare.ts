import type { Track } from "./assets.js";
import { demand, type Span } from "./line.js";
import type { Cue } from "./vtt.js";

type Difference = "added" | "removed" | "timing" | "words" | "position" | "equal";

function kinds(left:Cue|undefined,right:Cue|undefined):Difference[] {
  if(!left) return ["added"];
  if(!right) return ["removed"];
  const label:Difference[]=[];
  if(left.start!==right.start||left.end!==right.end) label.push("timing");
  if(left.align!==right.align||left.line!==right.line) label.push("position");
  if(left.rows.length!==right.rows.length||left.rows.some((row,i)=>row.text!==right.rows[i].text)) label.push("words");
  return label.length?label:["equal"];
}

function brief(cue:Cue|undefined){
  return cue?{start:cue.start,end:cue.end,original:cue.original,timing:cue.timing,rows:cue.rows}:null;
}

export function compareVersions(left:Track,right:Track,includeUnchanged:boolean){
  demand(left.completed&&right.completed,"compare",0,0,"只能对照两份完整材料");
  demand(left.film===right.film && left.language===right.language && left.version!==right.version,
    "compare",0,0,"请选择同一影片和语言的不同版本");
  const prior=new Map(left.cues.map(row=>[row.id,row]));
  const later=new Map(right.cues.map(row=>[row.id,row]));
  const all=new Set([...prior.keys(),...later.keys()]);
  const result=[];
  const counts:Record<Difference,number>={added:0,removed:0,timing:0,words:0,position:0,equal:0};
  for(const id of all){
    const before=prior.get(id);
    const after=later.get(id);
    const labels=kinds(before,after);
    for(const label of labels) counts[label]++;
    if(labels[0]!=="equal"||includeUnchanged) result.push({id,labels,before:brief(before),after:brief(after)});
  }
  return {film:left.film,language:left.language,base:left.version,candidate:right.version,counts,result};
}

export function ranges(track:Track,from:number,to:number){
  demand(Number.isSafeInteger(from)&&Number.isSafeInteger(to)&&from>=0&&from<to,"time_window",0,0,"字幕时间范围无效");
  const rows=track.cues.filter(row=>row.start<to&&from<row.end);
  const coverage:{start:number;end:number;proof:Span[]}[]=[];
  for(const row of rows){
    const start=Math.max(from,row.start);
    const end=Math.min(to,row.end);
    const current=coverage.at(-1);
    if(current&&current.end>=start) {
      current.end=Math.max(current.end,end);
      current.proof.push(row.original);
    }else{
      coverage.push({start,end,proof:[row.original]});
    }
  }
  const holes=[];
  let at=from;
  for(const row of coverage){
    if(at<row.start) holes.push({start:at,end:row.start});
    at=row.end;
  }
  if(at<to) holes.push({start:at,end:to});
  return {version:track.version,from,to,coverage,holes,total:coverage.reduce((n,row)=>n+row.end-row.start,0)};
}
