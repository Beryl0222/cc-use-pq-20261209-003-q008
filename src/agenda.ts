import { id,integer,object,type Registry } from "./registry.js";
import { demand } from "./line.js";

interface Marker {
  id:string;
  show:string;
  start:number;
  length:number;
  purpose:string;
}

function marker(input:unknown,index:number):Marker{
  const row=object(input,["id","show","start","length","purpose"],"marker",index);
  const purpose=row.purpose;
  demand(typeof purpose==="string"&&purpose.trim()&&purpose.length<=180,"marker",index,0,"岗位备注必须是有限长度的文本");
  return {id:id(row.id,"marker"),show:id(row.show,"show"),start:integer(row.start,0,36_000_000,"start"),
    length:integer(row.length,1,600_000,"length"),purpose};
}

export function readAgenda(input:unknown){
  const row=object(input,["name","marks"],"agenda");
  demand(Array.isArray(row.marks)&&row.marks.length>=1&&row.marks.length<=512,"agenda",0,0,"请登记一到五百一十二条现场复查记录");
  const marks=row.marks.map(marker);
  demand(new Set(marks.map(row=>row.id)).size===marks.length,"agenda",0,0,"同一现场记录编号重复");
  return {name:id(row.name,"agenda"),marks};
}

export function agenda(registry:Registry,plan:ReturnType<typeof readAgenda>){
  const result=plan.marks.map(row=>{
    const {show,film,venue}=registry.forShow(row.show);
    const finish=row.start+row.length;
    const within=finish<=film.duration;
    const collisions=show.skip.filter(skip=>skip.start<finish&&row.start<skip.end);
    return {...row,venue:venue.id,begin:show.start+row.start,end:show.start+finish,
      stage:!within?"outside":collisions.length?"muted":"visible",
      overlaps:collisions.map(skip=>({
        from:show.start+Math.max(row.start,skip.start),to:show.start+Math.min(finish,skip.end),reason:skip.reason,
      }))};
  });
  result.sort((a,b)=>a.begin-b.begin || (a.id<b.id?-1:Number(a.id>b.id)));
  const frozen={outside:0,muted:0,visible:0};
  for(const row of result){
    if(row.stage==="outside") frozen.outside++;
    else if(row.stage==="muted") frozen.muted++;
    else frozen.visible++;
  }
  return {agenda:plan.name,registry:registry.digest,counts:frozen,marks:result};
}
