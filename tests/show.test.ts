import assert from "node:assert/strict";
import test from "node:test";
import { Registry } from "../src/registry.js";
import { schedule,preview,venuesForFilm } from "../src/schedule.js";
import { quality } from "../src/quality.js";
import { blackoutAudit,density } from "../src/diagnostics.js";
import { compareShows } from "../src/compare-show.js";
import { circuit,circuitTeam } from "../src/circuit.js";
import { agenda,readAgenda } from "../src/agenda.js";
import { dashboard,pageCues } from "../src/desk.js";
import { release,releaseRequest,assertRelease } from "../src/release.js";
import { sample,read,temp,track,cue } from "./support.js";

test("停显区间只剪裁相交部分，预览使用场次的绝对时刻",async()=>{
  const {registry,draft}=await sample();
  await temp(async folder=>{
    const parsed=await track(folder,draft.vtt);
    const output=schedule(registry,"First",parsed);
    const lantern=output.active.filter(row=>row.id==="Lantern").map(row=>[row.start,row.end,row.status]);
    assert.deepEqual(lantern,[[105000,106500,"clipped"],[108000,109500,"clipped"]]);
    assert.deepEqual(output.inactive.map(row=>[row.id,row.start,row.end,row.status]),[["Lantern",106500,108000,"muted"]]);
    const window=preview(output,{start:106000,end:108200});
    assert.deepEqual(window.display.map(row=>[row.start,row.end]),[[106000,106500],[108000,108200]]);
    assert.deepEqual(window.unshown.map(row=>[row.start,row.end,row.reasons]),[[106500,108000,["礼仪暂停"]]]);
    assert.equal(window.display[0].original.from,window.display[1].original.from);
    assert.throws(()=>preview(output,{start:10,end:2}),/预览窗口/);
    assert.throws(()=>schedule(registry,"Third",parsed),/语种与本场不符/);
    assert.throws(()=>schedule(registry,"Matinee",parsed),/不属于本场影片/);
  });
});

test("同轨时间重叠、前句收尾间隔、片长、文字宽度和行号各自参与通过",async()=>{
  const {registry}=await sample();
  await temp(async folder=>{
    const data="WEBVTT\n\n"+cue("a","00:00.000","00:02.000","二三四五六七\n再一行"," line:2")+
      cue("b","00:01.900","00:02.800","一")+cue("c","00:02.850","00:03.000","二")+
      cue("d","01:01.000","01:02.000","三");
    const parsed=await track(folder,data);
    const report=quality(schedule(registry,"Second",parsed));
    assert.equal(report.ready,false);
    assert.deepEqual(new Set(report.violations.map(row=>row.code)),
      new Set(["lines","width","line_number","overlap","gap","outside"]));
    assert.deepEqual(report.violations.find(row=>row.code==="overlap")?.peers,["a"]);
    assert.deepEqual(report.violations.find(row=>row.code==="gap")?.values,{actual:50,limit:100});
    assert.equal(report.codes.outside,1);
    const empty=await track(folder,"WEBVTT\n\n","empty.vtt");
    assert.equal(quality(schedule(registry,"Second",empty)).codes.empty,1);
  });
});

test("停显导致可读时间缩短，统计不会把静默秒数记为播放",async()=>{
  const {registry}=await sample();
  await temp(async folder=>{
    const data="WEBVTT\n\n"+cue("line","00:06.400","00:08.100","一段很长的完整正文");
    const parsed=await track(folder,data);
    const selected=schedule(registry,"First",parsed);
    const status=quality(selected);
    assert.equal(status.codes.rate,2);
    const review=blackoutAudit(selected);
    assert.deepEqual(review.blackout[0].touched,["line"]);
    assert.equal(review.blackout[0].mutedUse,1500);
    assert.equal(review.clipped.length,2);
    const plot=density(selected,{start:106000,end:109000},1000);
    assert.deepEqual(plot.buckets.map(row=>[row.shown,row.muted]),[[100,500],[0,1000],[100,0]]);
    assert.equal(plot.buckets[0].categories.rate,1);
    assert.equal(plot.buckets[2].categories.rate,1);
    assert.throws(()=>density(selected,{start:0,end:6000},1),/窗口太多/);
  });
});

test("场次比较区分仅整体平移、停显造成的实际改变与场地显字差异",async()=>{
  const {registry,draft}=await sample();
  await temp(async folder=>{
    const parsed=await track(folder,draft.vtt);
    const first=schedule(registry,"First",parsed);
    const second=schedule(registry,"Second",parsed);
    const changed=compareShows(first,second);
    const map=new Map(changed.differences.map(row=>[row.id,row]));
    assert.equal(map.get("Opening")?.rules,true);
    assert.equal(map.get("Opening")?.screens,false);
    assert.equal(map.get("Lantern")?.screens,true);
    assert.equal(map.get("Lantern")?.before.relative.off.length,1);
    assert.equal(map.get("Lantern")?.after.relative.off.length,0);
    assert.throws(()=>compareShows(first,first),/两个不同场次/);
  });
});

