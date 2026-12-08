import { readFile,mkdtemp,writeFile,rm } from "node:fs/promises";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { manufacture } from "../src/author.js";
import { createVtt } from "../src/vtt.js";
import { Registry } from "../src/registry.js";
import { type Identity,loadTrack } from "../src/assets.js";

export const read=async (path:string)=>JSON.parse(await readFile("samples/"+path,"utf8"));
export async function sample(){
  const [definition,script]=await Promise.all([read("registry.json"),read("script.json")]);
  return {definition,script,registry:new Registry(definition),draft:manufacture(script)};
}

export function identity(bytes:Buffer,base?:Identity){
  return {film:"River",language:"km",version:"test",...base,
    size:bytes.length,digest:createHash("sha256").update(bytes).digest("hex")};
}

export function vtt(text:string|Buffer,width=65536){
  const bytes=typeof text==="string"?Buffer.from(text):text;
  const parser=createVtt();
  for(let at=0;at<bytes.length;at+=width) parser.push(bytes.subarray(at,at+width));
  return parser.finish();
}

export function cue(id:string,a:string,b:string,body:string,option=""){
  return [id,a+" --> "+b+option,body,""].join("\n")+"\n";
}

export async function temp<T>(work:(folder:string)=>Promise<T>){
  const folder=await mkdtemp(join(tmpdir(),"subtitles-"));
  try {return await work(folder);} finally {await rm(folder,{recursive:true,force:true});}
}

export async function store(folder:string,file:string,bytes:Uint8Array|string){
  const path=join(folder,file);
  await writeFile(path,bytes);
  return path;
}

export async function track(folder:string,str:string,name="theatre.vtt"){
  const bytes=Buffer.from(str);
  return loadTrack(await store(folder,name,str),identity(bytes),1);
}
