import { Lines, near, demand, type Line, type Span } from "./line.js";

export interface Cue {
  id: string;
  start: number;
  end: number;
  align: "start" | "center" | "end";
  line: number | null;
  rows: {text:string; bytes:Span}[];
  original: Span;
  timing: Span;
  lineNumber:number;
}

export interface Captions {
  cues:Cue[];
  notes:Span[];
}

const MAX_TIME=10*60*60*1000;
const timePattern=/^(?:(\d{2}):)?([0-5]\d):([0-5]\d)\.(\d{3})$/;

export function instant(value:string,row:Line) {
  const match=timePattern.exec(value);
  near(row,"time",match,"需要毫秒格式的字幕时刻");
  const time=(Number(match[1]??0)*3600+Number(match[2])*60+Number(match[3]))*1000+Number(match[4]);
  near(row,"time",time<MAX_TIME,"字幕时刻超过十小时");
  return time;
}

export function clock(value:number) {
  const h=Math.trunc(value/3_600_000);
  const m=Math.trunc(value/60_000)%60;
  const s=Math.trunc(value/1000)%60;
  const ms=value%1000;
  const hhmmss=[h,m,s].map(n=>n.toString().padStart(2,"0")).join(":");
  return hhmmss+"."+ms.toString().padStart(3,"0");
}

function timing(row:Line) {
  const value=/^(\S+)[ \t]+-->[ \t]+(\S+)(?:[ \t]+([^\r\n]+))?$/.exec(row.value);
  near(row,"timing",value,"字幕需要开始时刻和结束时刻");
  const start=instant(value[1],row);
  const end=instant(value[2],row);
  near(row,"timing_order",start<end,"字幕结束须晚于开始");
  let align:Cue["align"]="center";
  let line:Cue["line"]=null;
  const keys=new Set<string>();
  const options=value[3]?.trim().split(/[ \t]+/).filter(Boolean)??[];
  for(const option of options) {
    const [key,raw,extra]=option.split(":");
    near(row,"option",raw!==undefined&&extra===undefined&&!keys.has(key),"字幕样式参数缺值或重复");
    keys.add(key);
    if(key==="line") {
      near(row,"option",/^(?:[1-9]|1[0-2])$/.test(raw),"字幕行位置超出范围");
      line=Number(raw);
    } else if(key==="align") {
      near(row,"option",raw==="start"||raw==="center"||raw==="end","字幕对齐方式不支持");
      align=raw;
    } else {
      near(row,"option",false,"字幕样式参数未登记");
    }
  }
  return {start,end,align,line};
}

const escaped:Record<string,string>=Object.assign(Object.create(null),{amp:"&",lt:"<",gt:">",nbsp:"\u00a0","lrm":"\u200e","rlm":"\u200f"});
const inline=new Set(["b","i","u"]);

function visible(value:Line) {
  const words=[];
  const marks:string[]=[];
  for(let at=0;at<value.value.length;) {
    const ch=value.value[at];
    if(ch==="<") {
      const last=value.value.indexOf(">",at+1);
      near(value,"style",last!==-1,"行内样式不完整");
      const tag=value.value.slice(at+1,last);
      if(tag.startsWith("/")) {
        near(value,"style",marks.pop()===tag.slice(1),"行内样式闭合次序不匹配");
      } else {
        near(value,"style",inline.has(tag) && marks.length < 6,"行内样式不受支持");
        marks.push(tag);
      }
      at=last+1;
    } else if(ch==="&") {
      const last=value.value.indexOf(";",at+1);
      const key=last===-1?"":value.value.slice(at+1,last);
      near(value,"entity",Object.hasOwn(escaped,key),"字幕包含不认识的文字转义");
      words.push(escaped[key]);
      at=last+1;
    } else {
      const rest=value.value.slice(at+1).search(/[<&]/);
      const end=rest===-1?value.value.length:at+1+rest;
      words.push(value.value.slice(at,end));
      at=end;
    }
  }
  near(value,"style",!marks.length,"行内样式未关闭");
  return words.join("").normalize("NFC");
}

const idPattern=/^[a-zA-Z][a-zA-Z0-9_.-]{0,47}$/;
type Header = {id:string;time:ReturnType<typeof timing>;line:Line;head:Line;body:Cue["rows"]};

export class VttReader {
  private phase: "signature" | "separator" | "block" = "signature";
  private current: Header | null = null;
  private id: Line | null = null;
  private note: Span | null = null;
  private cues:Cue[]=[];
  private notes:Span[]=[];
  private remembered=new Set<string>();

  private close() {
    const data=this.current;
    if(!data) return;
    const last=data.body.at(-1);
    near(data.head,"empty_cue",last && data.body.some(row=>row.text.trim()),"字幕条没有可见文字");
    near(data.head,"cue_limit",this.cues.length<25000,"单轨字幕条超过上限");
    const previous=this.cues.at(-1);
    near(data.line,"cue_order",previous===undefined||previous.start<=data.time.start,"字幕开始时间逆序");
    this.remembered.add(data.id);
    this.cues.push({id:data.id,...data.time,rows:data.body,timing:data.line.text,
      original:{from:data.head.raw.from,to:last.bytes.to},lineNumber:data.head.number});
    this.current=null;
  }

  private begin(row:Line) {
    const head=this.id??row;
    const id=this.id?.value??"cue-"+(this.cues.length+1);
    near(head,"cue_id",!this.remembered.has(id),"字幕编号重复");
    this.id=null;
    this.current={id,time:timing(row),line:row,head,body:[]};
  }

  step(row:Line):void {
    const text=row.value;
    if(this.phase==="signature"){
      near(row,"signature",/^WEBVTT(?:[ \t][^\r\n]*)?$/.test(text)&&!text.includes("-->"),"材料须以 WEBVTT 开始");
      this.phase="separator";
      return;
    }
    const blank=text.trim()==="";
    if(this.phase==="separator"){
      near(row,"header_gap",blank,"文件头之后须有独立的空行");
      this.phase="block";
      return;
    }
    if(this.note){
      if(blank){
        this.notes.push(this.note);
        this.note=null;
      } else {
        this.note.to=row.raw.to;
      }
      return;
    }
    if(this.current){
      if(blank) this.close();
      else {
        near(row,"cue_lines",this.current.body.length<12,"单条字幕超过行数上限");
        this.current.body.push({text:visible(row),bytes:row.text});
      }
      return;
    }
    if(this.id){
      this.begin(row);
      return;
    }
    if(blank) return;
    if(/^NOTE(?:[ \t]|$)/.test(text)){
      near(row,"note_limit",this.notes.length<2000,"字幕备注数超过上限");
      this.note={...row.raw};
      return;
    }
    if(text.includes("-->")){
      this.begin(row);
      return;
    }
    near(row,"cue_id",idPattern.test(text),"字幕编号不符合约定");
    this.id=row;
  }

  finish(at:number,line:number): Captions {
    demand(this.phase==="block","header_gap",at,line,"材料缺少完整 WEBVTT 文件头");
    demand(!this.id,"truncated_cue",at,line,"材料在字幕编号之后中断");
    this.close();
    if(this.note) this.notes.push(this.note);
    return {cues:this.cues,notes:this.notes};
  }

  prefix(): Captions {
    return {cues:[...this.cues],notes:[...this.notes]};
  }
}

export function createVtt() {
  const lines=new Lines();
  const reader=new VttReader();
  return {lines,reader,push:(bytes:Uint8Array)=>lines.push(bytes,line=>reader.step(line)),
    finish:()=>{lines.finish(line=>reader.step(line)); return reader.finish(lines.offset,lines.number);}};
}
