#!/usr/bin/env node
import {parseArgs} from "node:util";
import {realpath} from "node:fs/promises";
import {once} from "node:events";
import {contract,protocol,sdkRevision,cliVersion,sdkVersion,validate,error} from "../lib/contract.mjs";
import {execute} from "../lib/runner.mjs";
import {MAX_JOB,readLocal,fsError} from "../lib/files.mjs";
async function send(id,result,err){
  const payload=err?{ok:false,error:{code:err.code??"PROCESSING_ERROR",message:err.message,...(err.step!==undefined?{step:err.step,op:err.op}:{})}}:{ok:true,result};
  const line=JSON.stringify({protocol,id,...payload},(_k,v)=>ArrayBuffer.isView(v)?{byteLength:v.byteLength}:v)+"\n";
  if(!process.stdout.write(line))await once(process.stdout,"drain");
}
function fromJSON(b){try{return JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(b));}catch{throw error("INVALID_JSON","Malformed UTF-8 JSON request");}}
function idOf(j){return typeof j?.id==="string"?j.id:null;}
async function one(j,mode,ctx){
  if(mode==="check"){validate(contract,j);return {schemaValid:true};}
  return execute(j,ctx);
}
async function documentInput(){
  let bytes=0;const chunks=[];for await(const b of process.stdin){bytes+=b.length;if(bytes>MAX_JOB)throw error("INPUT_LIMIT","Job exceeds 2 MiB");chunks.push(b);}return Buffer.concat(chunks);
}
async function* lines(){
  let chunks=[],n=0,long=false;
  for await(const b of process.stdin){
    let pos=0;
    while(pos<b.length){
      const end=b.indexOf(10,pos),piece=b.subarray(pos,end<0?b.length:end);n+=piece.length;
      if(n>MAX_JOB){chunks=[];long=true;}else if(!long)chunks.push(piece);
      if(end<0)break;
      if(long||n)yield long?null:Buffer.concat(chunks);
      chunks=[];n=0;long=false;pos=end+1;
    }
  }
  if(n)yield long?null:Buffer.concat(chunks);
}
const usage={
  synopsis:["wrivy-pdf-cli schema","wrivy-pdf-cli check [job.json|-]","wrivy-pdf-cli run [job.json|-] [--root DIR] [--commit]","wrivy-pdf-cli stdio [--root DIR] [--commit]","wrivy-pdf-cli info INPUT","wrivy-pdf-cli text INPUT","wrivy-pdf-cli find INPUT --query TEXT","wrivy-pdf-cli render INPUT --page 0 --out preview.png --commit"],
  defaults:"Offline. Zero-based pages. No output file is created unless --commit is present. Existing files are never overwritten.",
  exitCodes:{"0":"success (stdio: stream completed; check each response)","2":"CLI, JSON or schema error","3":"I/O, PDF, precondition or operation error"}
};
async function main(){
  const {values:f,positionals:a}=parseArgs({allowPositionals:true,strict:true,options:{
    root:{type:"string"},commit:{type:"boolean"},help:{type:"boolean",short:"h"},version:{type:"boolean",short:"v"},
    query:{type:"string"},page:{type:"string"},out:{type:"string"},scale:{type:"string"}
  }});
  const [cmd,arg,...excess]=a;
  if(f.help||(!cmd&&!f.version)||cmd==="help")return send(null,usage);
  if(f.version||cmd==="version")return send(null,{version:cliVersion,sdk:sdkVersion,revision:sdkRevision});
  if(cmd==="schema")return send(null,contract);
  if(excess.length||!["check","run","stdio","info","find","text","render"].includes(cmd))throw error("INVALID_CLI","Unknown command or extra argument. Run wrivy-pdf-cli help.");
  const allowed={check:["root"],run:["root","commit"],stdio:["root","commit"],info:["root"],find:["root","query"],text:["root"],render:["root","commit","out","page","scale"]}[cmd];
  for(const name of Object.keys(f))if(!allowed.includes(name))throw error("INVALID_CLI","Unexpected --"+name+" for "+cmd);
  const ctx={root:await realpath(f.root??".").catch(e=>{throw fsError(e,"--root");}),commit:!!f.commit,password:process.env.WRIVY_PDF_PASSWORD};
  if(cmd==="stdio"){
    if(arg)throw error("INVALID_CLI","stdio accepts requests only on stdin");
    for await(const b of lines()){
      let j;try{if(!b)throw error("INPUT_LIMIT","Job exceeds 2 MiB");j=fromJSON(b);await send(idOf(j),await one(j,"run",ctx));}catch(e){await send(idOf(j),null,e);}
    }
    return;
  }
  let job;
  if(cmd==="run"||cmd==="check")job=fromJSON(!arg||arg==="-"?await documentInput():await readLocal(ctx.root,arg,MAX_JOB));
  else{
    if(!arg)throw error("INVALID_CLI","Supply input PDF relative to --root");
    job={version:1,input:arg,steps:[]};
    if(cmd==="render"){if(!f.out)throw error("INVALID_CLI","--out is required");job.output={kind:"png",page:Number(f.page??0),scale:Number(f.scale??1),path:f.out};}
    else job.steps=[cmd==="find"?{op:"find",text:f.query}:{op:cmd}];
  }
  try{await send(idOf(job),await one(job,cmd,ctx));}catch(e){e.reqId=idOf(job);throw e;}
}
main().catch(async e=>{await send(e.reqId??null,null,e);process.exitCode=["INVALID_JOB","INVALID_CLI","INVALID_JSON"].includes(e.code)||String(e.code).startsWith("ERR_PARSE_ARGS")?2:3;});
