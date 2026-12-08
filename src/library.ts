import { dirname,resolve } from "node:path";
import { demand } from "./line.js";
import { object,id,type Registry } from "./registry.js";
import { loadTrack,trackIdentity,type Identity } from "./assets.js";
import { quality } from "./quality.js";
import { schedule } from "./schedule.js";

interface Entry {
  name:string;
  file:string;
  track:Identity;
}

function plainFile(value:unknown,index:number){
  demand(typeof value==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,121}\.vtt$/.test(value),
    "library_file",index,0,"字幕材料必须是清单同目录内的 .vtt 文件名");
  return value;
}

export function readLibrary(value:unknown){
  const root=object(value,["name","entries"],"library");
  demand(Array.isArray(root.entries)&&root.entries.length>=1&&root.entries.length<=64,
    "library",0,0,"字幕清单需登记一到六十四份原件");
  const entries=root.entries.map((input,index):Entry=>{
    const row=object(input,["name","file","track"],"library_entry",index);
    return {name:id(row.name,"entry"),file:plainFile(row.file,index),track:trackIdentity(row.track)};
  });
  demand(new Set(entries.map(row=>row.name)).size===entries.length,"library",0,0,"字幕库名称重复");
  demand(new Set(entries.map(row=>[row.track.film,row.track.language,row.track.version].join("/"))).size===entries.length,
    "library",0,0,"同一影片、语种及版本重复登记");
  return {name:id(root.name,"library"),entries};
}

export async function libraryReview(path:string,library:ReturnType<typeof readLibrary>,registry:Registry,chunk:number){
  const rows=[];
  const seen=new Set<string>();
  const scheduled=registry.entries();
  let bytes=0;
  for(const entry of library.entries){
    bytes+=entry.track.size;
    demand(bytes<=96*1024*1024,"library_size",0,0,"字幕库超出本次可读容量");
    const parsed=await loadTrack(resolve(dirname(path),entry.file),entry.track,chunk,true);
    const shows=[];
    for(const show of scheduled){
      if(show.film!==parsed.film||show.language!==parsed.language) continue;
      seen.add(show.id);
      if(!parsed.completed){
        shows.push({show:show.id,status:"material_error",failures:0});
        continue;
      }
      const report=quality(schedule(registry,show.id,parsed));
      shows.push({show:show.id,status:report.ready?"ready":"review",failures:report.violations.length});
    }
    rows.push({name:entry.name,file:entry.file,track:entry.track,records:parsed.cues.length,fault:parsed.fault,shows});
  }
  const uncovered=scheduled.filter(show=>!seen.has(show.id)).map(show=>show.id);
  return {library:library.name,bytes,registry:registry.digest,rows,uncovered};
}
