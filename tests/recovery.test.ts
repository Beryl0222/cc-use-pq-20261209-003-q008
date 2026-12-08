import assert from "node:assert/strict";
import test from "node:test";
import { loadTrack,compareTracks } from "../src/assets.js";
import { release,releaseRequest } from "../src/release.js";
import { schedule,preview } from "../src/schedule.js";
import { identity,read,sample,store,temp,vtt } from "./support.js";

test("半行被截断时的诊断不让合法前缀提前取得发放资格",async()=>{
  const {draft,registry}=await sample();
  await temp(async folder=>{
    const broken=Buffer.from(draft.vtt+"NewCue\n00:18.000 --> 00:22.000\n后面\r");
    const path=await store(folder,"trunc.vtt",broken);
    const identified=identity(broken,draft.asset);
    const report=await compareTracks(path,identified,[1,7,512,8192]);
    assert.equal(report.same,true);
    assert.ok(report.observed.every(row=>row.events===3&&row.firstError?.code==="line_end"));
    const parsed=await loadTrack(path,identified,127,true);
    const request=releaseRequest(await read("release.json"));
    const choice=release(registry,parsed,request);
    assert.deepEqual(choice.published,[]);
    assert.deepEqual(choice.review.map(row=>row.reason),["incomplete","incomplete"]);
    const whole=Buffer.concat([broken,Buffer.from("\n")]);
    const complete=await loadTrack(await store(folder,"new.vtt",whole),identity(whole),1);
    assert.equal(complete.cues.length,4);
    assert.equal(complete.cues.at(-1)?.id,"NewCue");
  });
});

test("只在同一毫秒开始的两个 cue 都保留；预览的空交界不重复显示上一个",async()=>{
  const {draft,registry}=await sample();
  await temp(async folder=>{
    const path=await store(folder,"source.vtt",draft.vtt);
    const parsed=await loadTrack(path,draft.asset,13);
    const active=schedule(registry,"First",parsed);
    assert.deepEqual(preview(active,{start:104000,end:105000}).display,[]);
    assert.deepEqual(preview(active,{start:104000,end:105001}).display.map(row=>row.id),["Lantern"]);
    const doubled=vtt("WEBVTT\n\nA\n00:01.000 --> 00:02.000\n甲\n\nB\n00:01.000 --> 00:04.000\n乙\n",1);
    assert.deepEqual(doubled.cues.map(row=>row.id),["A","B"]);
  });
});
