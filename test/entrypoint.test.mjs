import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync,writeFileSync,readFileSync,rmSync,existsSync,symlinkSync,statSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {createHash} from "node:crypto";
import {richPdf,signedPdf,tinyPng} from "./fixtures/rich.mjs";
const cli=fileURLToPath(new URL("../bin/wrivy-pdf-cli.mjs",import.meta.url));
function fixture(t){
  const dir=mkdtempSync(join(tmpdir(),"wrivy-entrypoint-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));writeFileSync(join(dir,"rich.pdf"),richPdf());return dir;
}
function cliCall(dir,args,input){
 const env={...process.env,NO_PROXY:"*",HTTP_PROXY:"http://127.0.0.1:9",HTTPS_PROXY:"http://127.0.0.1:9"};
 const r=spawnSync(process.execPath,[cli,...args],{cwd:dir,input,env,encoding:"utf8",timeout:60000,maxBuffer:16*1024*1024});
 if(r.error)throw r.error;
 return {status:r.status,lines:r.stdout.trim().split("\n").map(line=>JSON.parse(line)),stderr:r.stderr};
}
const get=(dir,args,input,expect=0)=>{const a=cliCall(dir,args,input);assert.equal(a.status,expect,JSON.stringify(a));return a.lines[0];};
const run=(dir,j,commit=false,status=0)=>get(dir,["run","-",...(commit?["--commit"]:[])],JSON.stringify(j),status);
const plan=(steps,output,input="rich.pdf")=>({version:1,id:"test-id",input,steps,...(output?{output}: {})});
const pdf=path=>({kind:"pdf",path});
const hash=b=>createHash("sha256").update(b).digest("hex");

test("discovery, schema and machine-readable errors without opening files",t=>{
 const dir=fixture(t);
 assert.equal(get(dir,["version"]).result.sdk,"2.0.1");
 const schema=get(dir,["schema"]).result;assert.equal(schema.properties.steps.items.oneOf.length,28);
 assert.equal(get(dir,["check","-"],JSON.stringify(plan([],undefined,"missing.pdf"))).result.schemaValid,true);
 const j=plan([{op:"javascript",code:"anything"}]);const bad=get(dir,["check","-"],JSON.stringify(j),2);
 assert.equal(bad.id,"test-id");assert.equal(bad.error.code,"INVALID_JOB");
 assert.equal(get(dir,["run","-"],"{oops",2).error.code,"INVALID_JSON");
 assert.equal(get(dir,["unknown"],undefined,2).error.code,"INVALID_CLI");
 const help=get(dir,["help"]).result;assert.ok(help.synopsis.length>0&&help.synopsis.every(line=>line.startsWith("wrivy-pdf-cli ")));
 assert.match(get(dir,["unknown"],undefined,2).error.message,/Run wrivy-pdf-cli help\./);
});

test("create -> preview -> commit -> native replace -> reopen -> PNG",t=>{
 const dir=fixture(t);
 const create=JSON.parse(readFileSync(new URL("../examples/create.json",import.meta.url)));
 const edit=JSON.parse(readFileSync(new URL("../examples/change.json",import.meta.url)));
 const preview=run(dir,create).result.artifact;assert.equal(preview.written,false);assert.equal(existsSync(join(dir,"example.pdf")),false);
 const a=run(dir,create,true).result.artifact;
 assert.equal(a.pages,2);assert.equal(statSync(join(dir,"example.pdf")).mode&0o777,0o666&~process.umask());const initial=readFileSync(join(dir,"example.pdf"));assert.equal(hash(initial),a.sha256);
 assert.equal(get(dir,["info","example.pdf"]).result.inputSha256,a.sha256);
 assert.match(get(dir,["text","example.pdf"]).result.results[0].value.text,/Wrivy PDF example/u);
 assert.equal(get(dir,["find","example.pdf","--query","example"]).result.results[0].value.total,1);
 edit.ifSha256=a.sha256;assert.equal(run(dir,edit,true).result.artifact.written,true);
 assert.match(get(dir,["text","revised.pdf"]).result.results[0].value.text,/Agent PDF example/u);
 assert.equal(hash(readFileSync(join(dir,"example.pdf"))),a.sha256);
 const png=get(dir,["render","revised.pdf","--out","page.png","--page","0","--scale","0.5","--commit"]);
 const rendered=readFileSync(join(dir,"page.png"));assert.deepEqual([...rendered.subarray(0,8)],[137,80,78,71,13,10,26,10]);assert.equal(hash(rendered),png.result.artifact.sha256);
 const again=run(dir,edit,true,3).error;assert.equal(again.code,"EEXIST");assert.equal(again.message.includes(dir),false);
});
test("bundled CJK fallback font inserts and finds native text offline",t=>{
 const dir=fixture(t);const hello="\u4f60\u597d";
 const j={version:1,create:{pages:1},steps:[{op:"insertText",page:0,x:72,y:96,width:400,text:"Wrivy "+hello},{op:"assertMatches",text:hello,count:1}],output:{kind:"pdf",path:"cjk.pdf"}};
 assert.equal(run(dir,j,true).result.artifact.pages,1);
 assert.match(get(dir,["text","cjk.pdf"]).result.results[0].value.text,new RegExp("Wrivy.*"+hello,"u"));
 assert.equal(get(dir,["find","cjk.pdf","--query",hello]).result.results[0].value.total,1);
});
test("file-system errors carry relative paths only",t=>{
 const dir=fixture(t);
 const e=get(dir,["info","missing.pdf"],undefined,3).error;
 assert.equal(e.code,"ENOENT");assert.equal(e.message,"File or directory not found: missing.pdf");
 const r=get(dir,["info","rich.pdf","--root","no-such-dir"],undefined,3).error;assert.equal(r.code,"ENOENT");assert.equal(r.message.includes(dir),false);
});
test("PDF editing: forms, annotations, image, metadata, rotation and native content",t=>{
 const dir=fixture(t);writeFileSync(join(dir,"icon.png"),tinyPng());
 const changes=plan([
   {op:"replace",from:"alpha",to:"beta",expected:3},{op:"note",page:1,x:80,y:75,text:"Agent reviewed"},
   {op:"image",page:0,path:"icon.png",rect:[80,160,100,180]},{op:"fill",values:{name:"Wrivy",agree:true}},
   {op:"metadata",values:{title:"Verification"}},{op:"rotate",degrees:90,pages:[0]}
 ],pdf("out.pdf"));
 assert.equal(run(dir,changes,true).result.artifact.pages,3);
 const {results}=run(dir,plan([{op:"forms"},{op:"annotations"},{op:"info"},{op:"assertMatches",text:"alpha",count:0},{op:"inspect",page:0}],undefined,"out.pdf")).result;
 assert.match(JSON.stringify(results[0].value),/Wrivy/);assert.match(JSON.stringify(results[1].value),/Agent reviewed/);
 assert.equal(results[2].value.metadata.title,"Verification");assert.ok(results[4].value.images.length>=2);
});
test("page selection, insert and reorder yield a reopened, selected PDF",t=>{
 const dir=fixture(t);
 const j=plan([{op:"merge",path:"rich.pdf",at:0,pages:[0]},{op:"duplicate",pages:[0],at:3},{op:"deletePages",pages:[1]},{op:"blank",at:0},{op:"reorder",pages:[4,3,2,1,0]}],{kind:"extract",path:"subset.pdf",pages:[0,2]});
 const a=run(dir,j,true).result.artifact;assert.equal(a.pages,2);assert.equal(get(dir,["info","subset.pdf"]).result.results[0].value.pages,2);
});
test("stale input, incorrect match counts and invalid operations leave no output",t=>{
 const dir=fixture(t);const original=readFileSync(join(dir,"rich.pdf"));
 let j=plan([{op:"rotate",pages:[0],degrees:90},{op:"assertMatches",text:"alpha",count:4}],pdf("rollback.pdf"));
 const mismatch=run(dir,j,true,3);assert.equal(mismatch.error.code,"MATCH_COUNT");assert.equal(mismatch.error.step,1);assert.equal(mismatch.error.op,"assertMatches");
 j.ifSha256="a".repeat(64);assert.equal(run(dir,j,true,3).error.code,"STALE_INPUT");
 const badPage=plan([{op:"inspect",page:88}],pdf("rollback.pdf"));assert.equal(run(dir,badPage,true,3).error.code,"PAGE_OUT_OF_RANGE");
 assert.deepEqual(readFileSync(join(dir,"rich.pdf")),original);assert.equal(existsSync(join(dir,"rollback.pdf")),false);
});
test("path containment and signed-document edit guard",t=>{
 const dir=fixture(t);
 const elsewhere=mkdtempSync(join(tmpdir(),"wrivy-outside-"));t.after(()=>rmSync(elsewhere,{recursive:true,force:true}));
 writeFileSync(join(elsewhere,"outside.pdf"),richPdf());symlinkSync(elsewhere,join(dir,"outside"),"dir");
 assert.equal(run(dir,plan([],undefined,"outside/outside.pdf"),false,3).error.code,"OUTSIDE_ROOT");
 assert.equal(run(dir,plan([],pdf("outside/escape.pdf")),true,3).error.code,"OUTSIDE_ROOT");assert.ok(!existsSync(join(elsewhere,"escape.pdf")));
 writeFileSync(join(dir,"signed.pdf"),signedPdf());const j=plan([{op:"rotate",pages:[0],degrees:90}],pdf("unsigned.pdf"),"signed.pdf");assert.equal(run(dir,j,true,3).error.code,"SIGNED_INPUT");assert.ok(!existsSync(join(dir,"unsigned.pdf")));
});
test("one process handles mixed JSONL with preserved IDs, order and isolation",t=>{
 const dir=fixture(t);const j=plan([{op:"info"}]);const arr=[JSON.stringify({...j,id:"first"}),"{",JSON.stringify({...j,id:"third"})].join("\n");
 const {status,lines}=cliCall(dir,["stdio"],arr);assert.equal(status,0);assert.deepEqual(lines.map(x=>[x.id,x.ok]),[["first",true],[null,false],["third",true]]);assert.equal(lines[1].error.code,"INVALID_JSON");
});
test("paragraph, real rectangle redaction, form flattening, stamp, lossless optimize and PDF/A export",t=>{
 const dir=fixture(t);
 const [scan]=run(dir,plan([{op:"inspect",page:0}])).result.results;const paras=scan.value.paragraphs;
 const title=paras.find(p=>p.text.includes("Quarterly Report")),para=paras.find(p=>p.text.includes("second paragraph"));assert.ok(para&&title);
 const j=plan([{op:"paragraph",page:0,id:title.id,before:title.text,after:"Q4 Report"},{op:"assertMatches",text:"Q4 Report",count:1},
 {op:"redact",page:0,rects:[para.rect]},{op:"assertMatches",text:"second paragraph",count:0},
 {op:"flattenForms"},{op:"stamp",text:"Review",kind:"header",pages:[1]},{op:"optimize",preset:"lossless"},{op:"crop",pages:[2],rect:[0,0,500,500]},
 {op:"outline"},{op:"signatures"},{op:"validatePdfA"}],pdf("advanced.pdf"));
 assert.equal(run(dir,j,true).result.artifact.pages,3);
 const exportPlan=plan([],{kind:"pdfa",path:"archive.pdf"},"advanced.pdf");
 assert.equal(run(dir,exportPlan,true).result.artifact.report.conformance,"PDF/A-2b");
 const accepted=run(dir,plan([{op:"validatePdfA"},{op:"forms"}],undefined,"archive.pdf")).result.results;
 assert.equal(accepted[0].value.conformant,true);assert.equal(accepted[1].value.length,0);
});
test("refuses excessive output dimensions before rasterization",t=>{
 const dir=fixture(t);
 const j={version:1,create:{width:12000,height:12000},steps:[],output:{kind:"png",page:0,scale:1,path:"huge.png"}};
 assert.equal(run(dir,j,true,3).error.code,"RENDER_LIMIT");assert.ok(!existsSync(join(dir,"huge.png")));
});
