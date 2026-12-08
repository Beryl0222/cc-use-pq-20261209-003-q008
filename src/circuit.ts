import type { Registry,Show } from "./registry.js";
import { demand } from "./line.js";
import { id,integer,object } from "./registry.js";

interface Booth {
  venue:string;
  operator:string;
  margin:number;
}

interface Shift {
  id:string;
  from:number;
  to:number;
  personnel:Set<string>;
}

interface Team {
  stations:Booth[];
  hours:Shift[];
}

function registeredBooth(value:unknown,index:number):Booth {
  const row=object(value,["venue","operator","margin"],"booth",index);
  return {venue:id(row.venue,"venue"),operator:id(row.operator,"operator"),
    margin:integer(row.margin,0,2*3_600_000,"margin")};
}

function registeredShift(value:unknown,index:number):Shift {
  const row=object(value,["id","from","to","personnel"],"shift",index);
  const from=integer(row.from,0,2*24*3_600_000-1,"shift");
  demand(Array.isArray(row.personnel)&&row.personnel.length>0&&row.personnel.length<=200,
    "operator",index,0,"本班需要登记操作人员");
  const members=row.personnel.map(value=>id(value,"operator"));
  demand(new Set(members).size===members.length,"operator",index,0,"本班人员编号重复");
  return {id:id(row.id,"shift"),from,to:integer(row.to,from+1,2*24*3_600_000,"shift"),personnel:new Set(members)};
}

export function circuitTeam(value:unknown):Team {
  const row=object(value,["stations","hours"],"circuit");
  demand(Array.isArray(row.stations)&&row.stations.length<=96&&row.stations.length>0,
    "booth",0,0,"站点登记数量不符合要求");
  demand(Array.isArray(row.hours)&&row.hours.length<=256&&row.hours.length>0,"shift",0,0,"班次登记数量不符合要求");
  const stations=row.stations.map(registeredBooth);
  const hours=row.hours.map(registeredShift);
  demand(new Set(stations.map(x=>x.venue)).size===stations.length,"booth",0,0,"同一站点已有负责人");
  demand(new Set(hours.map(x=>x.id)).size===hours.length,"shift",0,0,"班次编号重复");
  return {stations,hours};
}

interface TimeSlot {
  record:Show;
  claimedStart:number;
  ending:number;
  owner:string|null;
}

interface Conflict {
  id:string;
  other:string|null;
  code:"no_booth"|"no_shift"|"venue_overlap"|"operator_overlap";
  start:number;
  end:number;
}

function collision<T extends string>(
  groups:Map<T,TimeSlot[]>,code:"venue_overlap"|"operator_overlap",
):Conflict[]{
  const report:Conflict[]=[];
  for(const stack of groups.values()){
    stack.sort((a,b)=>a.claimedStart-b.claimedStart || a.ending-b.ending);
    let previous:TimeSlot|undefined;
    for(const row of stack){
      if(previous&&previous.ending>row.claimedStart){
        report.push({id:row.record.id,other:previous.record.id,code,
          start:row.claimedStart,end:Math.min(row.ending,previous.ending)});
      }
      if(!previous||previous.ending<row.ending) previous=row;
    }
  }
  return report;
}

function enroll<T>(groups:Map<T,TimeSlot[]>,key:T,value:TimeSlot){
  const existing=groups.get(key);
  if(existing) existing.push(value);
  else groups.set(key,[value]);
}

export function circuit(registry:Registry,team:Team){
  const venues=new Map(team.stations.map(row=>[row.venue,row]));
  const locations=new Map<string,TimeSlot[]>();
  const persons=new Map<string,TimeSlot[]>();
  const reports:Conflict[]=[];
  const slots=[];
  for(const record of registry.entries()){
    const booth=venues.get(record.venue);
    const {film}=registry.forShow(record.id);
    const finish=record.start+film.duration;
    const slot={record,owner:booth?.operator??null,
      claimedStart:Math.max(0,record.start-(booth?.margin??0)),ending:finish+(booth?.margin??0)};
    const {claimedStart:start,ending:end}=slot;
    enroll(locations,record.venue,slot);
    if(!booth){
      reports.push({code:"no_booth",id:record.id,other:null,start,end});
    }else{
      enroll(persons,booth.operator,slot);
      if(!team.hours.some(shift=>shift.personnel.has(booth.operator)&&shift.from<=start&&shift.to>=end)){
        reports.push({code:"no_shift",id:record.id,other:null,start,end});
      }
    }
    slots.push({show:record.id,venue:record.venue,owner:slot.owner,start,end,filmStarts:record.start,filmEnds:finish});
  }
  reports.push(...collision(locations,"venue_overlap"),...collision(persons,"operator_overlap"));
  reports.sort((a,b)=>a.start-b.start || (a.id<b.id?-1:Number(a.id>b.id)));
  const blocked=new Set(reports.flatMap(item=>item.other?[item.id,item.other]:[item.id]));
  return {ready:blocked.size===0,slots,reports,blocked:[...blocked].sort()};
}
