import assert from "node:assert/strict";
import test from "node:test";
import { readFile,readdir,writeFile } from "node:fs/promises";
import { compareVersions,ranges } from "../src/compare.js";
import { showEvidence,locate } from "../src/evidence.js";
import { delivery,verifyDeliverable,writeResult } from "../src/delivery.js";
import { libraryReview,readLibrary } from "../src/library.js";
import { schedule } from "../src/schedule.js";
import { trackIdentity,loadTrack,readConfig } from "../src/assets.js";
import { manufacture } from "../src/author.js";
import { identity,read,sample,store,temp,track,vtt } from "./support.js";

test("回查从原始字幕开始，等长篡改也不能变成已使用证明",async()=>{
  const {draft}=await sample();
  await temp(async folder=>{
    const path=await store(folder,"source.vtt",draft.vtt);
    const parsed=await loadTrack(path,draft.asset,1);
    const raw=await showEvidence(path,parsed,"Opening");
    assert.match(raw.text,/&amp;/);
    assert.equal(raw.text,Buffer.from(draft.vtt).subarray(raw.cue.original.from,raw.cue.original.to).toString());
    const found=locate(parsed,raw.cue.timing);
    assert.deepEqual(found.cues.map(row=>row.cue),["Opening"]);
    assert.deepEqual(found.cues[0].rows,[]);
    assert.throws(()=>locate(parsed,{from:-1,to:3}),/无效/);
    const changed=Buffer.from(draft.vtt);
    const i=changed.indexOf(Buffer.from("Opening"));
    changed[i]=0x58;
    await writeFile(path,changed);
    await assert.rejects(showEvidence(path,parsed,"Opening"),/摘要已变化/);
    await assert.rejects(showEvidence(path,parsed,"Wrong"),/不在/);
  });
});

test("版本比较同时保留原有坐标、内容变化和真正未变的记录",async()=>{
  const {script,draft}=await sample();
  await temp(async folder=>{
    const one=await track(folder,draft.vtt);
    const modified=structuredClone(script);
    modified.version="runTwo";
    modified.cues[0].rows=["新的歌词"];
    modified.cues[0].align="end";
    modified.cues[1].start+=100;
    modified.cues[1].id="Cam";
    const next=manufacture(modified);
    const two=await loadTrack(await store(folder,"revision.vtt",next.vtt),next.asset,6);
    const report=compareVersions(one,two,false);
    assert.deepEqual(report.counts,{added:1,removed:1,timing:0,words:1,position:1,equal:1});
    assert.deepEqual(report.result[0].labels,["position","words"]);
    assert.equal(report.result[0].before?.rows.length,2);
    assert.equal(report.result[0].after?.rows.length,1);
    assert.throws(()=>compareVersions(one,one,true),/不同版本/);
    const cover=ranges(one,2000,12000);
    assert.deepEqual(cover.holes,[{start:4000,end:5000},{start:9500,end:12000}]);
    assert.equal(cover.total,6500);
  });
});

test("生成物保持有效转义、片内时钟和签发回执",async()=>{
  const {registry,draft}=await sample();
  await temp(async folder=>{
    const parsed=await track(folder,draft.vtt);
    const show=schedule(registry,"First",parsed);
    const result=delivery(registry,parsed,show);
    const exported=vtt(result.output,1);
    assert.equal(exported.cues.length,4);
    assert.equal(result.proof.chosen[1].cue,"Lantern");
    assert.equal(result.proof.chosen[2].cue,"Lantern");
    assert.deepEqual(result.proof.chosen[1].source,result.proof.chosen[2].source);
    assert.equal(exported.cues[0].start,1000);
    assert.equal(verifyDeliverable(result,result.output,result.proof).count,4);
    assert.throws(()=>verifyDeliverable(result,result.output+" ",result.proof),/复算不符/);
    assert.throws(()=>verifyDeliverable(result,result.output,{...result.proof,language:"fr"}),/登记不符/);
    assert.throws(()=>delivery(registry,{...parsed,completed:false},show),/未读完整/);
    assert.throws(()=>delivery(registry,parsed,schedule(registry,"Second",parsed)),/待复核/);
  });
});

test("保存使用新路径，库索引仅允许同目录字幕文件和唯一版本",async()=>{
  const {registry,draft}=await sample();
  await temp(async folder=>{
    const file=await store(folder,"bundle.vtt",draft.vtt);
    const json=await store(folder,"catalog.json","{}");
    const record={name:"entry",file:"bundle.vtt",track:draft.asset};
    const manifest=readLibrary({name:"winter",entries:[record]});
    const review=await libraryReview(json,manifest,registry,1);
    assert.deepEqual(review.uncovered,["Third","Matinee"]);
    assert.deepEqual(review.rows[0].shows.map(row=>[row.show,row.status]),[["First","ready"],["Second","review"]]);
    assert.throws(()=>readLibrary({name:"lib",entries:[{...record,file:"../bundle.vtt"}]}),/同目录/);
    assert.throws(()=>readLibrary({name:"lib",entries:[record,{...record,name:"other"}]}),/版本重复/);
    assert.throws(()=>trackIdentity({...draft.asset,digest:"b".repeat(63)}),/SHA-256/);
    const save=await store(folder,"fresh","");
    await assert.rejects(writeResult(save,"attempt"),/未存在/);
    assert.equal(await readFile(save,"utf8"),"");
    const target=save+"-2";
    await writeResult(target,"{\"saved\":true}");
    assert.deepEqual(await readConfig(target),{saved:true});
    assert.equal((await readdir(folder)).filter(p=>p.endsWith(".tmp")).length,0);
    await assert.rejects(readConfig(file,4),/超出容量/);
  });
});
