import assert from "node:assert/strict";
import { execFileSync,spawnSync } from "node:child_process";
import { mkdtemp,writeFile,rm,readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

const cli=fileURLToPath(new URL("../src/cli.js",import.meta.url));
const run=(...args:string[])=>JSON.parse(execFileSync(process.execPath,[cli,...args],{encoding:"utf8"}));

// 场景：一句长显示台词跨过一次换页；另有一条同一时刻开始的重叠台词争抢容量；
// 再放一条超长记录触发明确拒绝。正文含中文与高棉文，源文件使用 CRLF。
const block=(id:string,a:string,b:string,body:string,option="")=>
  [id,a+" --> "+b+option,body,""].join("\r\n")+"\r\n";
const source="WEBVTT\r\n\r\n"+
  block("Hold","00:00:00.000","00:00:20.000","ពន្លឺ 长亮句"," align:center")+
  block("Overlap","00:00:01.000","00:00:06.000","重叠台词"," align:center")+
  block("Late","00:00:08.000","00:00:09.000","后句"," align:end")+
  block("Giant","00:00:10.000","00:00:30.000","字".repeat(260)," align:center");

const folder=await mkdtemp(join(tmpdir(),"caption-pages-"));
try{
  const file=join(folder,"device.vtt");
  await writeFile(file,source,"utf8");
  const bytes=Buffer.from(source,"utf8");
  const track=join(folder,"track.json");
  await writeFile(track,JSON.stringify({
    film:"River",language:"km",version:"paging-accept",
    size:bytes.length,digest:createHash("sha256").update(bytes).digest("hex"),
  }),"utf8");

  const pkgPath=join(folder,"pages.json");
  const dir=join(folder,"page-files");
  const report=run("pages","--file",file,"--track",track,"--limit","110",
    "--output",pkgPath,"--dir",dir);
  assert.equal(report.schema,"caption-page-package/1");
  assert.ok(report.pages.every((p:any)=>p.bytes<=110),"所有页面不得超过站点字节限额");
  assert.ok(report.rejected.some((r:any)=>r.cue==="Giant"),"超长条目必须被拒绝");
  const giant=report.rejected.find((r:any)=>r.cue==="Giant");
  const giantByteOffset=Buffer.byteLength(source.slice(0,source.indexOf("Giant")),"utf8");
  assert.equal(giant.source.from,giantByteOffset,"拒绝记录必须标出原件字节位置");
  assert.equal(giant.rows[0].length,260,"拒绝不得修改正文");

  // 跨页的 Hold 必须由页间凭据连到同一原记录，且相邻页各自可读。
  const holdLinks=report.links.filter((l:any)=>l.shared.some((s:any)=>s.cue==="Hold"));
  assert.ok(holdLinks.length>=1,"存在 Hold 的页间凭据");
  for(const link of holdLinks){
    const entry=link.shared.find((s:any)=>s.cue==="Hold");
    assert.deepEqual(entry.roles,["primary","continuation"]);
    assert.equal(entry.pages[1],entry.pages[0]+1);
  }
  for(const page of report.pages){
    const text=await readFile(join(dir,"pages","page-"+String(page.index).padStart(4,"0")+".vtt"),"utf8");
    assert.equal(text,page.content);
    assert.match(text,/^WEBVTT\r?\n\r?\n/);
  }

  const replay=run("page-replay","--package",pkgPath,"--file",file,"--track",track);
  assert.equal(replay.verified,true);
  assert.equal(replay.records,3,"Giant 被拒绝后其余三条原记录全部可回放");
  assert.equal(replay.continuations,report.pages.reduce(
    (n:number,p:any)=>n+p.occurrences.filter((o:any)=>o.role==="continuation").length,0));
  const holdEvents=replay.order.filter((e:any)=>e.cue==="Hold");
  assert.equal(holdEvents[0].action,"start");
  assert.ok(holdEvents.slice(1).every((e:any)=>e.action==="continue"),"跨页重放只能归为续现");

  // 严格模式把存在拒绝的结果以非零状态交付，stderr 不应吞掉报告（报告在 stdout）。
  const strict=spawnSync(process.execPath,[cli,"pages","--file",file,"--track",track,
    "--limit","110","--strict","yes"],{encoding:"utf8"});
  assert.equal(strict.status,2);
  assert.equal(JSON.parse(strict.stdout).rejected[0].cue,"Giant");

  // 两条固定范围也能各自出包、落盘并整体回放。
  const rangesPath=join(folder,"ranges.json");
  const ranges=run("pages","--file",file,"--track",track,"--limit","110",
    "--ranges","0-4000,6000-12000","--output",rangesPath);
  assert.equal(ranges.schema,"caption-page-windows/1");
  const ranged=run("page-replay","--package",rangesPath);
  assert.equal(ranged.verified,true);
  if("windows" in ranged){
    assert.deepEqual(ranged.windows.map((w:any)=>w.id),["range-01","range-02"]);
    assert.ok(ranged.windows.every((w:any)=>w.replay.verified));
  }else{
    assert.fail("固定范围组包应返回分组回放结果");
  }
  console.log("换页分包、跨页凭据归账、字节限额、原件位置拒绝、目录页与顺序回放均通过："+
    report.pages.length+" 页，"+replay.records+" 条原记录，"+holdLinks.length+" 条 Hold 凭据");
}finally{
  await rm(folder,{recursive:true,force:true});
}
