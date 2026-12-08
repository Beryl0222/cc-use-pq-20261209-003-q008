import assert from "node:assert/strict";
import test from "node:test";
import { Lines,MaterialError,type Line } from "../src/line.js";
import { createVtt,clock } from "../src/vtt.js";
import { manufacture,scriptFrom } from "../src/author.js";
import { compareTracks,loadTrack } from "../src/assets.js";
import { cue,identity,sample,store,temp,vtt } from "./support.js";

const head="WEBVTT\n\n";

test("UTF-8、BOM、CRLF 和空块不改变行号与字节坐标",()=>{
  const source=Buffer.from("\ufeff标题\r\n读本\n末行");
  function scan(cuts:number[]){
    const reader=new Lines();
    const rows:Line[]=[];
    let start=0;
    for(const end of [...cuts,source.length]){
      reader.push(source.subarray(start,end),line=>rows.push(line));
      start=end;
    }
    reader.finish(line=>rows.push(line));
    return rows;
  }
  const plain=scan([]);
  for(let cut=0;cut<=source.length;cut++){
    assert.deepEqual(scan([cut,cut]),plain);
  }
  const raw=plain.map(row=>source.subarray(row.raw.from,row.raw.to).toString());
  assert.deepEqual(raw,["\ufeff标题\r\n","读本\n","末行"]);
  assert.deepEqual(plain.map(row=>row.value),["标题","读本","末行"]);
  assert.equal(plain[0].text.from,3);
  assert.equal(plain[1].raw.from,plain[0].raw.to);
  assert.equal(plain[2].number,3);
});

test("破损行的错误依赖原始字节，读取宽度不影响位置",()=>{
  const alternatives=[
    {raw:Buffer.from("first\rSecond"),code:"line_end",offset:5,line:1},
    {raw:Buffer.from("abc\nnext\r"),code:"line_end",offset:8,line:2},
    {raw:Buffer.from([97,10,98,0,10]),code:"control",offset:3,line:2},
    {raw:Buffer.from([97,10,0xf0,10]),code:"utf8",offset:2,line:2},
    {raw:Buffer.from("x".repeat(17)),code:"line_limit",offset:16,line:1},
  ];
  for(const {raw,code,offset,line} of alternatives){
    for(const width of [1,3,16,128]){
      const reader=new Lines(16);
      assert.throws(()=>{
        for(let at=0;at<raw.length;at+=width) reader.push(raw.subarray(at,at+width),()=>{});
        reader.finish(()=>{});
      },(error:unknown)=>error instanceof MaterialError&&error.code===code&&error.offset===offset&&error.line===line);
      assert.throws(()=>reader.push(Buffer.from("ignored"),()=>{}),/字幕流已关闭/);
    }
  }
});

test("显式与隐式编号、样式和转义能从实际文件复算",()=>{
  const source="\ufeffWEBVTT synthetic\r\n\r\nNOTE internal\r\ntake safe\r\n\r\n"+
    cue("Opening","00:01.000","00:04.500","<b>组合</b> &amp; Cafe\u0301\n<i>ខ្មែរ</i>"," align:start line:2")+
    "00:06.000 --> 00:08.000 align:end\n第二条";
  const raw=Buffer.from(source);
  const expected=vtt(raw);
  assert.equal(expected.notes.length,1);
  assert.equal(raw.subarray(expected.notes[0].from,expected.notes[0].to).toString(),"NOTE internal\r\ntake safe\r\n");
  for(let width=1;width<=21;width++) assert.deepEqual(vtt(raw,width),expected);
  const [first,second]=expected.cues;
  assert.equal(first.id,"Opening");
  assert.equal(first.line,2);
  assert.equal(first.start,1000);
  assert.equal(first.end,4500);
  assert.equal(first.align,"start");
  assert.deepEqual(first.rows.map(row=>row.text),["组合 & Café","ខ្មែរ"]);
  assert.equal(second.id,"cue-2");
  assert.equal(second.align,"end");
  assert.equal(second.original.to,raw.length);
  assert.equal(clock(3723004),"01:02:03.004");
});

