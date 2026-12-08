import { quality } from "./quality.js";
import type { Schedule,ScreenCue } from "./schedule.js";
import { demand } from "./line.js";

interface Bucket {
  start:number;
  end:number;
  shown:number;
  muted:number;
  cues:string[];
  categories:Record<string,number>;
}

function intersectMs(left:{start:number;end:number},right:{start:number;end:number}) {
  return Math.max(0,Math.min(left.end,right.end)-Math.max(left.start,right.start));
}

function allocate(at:number,bounds:{start:number;end:number},width:number){
  return Math.max(0,Math.trunc((at-bounds.start)/width));
}

function buffer(bounds:{start:number;end:number},width:number){
  const count=Math.ceil((bounds.end-bounds.start)/width);
  demand(count>0&&count<=5000,"bucket_limit",0,0,"统计窗口太多，请选择更宽的间隔或更短的范围");
  return Array.from({length:count},(_,index):Bucket=>{
    const start=bounds.start+index*width;
    return {start,end:Math.min(bounds.end,start+width),shown:0,muted:0,cues:[],categories:Object.create(null)};
  });
}

function update(all:Bucket[],row:ScreenCue,bounds:{start:number;end:number},width:number,key:"shown"|"muted"){
  const end=Math.min(bounds.end,row.end);
  if(end<=bounds.start || row.start>=bounds.end) return;
  let i=allocate(row.start,bounds,width);
  for(;i<all.length&&all[i].start<end;i++){
    const current=all[i];
    const amount=intersectMs(row,current);
    if(amount){
      current[key]+=amount;
      if(!current.cues.includes(row.id)) current.cues.push(row.id);
    }
  }
}

export function density(plan:Schedule,bounds:{start:number;end:number},width:number){
  demand(Number.isInteger(bounds.start)&&Number.isInteger(bounds.end)&&Number.isInteger(width)&&bounds.start>=0&&width>0,
    "bucket",0,0,"统计时段和间隔需要正整数");
  const all=buffer(bounds,width);
  const portions=[...plan.active,...plan.inactive.filter(row=>row.status==="muted")].reduce((sum,row)=>{
    const finish=Math.min(bounds.end,row.end);
    if(row.start>=bounds.end||finish<=bounds.start) return sum;
    return sum+allocate(finish-1,bounds,width)-allocate(row.start,bounds,width)+1;
  },0);
  demand(portions<=300000,"bucket_work",0,0,"统计与字幕片段交叉过多，请缩小查询范围");
  for(const row of plan.active) update(all,row,bounds,width,"shown");
  for(const row of plan.inactive) if(row.status==="muted") update(all,row,bounds,width,"muted");
  for(const flag of quality(plan).violations){
    if(flag.start>=bounds.end || flag.end<=bounds.start) continue;
    const bucket=all[allocate(flag.start,bounds,width)];
    bucket.categories[flag.code]=(bucket.categories[flag.code]??0)+1;
  }
  return {show:plan.show.id,bounds,width,buckets:all};
}

interface Pair {
  id: string;
  clipStart: number;
  clipEnd: number;
  sourceStart: number;
  sourceEnd: number;
}

function ties(pieces:ScreenCue[]){
  const overlap:Pair[]=[];
  for(const row of pieces){
    if(row.status==="regular") continue;
    overlap.push({id:row.id,clipStart:row.start,clipEnd:row.end,sourceStart:row.filmStart,sourceEnd:row.filmEnd});
  }
  return overlap;
}

export function blackoutAudit(plan:Schedule){
  const showStart=plan.show.start;
  return {
    show:plan.show.id,
    blackout:plan.show.skip.map(item=>{
      const span={start:item.start+showStart,end:item.end+showStart};
      const rows=plan.inactive.filter(row=>row.status==="muted"&&intersectMs(row,span)>0);
      const ids=[...new Set(rows.map(row=>row.id))];
      return {...span,reason:item.reason,touched:ids,mutedUse:rows.reduce((total,row)=>total+intersectMs(row,span),0)};
    }),
    clipped:ties(plan.active),
  };
}
