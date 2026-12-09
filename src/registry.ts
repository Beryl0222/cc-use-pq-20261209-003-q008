import { createHash } from "node:crypto";
import { demand } from "./line.js";

export interface Film {
  id: string;
  title: string;
  duration: number;
  languages: string[];
}

export interface Venue {
  id:string;
  name:string;
  lines:number;
  width:number;
  speed:number;
  gap:number;
  pageBytes?:number;
}

export interface Show {
  id:string;
  film:string;
  venue:string;
  language:string;
  start:number;
  skip:{start:number;end:number;reason:string}[];
}

export function object(value:unknown,fields:string[],group:string,index=0): Record<string,unknown> {
  demand(value!==null && typeof value==="object" && !Array.isArray(value),group,index,0,"登记需要对象记录");
  const row=value as Record<string,unknown>;
  demand(Object.keys(row).length===fields.length && fields.every(key=>Object.hasOwn(row,key)),
    group,index,0,"登记记录有未知或缺少的字段");
  return row;
}

export function integer(value:unknown,min:number,max:number,name:string): number {
  demand(typeof value==="number" && Number.isSafeInteger(value) && min<=value && value<=max,name,0,0,"整数超出允许范围");
  return value;
}

export function id(value:unknown,name:string): string {
  demand(typeof value==="string" && /^[A-Za-z][A-Za-z0-9_.-]{0,47}$/.test(value),name,0,0,"标识不符合约定");
  return value;
}

export function language(value:unknown): string {
  demand(typeof value==="string" && /^[a-z]{2,3}(?:-[A-Z]{2})?$/.test(value),"language",0,0,"语种需要固定简码");
  return value;
}

function name(value:unknown,group:string): string {
  demand(typeof value==="string" && value.trim() && value.length<=180 &&
    !/[\u0000-\u001f]/.test(value),group,0,0,"登记名称为空、太长或包含控制字符");
  return value.normalize("NFC");
}

function list(value:unknown,min:number,max:number,group:string): unknown[] {
  demand(Array.isArray(value)&&value.length>=min&&value.length<=max,group,0,0,"登记条数超出范围");
  return value;
}

function add<T extends {id:string}>(into:Map<string,T>,value:T,group:string) {
  demand(!into.has(value.id),group,0,0,"同一编号重复登记："+value.id);
  into.set(value.id,value);
}

function film(value:unknown,index:number):Film {
  const row=object(value,["id","title","duration","languages"],"film",index);
  const languages=list(row.languages,1,32,"languages").map(language);
  demand(new Set(languages).size===languages.length,"languages",index,0,"影片语言重复登记");
  return {id:id(row.id,"film"),title:name(row.title,"title"),languages,
    duration:integer(row.duration,1,35_999_999,"duration")};
}

function venue(value:unknown,index:number):Venue {
  demand(value!==null && typeof value==="object" && !Array.isArray(value),"venue",index,0,"登记需要对象记录");
  const row=value as Record<string,unknown>;
  const required=["id","name","lines","width","speed","gap"];
  demand(required.every(key=>Object.hasOwn(row,key)) &&
    Object.keys(row).every(key=>required.includes(key)||key==="pageBytes"),
    "venue",index,0,"场地登记有未知或缺少的字段");
  return {id:id(row.id,"venue"),name:name(row.name,"name"),
    lines:integer(row.lines,1,12,"lines"),width:integer(row.width,1,250,"width"),
    speed:integer(row.speed,1,120,"speed"),gap:integer(row.gap,0,5000,"gap"),
    pageBytes:row.pageBytes===undefined?undefined:integer(row.pageBytes,1,1024*1024,"pageBytes")};
}

function show(value:unknown,index:number):Show {
  const row=object(value,["id","film","venue","language","start","skip"],"show",index);
  const skip=list(row.skip,0,256,"skip").map((item,at)=>{
    const pause=object(item,["start","end","reason"],"skip",at);
    const start=integer(pause.start,0,35_999_999,"start");
    return {start,end:integer(pause.end,start+1,36_000_000,"end"),reason:name(pause.reason,"reason")};
  });
  skip.sort((left,right)=>left.start-right.start);
  for(let i=1;i<skip.length;i++) demand(skip[i-1].end<=skip[i].start,"skip_overlap",i,0,"停显范围重叠");
  return {id:id(row.id,"show"),film:id(row.film,"film"),venue:id(row.venue,"venue"),
    language:language(row.language),start:integer(row.start,0,24*3_600_000,"start"),skip};
}

export class Registry {
  readonly digest:string;
  private readonly films=new Map<string,Film>();
  private readonly venues=new Map<string,Venue>();
  private readonly shows=new Map<string,Show>();

  constructor(value:unknown) {
    const root=object(value,["films","venues","shows"],"registry");
    list(root.films,1,64,"films").map(film).forEach(item=>add(this.films,item,"film"));
    list(root.venues,1,96,"venues").map(venue).forEach(item=>add(this.venues,item,"venue"));
    for(const [index,raw] of list(root.shows,1,256,"shows").entries()){
      const record=show(raw,index);
      const movie=this.films.get(record.film);
      demand(movie && movie.languages.includes(record.language),"show_film",index,0,"场次的影片或语种未登记");
      demand(this.venues.has(record.venue),"show_venue",index,0,"场次的场地未登记");
      demand(record.skip.every(item=>item.end<=movie.duration),"skip_end",index,0,"停显时段超出片长");
      add(this.shows,record,"show");
    }
    const sorted=<T extends{id:string}>(data:Map<string,T>)=>[...data.values()].sort((a,b)=>a.id<b.id?-1:Number(a.id>b.id));
    this.digest=createHash("sha256").update(JSON.stringify({
      films:sorted(this.films),venues:sorted(this.venues),shows:sorted(this.shows),
    })).digest("hex");
  }

  forShow(id:string) {
    const show=this.shows.get(id);
    demand(show,"show",0,0,"找不到指定场次");
    return {show,film:this.films.get(show.film)!,venue:this.venues.get(show.venue)!};
  }

  entries() {
    return [...this.shows.values()].sort((a,b)=>a.start-b.start || (a.id<b.id?-1:Number(a.id>b.id)));
  }
}