test("输入结束时保留真正完整项，并且不接受前一条未关闭的格式",()=>{
  const complete=cue("First","00:00.000","00:03.000","第一条");
  const parser=createVtt();
  parser.push(Buffer.from(head+complete+"OnlyId\n"));
  assert.throws(()=>parser.finish(),(e:unknown)=>e instanceof MaterialError&&e.code==="truncated_cue");
  assert.deepEqual(parser.reader.prefix().cues.map(row=>row.id),["First"]);
  assert.throws(()=>vtt(head+complete+"00:03.000 --> 00:04.000\n"),/没有可见文字/);
  assert.throws(()=>vtt("WEBVTT"),/缺少完整/);
  assert.throws(()=>vtt("WEBVTT\nid\n"),/须有独立/);
  assert.throws(()=>vtt("WRONG\n\n"),/以 WEBVTT 开始/);
});

test("字幕协议拒绝不确定的时间、重复编号和嵌套样式",()=>{
  const valid=cue("One","00:01.000","00:04.000","简");
  const values=[
    [cue("One","00:03.000","00:02.000","简"),"timing_order"],
    [cue("One","00:61.000","00:62.000","简"),"time"],
    [cue("One","10:00:00.000","10:00:01.000","简"),"time"],
    [cue("One","00:01.000","00:04.000","<i><u>text</i></u>"),"style"],
    [cue("One","00:01.000","00:04.000","&bad;"),"entity"],
    [cue("One","00:01.000","00:04.000","字"," align:center align:end"),"option"],
    [cue("One","00:01.000","00:04.000","字"," line:13"),"option"],
    [valid+valid,"cue_id"],
    [valid+cue("Two","00:00.000","00:08.000","简"),"cue_order"],
    [cue("One","00:01.000","00:04.000","a\n".repeat(12)+"last"),"cue_lines"],
  ];
  for(const [raw,code] of values){
    assert.throws(()=>vtt(head+raw,1),(e:unknown)=>e instanceof MaterialError&&e.code===code,code);
  }
});

test("整轨源摘要和武断重放可区分；坏尾只供调试",async()=>{
  const {draft}=await sample();
  await temp(async folder=>{
    const bytes=Buffer.from(draft.vtt+"LastCue\n");
    const path=await store(folder,"track.vtt",bytes);
    const meta=identity(bytes,draft.asset);
    await assert.rejects(loadTrack(path,meta,2),/编号之后/);
    const attempt=await loadTrack(path,meta,100,true);
    assert.equal(attempt.completed,false);
    assert.equal(attempt.cues.length,3);
    assert.equal(attempt.fault?.code,"truncated_cue");
    await assert.rejects(loadTrack(path,{...meta,digest:"b".repeat(64)},7,true),/摘要不匹配/);
    const compare=await compareTracks(path,meta,[1,13,4096]);
    assert.equal(compare.same,true);
    assert.equal(compare.observed[0].firstError?.offset,bytes.length);
  });
});

test("合成素材可使用真实序列化器得到等价字幕，同时检查来源范围",async()=>{
  const {draft,script}=await sample();
  await temp(async folder=>{
    const path=await store(folder,"film.vtt",draft.vtt);
    const stored=await loadTrack(path,draft.asset,2);
    assert.equal(stored.completed,true);
    assert.deepEqual(scriptFrom(stored),script);
    assert.match(draft.vtt,/&amp;/);
    const bad=structuredClone(script);
    bad.cues[0].rows=["\n"];
    assert.throws(()=>manufacture(bad),/非法字符/);
    bad.cues[0].rows=["  "];
    assert.throws(()=>manufacture(bad),/空行/);
    assert.throws(()=>manufacture({...script,cues:[]}),/需要一到/);
  });
});
