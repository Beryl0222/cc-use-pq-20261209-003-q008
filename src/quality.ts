import type { Schedule, ScreenCue } from "./schedule.js";
import type { Venue } from "./registry.js";

type Reason="outside"|"lines"|"width"|"rate"|"line_number"|"overlap"|"gap"|"empty";
export interface Finding {
  id:string;
  code:Reason;
  start:number;
  end:number;
  values:{actual:number;limit:number};
  peers:string[];
}

const graphemes=new Intl.Segmenter("und",{granularity:"grapheme"});

function measured(line:string):number {
  let width=0;
  for(const {segment} of graphemes.segment(line)){
    if(!/^[\u200e\u200f]*$/.test(segment)) width++;
  }
  return width;
}

function finding(row:ScreenCue,code:Reason,actual:number,limit:number,peers:string[]=[]):Finding{
  return {id:row.id,code,start:row.start,end:row.end,values:{actual,limit},peers};
}

function lineFindings(row:ScreenCue,venue:Venue){
  const findings:Finding[]=[];
  const widths=row.cue.rows.map(line=>measured(line.text));
  const total=widths.reduce((a,b)=>a+b,0);
  const maxWidth=Math.max(...widths);
  if(widths.length>venue.lines) findings.push(finding(row,"lines",widths.length,venue.lines));
  if(maxWidth>venue.width) findings.push(finding(row,"width",maxWidth,venue.width));
  if(row.cue.line!==null && row.cue.line+widths.length-1>venue.lines){
    findings.push(finding(row,"line_number",row.cue.line+widths.length-1,venue.lines));
  }
  const elapsed=row.end-row.start;
  const speed=total*1000/elapsed;
  if(total*1000>venue.speed*elapsed) findings.push(finding(row,"rate",Math.ceil(speed),venue.speed));
  return findings;
}

function consecutive(rows:ScreenCue[],venue:Venue){
  const results:Finding[]=[];
  let span:ScreenCue|undefined;
  for(const row of rows){
    if(span && span.id!==row.id){
      const gap=row.start-span.end;
      if(gap<0) results.push(finding(row,"overlap",-gap,0,[span.id]));
      else if(gap<venue.gap) results.push(finding(row,"gap",gap,venue.gap,[span.id]));
    }
    if(!span || row.end>span.end) span=row;
  }
  return results;
}

export function quality(plan:Schedule) {
  const violations=plan.active.flatMap(row=>lineFindings(row,plan.venue));
  for(const row of plan.inactive){
    if(row.status==="outside") violations.push(finding(row,"outside",row.filmEnd,plan.film.duration));
  }
  violations.push(...consecutive(plan.active,plan.venue));
  if(plan.active.length===0) violations.push({
    id:"",code:"empty",start:plan.show.start,end:plan.show.start+plan.film.duration,values:{actual:0,limit:1},peers:[],
  });
  violations.sort((a,b)=>a.start-b.start || (a.id<b.id?-1:Number(a.id>b.id)) || (a.code<b.code?-1:Number(a.code>b.code)));
  const totals:Partial<{[key in Reason]:number}>={};
  for(const issue of violations) totals[issue.code]=(totals[issue.code]??0)+1;
  return {show:plan.show.id,ready:violations.length===0,violations,codes:totals,
    visible:plan.active.length,muted:plan.inactive.filter(row=>row.status==="muted").length};
}