test("场地和工作人员占用都需核对；边界相邻可排为两场",async()=>{
  const {definition}=await sample();
  const team={stations:[{venue:"village",operator:"Li",margin:0},{venue:"school",operator:"Li",margin:0}],
    hours:[{id:"Shift",from:0,to:450000,personnel:["Li"]}]};
  const base=circuit(new Registry(definition),circuitTeam(team));
  assert.equal(base.ready,true);
  const unsorted=structuredClone(definition);
  unsorted.shows[1].start=150000;
  const fail=circuit(new Registry(unsorted),circuitTeam(team));
  assert.equal(fail.ready,false);
  assert.deepEqual(fail.reports.map(row=>[row.code,row.id,row.other]),[["operator_overlap","Second","First"]]);
  unsorted.shows[1].venue="village";
  const venueConflict=circuit(new Registry(unsorted),circuitTeam(team));
  assert.equal(venueConflict.reports.some(row=>row.code==="venue_overlap"),true);
  const short={...team,hours:[{id:"Shift",from:0,to:160000,personnel:["Li"]}]};
  assert.equal(circuit(new Registry(definition),circuitTeam(short)).reports.filter(row=>row.code==="no_shift").length,3);
  assert.throws(()=>circuitTeam({...team,stations:[team.stations[0],team.stations[0]]}),/已有/);
});

test("岗位复查记录按放映时刻排列，允许查询超片长的误记",async()=>{
  const {registry}=await sample();
  const input=await read("agenda.json");
  input.marks.push({id:"late",show:"First",start:66000,length:100,purpose:"演出外"});
  const result=agenda(registry,readAgenda(input));
  assert.deepEqual(result.marks.map(row=>row.id),["open","prev","late"]);
  assert.deepEqual(result.counts,{visible:1,muted:1,outside:1});
  assert.deepEqual(result.marks[1].overlaps,[{from:107000,to:107500,reason:"礼仪暂停"}]);
  assert.equal(result.marks[2].begin,166000);
  assert.throws(()=>readAgenda({...input,marks:[input.marks[0],input.marks[0]]}),/重复/);
});

test("场次登记判断语言、半开范围以及合法性，空语种不做隐式切换",async()=>{
  const {definition,registry}=await sample();
  assert.deepEqual(venuesForFilm(registry,"River","km").map(row=>row.show),["First","Second"]);
  assert.deepEqual(venuesForFilm(registry,"River","zh").map(row=>row.show),["Third"]);
  const variants=[
    (value:typeof definition)=>value.shows[0].skip.push({start:7000,end:8001,reason:"重叠"}),
    (value:typeof definition)=>value.shows[0].skip.push({start:70000,end:80000,reason:"超片长"}),
    (value:typeof definition)=>{value.shows[0].language="fr";},
    (value:typeof definition)=>{value.shows[0].venue="nowhere";},
    (value:typeof definition)=>value.films.push(value.films[0]),
  ];
  for(const change of variants){
    const source=structuredClone(definition);
    change(source);
    assert.throws(()=>new Registry(source));
  }
  const reordered={...definition,films:[...definition.films].reverse()};
  assert.equal(new Registry(reordered).digest,registry.digest);
});

test("现场交接清单根据逐场可用性开具，并可回读同一选择",async()=>{
  const {registry,draft}=await sample();
  await temp(async folder=>{
    const parsed=await track(folder,draft.vtt);
    const all=dashboard(registry,parsed);
    assert.equal(all.ready,1);
    assert.equal(all.review,1);
    assert.equal(all.mismatch,2);
    const request=releaseRequest(await read("release.json"));
    const partial=release(registry,parsed,request);
    assert.deepEqual(partial.published.map(row=>row.show),["First"]);
    assert.equal(partial.review[0].show,"Second");
    assert.equal(partial.published[0].cues,4);
    assert.equal(assertRelease(registry,parsed,request,partial).verified,true);
    const combined=release(registry,parsed,{...request,policy:"all"});
    assert.deepEqual(combined.published,[]);
    assert.deepEqual(combined.pending,["First"]);
    assert.throws(()=>assertRelease(registry,parsed,request,combined),/台账/);
    assert.throws(()=>releaseRequest({...request,shows:["First","First"]}),/重复/);
    const page=pageCues(parsed,0,1,5000);
    assert.equal(page.result[0].id,"Lantern");
    assert.equal(page.next,2);
    assert.equal(pageCues(parsed,page.next!,200).result[0].id,"Road");
    assert.throws(()=>pageCues(parsed,0,0),/分页/);
  });
});
