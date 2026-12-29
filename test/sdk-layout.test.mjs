// SPDX-License-Identifier: MIT
// Generate a Unicode input with the pinned engine; verify its behavior through the actual CLI.
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtemp,readFile,rm,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {createRequire} from "node:module";
import {PdfEngine} from "wrivy-pdf-engine";
const require=createRequire(import.meta.url);

const entry=fileURLToPath(new URL("../bin/wrivy-pdf-cli.mjs",import.meta.url));
function call(root,args,input) {
  const r=spawnSync(process.execPath,[entry,...args],{cwd:root,input,encoding:"utf8",timeout:60000});
  if(r.error) throw r.error;
  assert.equal(r.status,0,r.stderr+"\n"+r.stdout);
  return r.stdout.trimEnd().split("\n").map(line=>JSON.parse(line));
}
const compact=s=>s.replace(/\s/gu,"");
test("version identifies the packaged CLI and actual installed SDK",async()=>{
  const pkg=JSON.parse(await readFile(new URL("../package.json",import.meta.url)));
  const sdk=require("wrivy-pdf-engine/package.json");
  const range=pkg.dependencies["wrivy-pdf-engine"];
  assert.match(range,/^\^\d+\.\d+\.\d+$/u);
  const [min,got]=[range.slice(1),sdk.version].map(v=>v.split(".").map(Number));
  assert.equal(got[0],min[0]);
  assert.ok(got[1]>min[1]||(got[1]===min[1]&&got[2]>=min[2]),`${sdk.version} does not satisfy ${range}`);
  const [{result}]=call(tmpdir(),["version"]);
  assert.deepEqual(result,{version:pkg.version,sdk:sdk.version,revision:pkg.wrivySdk.revision});
  assert.match(result.revision,/^[0-9a-f]{40}$/);
});
test("local agent reads and locates horizontal, RTL and vertical Unicode before and after page rotation",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"wrivy-layout-cli-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  // Original synthetic text; the input writer and CLI reader run in different processes.
  const cases=[
    ["\u6c49\u5b57 \u6a2a\u6392 ABC 123","ltr","horizontal-tb","\u6c49\u5b57"],
    ["\u05e9\u05dc\u05d5\u05dd 789 (XYZ) \u05e2\u05d5\u05dc\u05dd","rtl","horizontal-tb","XYZ"],
    ["\u65e5\u672c\u8a9eABC\u7e26\u66f8\u304d","ltr","vertical-rl","ABC"],
    ["\u4e2d\u6587XYZ\u7ad6\u6392","ltr","vertical-lr","XYZ"]
  ];
  const engine=await PdfEngine.create({fontFetch:false});
  try {
    const doc=engine.createDocument({pageCount:cases.length,pageSize:{width:520,height:700}});
    try {
      for(const [page,[text,direction,writingMode]] of cases.entries()){
        await engine.prepareText(text);
        doc.insertTextBox({page,x:40,y:40,width:400,frameHeight:400,angle:0,align:"left",direction,writingMode,nativeLayout:true,complexLayout:true,lineHeight:28,baseline:19,
          runs:[{text,style:{font:"NotoSans",size:16,color:"#000000",bold:false,italic:false}}]});
      }
      await writeFile(join(dir,"layout.pdf"),doc.save());
    } finally {doc.close();}
  } finally {engine.dispose();}
  const original=await readFile(join(dir,"layout.pdf"));
  const job=(input,steps,output)=>({version:1,input,steps,...(output?{output}:{})});
  const rotate=job("layout.pdf",[{op:"rotate",degrees:90,pages:cases.map((_,i)=>i)}],{kind:"pdf",path:"rotated.pdf"});
  assert.equal(call(dir,["run","-","--commit"],JSON.stringify(rotate))[0].result.artifact.pages,cases.length);
  for(const input of ["layout.pdf","rotated.pdf"]){
    const jobs=cases.map(([, , ,q],page)=>({...job(input,[{op:"text",pages:[page]},{op:"find",text:q,pages:[page]},{op:"inspect",page}]),id:"page-"+page}));
    const responses=call(dir,["stdio"],jobs.map(j=>JSON.stringify(j)).join("\n")+"\n");
    assert.equal(responses.length,cases.length);
    for(const [p,r] of responses.entries()){
      assert.equal(r.id,jobs[p].id);assert.equal(r.ok,true,JSON.stringify(r.error));
      const [extracted,found,inspected]=r.result.results.map(x=>x.value);
      assert.ok(compact(extracted.text).includes(compact(cases[p][0])),extracted.text);
      assert.equal(found.total,1);const [m]=found.matches;assert.equal(m.page,p);assert.ok(m.rects.length);
      for(const [x0,y0,x1,y1] of m.rects){
        assert.ok(x0>=0&&y0>=0&&x1>x0&&y1>y0&&x1<=inspected.width&&y1<=inspected.height);
      }
    }
  }
  assert.deepEqual(await readFile(join(dir,"layout.pdf")),original);
});
