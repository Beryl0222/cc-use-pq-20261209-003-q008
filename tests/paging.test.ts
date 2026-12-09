import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync,spawnSync } from "node:child_process";
import { readFile,readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import {
  paginate,paginateWindows,replayPackage,verifyPackage,replayReport,
  PAGE_SCHEMA,WINDOWS_SCHEMA,type PagePackage,
} from "../src/paging.js";
import { loadTrack } from "../src/assets.js";
import { MaterialError } from "../src/line.js";
import { identity,sample,store,temp,track,cue } from "./support.js";

const cli=fileURLToPath(new URL("../src/cli.js",import.meta.url));
const registryPath=fileURLToPath(new URL("../../samples/registry.json",import.meta.url));
const run=(...args:string[])=>JSON.parse(execFileSync(process.execPath,[cli,...args],{encoding:"utf8"}));

async function rawTrack(folder:string,name:string,text:string|Buffer,chunk=1){
  const bytes=typeof text==="string"?Buffer.from(text):text;
  const path=await store(folder,name,bytes);
  return loadTrack(path,identity(bytes),chunk);
}

const crossVtt=()=>"WEBVTT\n\n"+
  cue("Cross","00:00:00.000","00:00:20.000","跨页句"," align:center")+
  cue("Next","00:00:02.000","00:00:04.000","新句"," align:center")+
  cue("Third","00:00:05.000","00:00:06.000","第三"," align:center");

test("宽松上限把整轨收成一页，页面文本与制作原件逐字节一致且可独立读完",async()=>{
  const {draft}=await sample();
  await temp(async folder=>{
    const parsed=await track(folder,draft.vtt);
    const pkg=paginate(parsed,{limit:4096});
    assert.equal(pkg.schema,PAGE_SCHEMA);
    assert.equal(pkg.pages.length,1);
    assert.equal(pkg.links.length,0);
    assert.equal(pkg.rejected.length,0);
    const page=pkg.pages[0]!;
    assert.equal(page.bytes,Buffer.byteLength(draft.vtt,"utf8"));
    assert.equal(page.content,draft.vtt);
    assert.deepEqual(verifyPackage(pkg),{verified:true,readability:[{page:1,cues:3}]});
    const replay=replayPackage(pkg);
    assert.equal(replay.records,3);
    assert.equal(replay.occurrences,3);
    assert.equal(replay.continuations,0);
    assert.deepEqual(replay.cues.map(c=>[c.id,c.start,c.end,c.rows]),
      parsed.cues.map(c=>[c.id,c.start,c.end,c.rows.map(row=>row.text)]));
  });
});

test("实体、多字节与不可见格式字符在页面序列化和回放后仍是同一确认文字",async()=>{
  const body="ភ្លៀង &amp; 风 &lt;x&gt; &nbsp; &rlm;";
  const text="WEBVTT\n\n"+cue("Ent","00:00:01.000","00:00:02.500",body);
  await temp(async folder=>{
    const parsed=await rawTrack(folder,"ent.vtt",text,1);
    const expected=["ភ្លៀង & 风 <x> \u00a0 \u200f"];
    assert.deepEqual(parsed.cues[0]!.rows.map(row=>row.text),expected);
    const pkg=paginate(parsed,{limit:4096});
    verifyPackage(pkg);
    const replay=replayPackage(pkg);
    assert.deepEqual(replay.cues[0]!.rows,expected);
    const pageText=pkg.pages[0]!.content;
    assert.ok(pageText.includes("ភ្លៀង &amp; 风 &lt;x&gt; &nbsp; &rlm;"));
    // 页面文件重新解析得到的可见文字与原记录一致。
    const reparsed=await rawTrack(folder,"page.vtt",pageText,1);
    assert.deepEqual(reparsed.cues[0]!.rows.map(row=>row.text),expected);
  });
});

test("跨换页时刻的同一句在相邻页完整出现，凭据归于同一原记录且回放不重复",async()=>{
  await temp(async folder=>{
    const parsed=await rawTrack(folder,"cross.vtt",crossVtt());
    const pkg=paginate(parsed,{limit:72});
    assert.deepEqual(pkg.pages.map(page=>page.occurrences.map(o=>[o.cue,o.role])),[
      [["Cross","primary"]],
      [["Cross","continuation"]],
      [["Next","primary"]],
      [["Third","primary"]],
    ]);
    assert.equal(pkg.pages[0]!.occurrences[0]!.appearance,1);
    assert.equal(pkg.pages[1]!.occurrences[0]!.appearance,2);
    assert.ok(pkg.pages.every(page=>page.bytes<=72),"每页都不得超过字节限额");
    assert.deepEqual(pkg.pages.map(page=>page.bytes),[68,68,64,65]);
    const link=pkg.links[0]!;
    assert.equal(link.from,1);
    assert.equal(link.to,2);
    assert.equal(link.turn,2000);
    assert.deepEqual(link.shared.map(s=>[s.key===pkg.continuity[0]!.key,s.cue,s.roles,s.pages]),
      [[true,"Cross",["primary","continuation"],[1,2]]]);
    // 续页是独立可读的完整页面，保留原编号、原时间和正文。
    const carryPage=pkg.pages[1]!;
    assert.match(carryPage.content,/^WEBVTT\n\nCross\n00:00:00\.000 --> 00:00:20\.000 align:center\n跨页句\n\n$/);
    const replay=replayPackage(pkg);
    assert.equal(replay.verified,true);
    assert.equal(replay.records,3);
    assert.equal(replay.occurrences,4);
    assert.equal(replay.continuations,1);
    assert.deepEqual(replay.order.map(e=>[e.page,e.cue,e.role,e.action]),[
      [1,"Cross","primary","start"],
      [2,"Cross","continuation","continue"],
      [3,"Next","primary","start"],
      [4,"Third","primary","start"],
    ]);
    assert.deepEqual(replay.cues.map(c=>[c.id,c.start,c.end,c.rows]),
      parsed.cues.map(c=>[c.id,c.start,c.end,c.rows.map(row=>row.text)]));
    assert.equal(replay.byteCheck.allWithinLimit,true);
    assert.equal(replay.byteCheck.maxPageBytes,Math.max(...pkg.pages.map(page=>page.bytes)));
  });
});

test("同一时刻两条固定范围争容量时，拆分与合页都保留全部原记录并绑定凭据",async()=>{
  const text="WEBVTT\n\n"+
    cue("A","00:00:01.000","00:00:05.000","甲乙丙丁"," align:center")+
    cue("B","00:00:01.000","00:00:06.000","戊己庚辛"," align:center")+
    cue("C","00:00:02.000","00:00:03.000","壬"," align:center");
  await temp(async folder=>{
    const parsed=await rawTrack(folder,"overlap.vtt",text);
    const tight=paginate(parsed,{limit:80});
    assert.deepEqual(tight.pages.map(page=>page.occurrences.map(o=>[o.cue,o.role])),[
      [["A","primary"]],[["A","continuation"]],
      [["B","primary"]],[["B","continuation"]],[["C","primary"]],
    ]);
    assert.ok(tight.pages.every(p=>p.bytes<=80));
    assert.equal(replayPackage(tight).records,3);
    const dense=paginate(parsed,{limit:128});
    assert.deepEqual(dense.pages.map(page=>page.occurrences.map(o=>[o.cue,o.role])),[
      [["A","primary"],["B","primary"]],
      [["A","continuation"],["B","continuation"]],
      [["C","primary"]],
    ]);
    assert.equal(dense.pages[1]!.bytes,126);
    const shared=dense.links[0]!.shared;
    assert.deepEqual(shared.map(s=>s.cue),["A","B"]);
    assert.ok(shared.every(s=>s.roles.join("+")==="primary+continuation"&&s.pages.join(",")==="1,2"));
    assert.ok(dense.pages.every(p=>p.bytes<=128));
    assert.deepEqual(replayPackage(dense).cues.map(c=>c.id),["A","B","C"]);
  });
});

test("单条超过一页时明确拒绝并标出原件位置，其他页继续且文本不被修改",async()=>{
  const huge="长".repeat(300);
  const text="WEBVTT\n\n"+
    cue("Normal","00:00:01.000","00:00:02.000","正常")+
    cue("Huge","00:00:03.000","00:00:10.000",huge)+
    cue("After","00:00:20.000","00:00:21.000","后续");
  await temp(async folder=>{
    const parsed=await rawTrack(folder,"huge.vtt",text);
    const hugeCue=parsed.cues.find(c=>c.id==="Huge")!;
    // 80 字节上限：两条正常短记录各占一页，超长条目连一页都放不下。
    const pkg=paginate(parsed,{limit:80});
    assert.equal(pkg.rejected.length,1);
    const rejection=pkg.rejected[0]!;
    assert.equal(rejection.code,"cue_exceeds_page");
    assert.equal(rejection.cue,"Huge");
    assert.deepEqual(rejection.source,hugeCue.original);
    assert.deepEqual(rejection.timing,hugeCue.timing);
    assert.equal(rejection.lineNumber,hugeCue.lineNumber);
    assert.equal(rejection.rows[0],huge);
    assert.ok(rejection.entryBytes>80);
    assert.deepEqual(pkg.pages.map(page=>[page.bytes,page.occurrences.map(o=>o.cue)]),
      [[66,["Normal"]],[65,["After"]]]);
    assert.ok(pkg.pages.every(p=>p.bytes<=80));
    assert.deepEqual(pkg.continuity.map(c=>c.cue),["Normal","After"]);
    const replay=replayPackage(pkg);
    assert.equal(replay.records,2);
    assert.deepEqual(replay.cues.map(c=>c.id),["Normal","After"]);
    // 包自身的凭据链仍然完整可复算。
    assert.equal(replay.verified,true);
    // 放宽上限后同一条目正常成页，说明拒绝源于容量而非内容改动。
    const roomy=paginate(parsed,{limit:65536});
    assert.equal(roomy.rejected.length,0);
    assert.ok(roomy.continuity.some(c=>c.cue==="Huge"&&c.rows[0]===huge));
  });
});

test("两条固定范围分别成包，超大条目只拒绝所属范围，组包可整体回放",async()=>{
  await temp(async folder=>{
    const parsed=await rawTrack(folder,"cross.vtt",crossVtt());
    const report=paginateWindows(parsed,96,[
      {id:"early",from:0,to:3000},
      {id:"late",from:4000,to:7000},
    ]);
    assert.equal(report.schema,WINDOWS_SCHEMA);
    assert.deepEqual(report.windows.map(w=>w.id),["early","late"]);
    const early=report.windows[0]!.package;
    const late=report.windows[1]!.package;
    assert.deepEqual(early.continuity.map(c=>c.cue),["Cross","Next"]);
    assert.deepEqual(late.continuity.map(c=>c.cue),["Cross","Third"]);
    const replay=replayReport(report);
    assert.equal(replay.verified,true);
    if(replay.verified&&"windows" in replay){
      assert.deepEqual(replay.windows.map(w=>[w.id,w.replay.records]),
        [["early",2],["late",2]]);
    }
    assert.throws(()=>paginateWindows(parsed,96,[
      {id:"same",from:0,to:10},{id:"same",from:0,to:20},
    ]),/固定范围标识重复/);
    // 一个范围里放入超长条目时，只登记该范围拒绝，另一范围照常出页。
    const hugeText="WEBVTT\n\n"+cue("Big","00:00:01.000","00:00:05.000","字".repeat(400))+
      cue("Far","00:00:30.000","00:00:31.000","远处");
    const hugeTrack=await rawTrack(folder,"huge-ranges.vtt",hugeText);
    const grouped=paginateWindows(hugeTrack,128,[{from:0,to:10000},{from:20000,to:40000}]);
    assert.equal(grouped.windows[0]!.package.rejected[0]?.cue,"Big");
    assert.equal(grouped.windows[0]!.package.pages.length,0);
    assert.equal(grouped.windows[1]!.package.rejected.length,0);
    assert.ok(grouped.windows[1]!.package.pages.length>=1);
    assert.equal(replayReport(grouped).verified,true);
  });
});

test("CRLF 行结束与任意读取块切分不改变换页顺序、归属和页面字节",async()=>{
  await temp(async folder=>{
    const lf=crossVtt();
    const crlf=lf.replaceAll("\n","\r\n");
    const tracks=await Promise.all([
      rawTrack(folder,"lf-1.vtt",lf,1),
      rawTrack(folder,"lf-4096.vtt",lf,4096),
      rawTrack(folder,"crlf-1.vtt",crlf,1),
      rawTrack(folder,"crlf-4096.vtt",crlf,4096),
    ]);
    const plan=(pkg:PagePackage)=>pkg.pages.map(page=>({
      bytes:page.bytes, content:page.content,
      occ:page.occurrences.map(o=>[o.cue,o.role,o.appearance,o.start,o.end,o.rows]),
    }));
    const plans=tracks.map(track=>plan(paginate(track,{limit:72})));
    assert.deepEqual(plans[0],plans[1]);
    assert.deepEqual(plans[0],plans[2]);
    assert.deepEqual(plans[0],plans[3]);
    // 规范页面统一使用 LF，多字节正文按实际字节计入限额。
    assert.ok(plans[0]!.every(page=>!page.content.includes("\r")));
    const multibyte="WEBVTT\n\n"+cue("Km","00:00:01.000","00:00:05.000","ភ្លៀងធ្លាក់ ខ្មែរ 风雨");
    const mb=await rawTrack(folder,"mb.vtt",multibyte,1);
    const pkg=paginate(mb,{limit:256});
    assert.equal(pkg.rejected.length,0);
    for(const page of pkg.pages){
      assert.equal(page.bytes,Buffer.byteLength(page.content,"utf8"));
      assert.ok(page.bytes<=256);
    }
  });
});

test("凭据被篡改或页字节不符时回放拒绝并给出错误码",async()=>{
  await temp(async folder=>{
    const parsed=await rawTrack(folder,"cross.vtt",crossVtt());
    const pkg=paginate(parsed,{limit:72});
    const tampered:PagePackage=structuredClone(pkg);
    tampered.pages[0]!.sha256="0".repeat(64);
    assert.throws(()=>verifyPackage(tampered),
      (error:unknown)=>error instanceof MaterialError&&error.code==="page_hash");
    const brokenBytes:PagePackage=structuredClone(pkg);
    brokenBytes.pages[0]!.bytes+=1;
    assert.throws(()=>replayPackage(brokenBytes),
      (error:unknown)=>error instanceof MaterialError&&error.code==="page_bytes");
    const badToken:PagePackage=structuredClone(pkg);
    badToken.links[0]!.token="0".repeat(64);
    assert.throws(()=>verifyPackage(badToken),
      (error:unknown)=>error instanceof MaterialError&&error.code==="page_credential_token");
  });
});

test("CLI pages 与 page-replay 端到端：包文件、页目录、场地限额、严格拒绝和篡改回执",async()=>{
  await temp(async folder=>{
    const subtitle=join(folder,"input.vtt");
    const placed=run("author","--script","samples/script.json","--output",subtitle);
    const trackPath=await store(folder,"track.json",JSON.stringify(placed.asset));
    const assets=["--file",subtitle,"--track",trackPath];

    const pkgPath=join(folder,"pkg.json");
    const dir=join(folder,"pages-dir");
    const out=run("pages",...assets,"--limit","128","--output",pkgPath,"--dir",dir);
    assert.equal(out.schema,PAGE_SCHEMA);
    assert.equal(out.limit,128);
    assert.ok(out.pages.every((p:PagePackage["pages"][number])=>p.bytes<=128));
    assert.equal(out.pages.length,3);
    const saved=JSON.parse(await readFile(pkgPath,"utf8")) as PagePackage;
    assert.equal(saved.pages.length,out.pages.length);
    const replay=run("page-replay","--package",pkgPath);
    assert.equal(replay.verified,true);
    assert.equal(replay.records,3);
    assert.equal(replay.continuations,0);
    // 目录中每页都是可单独解析的 WebVTT。
    const files=(await readdir(join(dir,"pages"))).sort();
    assert.deepEqual(files,["page-0001.vtt","page-0002.vtt","page-0003.vtt"]);
    for(const name of files){
      const text=await readFile(join(dir,"pages",name),"utf8");
      assert.match(text,/^WEBVTT\n\n/);
      const parsedPage=await rawTrack(folder,name,text,65536);
      assert.equal(parsedPage.completed,true);
      assert.ok(parsedPage.cues.length>=1);
    }

    // 站点登记提供每页字节上限：First 场地 village 的 pageBytes=1024。
    const byVenue=run("pages",...assets,"--registry",registryPath,"--show","First");
    assert.equal(byVenue.limit,1024);
    assert.equal(byVenue.pages.length,1);
    // 命令别名与选项别名可用。
    const alias=run("paginate",...assets,"--page-size","256");
    assert.equal(alias.pages.length,1);
    assert.equal(run("page-verify","--package",pkgPath).verified,true);
    const ranges=run("pages",...assets,"--limit","200","--ranges","0-6000,12000-18000");
    assert.equal(ranges.schema,WINDOWS_SCHEMA);
    assert.equal(ranges.windows.length,2);

    // 严格模式下存在超大条目时以非零退出，但 stdout 仍是完整排查报告。
    const denied=spawnSync(process.execPath,[cli,"pages",...assets,"--limit","96","--strict","yes"],{encoding:"utf8"});
    assert.equal(denied.status,2);
    const report=JSON.parse(denied.stdout) as PagePackage;
    assert.equal(report.rejected[0]?.cue,"Opening");
    assert.ok(report.pages.some(p=>p.occurrences.some(o=>o.cue==="Lantern")));

    // 篡改包内容后回放命令以错误码退出。
    const badPath=join(folder,"bad.json");
    const tampered=structuredClone(saved);
    tampered.pages[0]!.content=tampered.pages[0]!.content+"\n";
    await store(folder,"bad.json",JSON.stringify(tampered));
    const bad=spawnSync(process.execPath,[cli,"page-replay","--package",badPath],{encoding:"utf8"});
    assert.equal(bad.status,2);
    assert.equal(JSON.parse(bad.stderr).code,"page_bytes");

    // 缺少限额且场地未提供时给出明确参数错误。
    const noLimit=spawnSync(process.execPath,[cli,"pages",...assets],{encoding:"utf8"});
    assert.equal(noLimit.status,2);
    assert.equal(JSON.parse(noLimit.stderr).code,"page_limit");
  });
});
