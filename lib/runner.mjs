import {PdfEngine} from "wrivy-pdf-engine";
import {contract,validate,error} from "./contract.mjs";
import {readLocal,outTarget,commit,digest} from "./files.mjs";
const writes=new Set(["replace","paragraph","insertText","rotate","reorder","deletePages","duplicate","blank","crop","merge","image","metadata","note","fill","flattenForms","redact","stamp","optimize"]);
const need=(ok,code,message)=>{if(!ok)throw error(code,message);};
const box=r=>{need(r[0]<r[2]&&r[1]<r[3],"BAD_RECT","Bounds require left < right, top < bottom");return r;};
const checkPage=(n,d)=>need(n<d.pageCount,"PAGE_OUT_OF_RANGE","Page "+n+" outside current document");
function summary(r){const out={};for(const k of ["changed","changedPages","pageCount","count","id","fields","removed","addedPages","linksRemoved","report","overflow","layout","substitutions"])if(r?.[k]!==undefined)out[k]=r[k];return out;}
async function act(d,s,io){
  if(s.page!==undefined)checkPage(s.page,d);
  if(s.pages&&s.op!=="merge")for(const pg of s.pages)checkPage(pg,d);
  if(s.at!==undefined)need(s.at<=d.pageCount,"PAGE_OUT_OF_RANGE","Insertion index exceeds page count");
  switch(s.op){
    case "info":return {pages:d.pageCount,sizes:d.listPageSizes(),signed:d.isSigned(),metadata:d.getMetadata()};
    case "text":return {text:d.extractText({pages:s.pages})};
    case "inspect":{
      const {width,height,paragraphs,images,links}=d.analyzePage(s.page,{fonts:false});
      return {page:s.page,width,height,paragraphs:paragraphs.map(({id,text,rect})=>({id,text,rect})),images,links};
    }
    case "find":return d.findText(s.text,{pages:s.pages,wholeWord:s.wholeWord,matchCase:s.caseSensitive,max:s.limit??50,context:24});
    case "assertMatches":{const {total}=d.findText(s.text,{pages:s.pages,matchCase:s.caseSensitive});need(total===s.count,"MATCH_COUNT","Expected "+s.count+" matches, found "+total);return {total};}
    case "replace":{
      const r=await d.replaceText(s.from,s.to,{pages:s.pages,matchCase:s.caseSensitive,expected:s.expected,refuseOverflow:true});
      need(!r.mismatch&&r.total===s.expected,"MATCH_COUNT","Expected "+s.expected+" matches, found "+r.total);
      need(!r.layoutOverflow&&!r.overflow,"TEXT_OVERFLOW","Replacement exceeds its text frame");
      need(r.count===s.expected,"REPLACE_INCOMPLETE","Not all expected matches were replaced");return summary(r);
    }
    case "paragraph":{
      const p=d.analyzePage(s.page,{fonts:false}).paragraphs.find(x=>x.id===s.id);
      need(p&&p.text===s.before,"STALE_PARAGRAPH","Paragraph no longer matches expected text");
      need(p.runs?.length,"UNSUPPORTED_PARAGRAPH","Paragraph has no editable text runs");
      const r=await d.editParagraph({...p,page:s.page,ids:[p.id],runs:[{style:p.runs[0].style,text:s.after}]},{expectText:s.before});
      need(!r.layout?.overflow,"TEXT_OVERFLOW","Paragraph edit exceeds frame");return summary(r);
    }
    case "insertText":{
      const size=s.size??12;
      const r=await d.insertTextBox({page:s.page,x:s.x,y:s.y,width:s.width,angle:0,align:"left",lineHeight:size*1.25,baseline:size*0.9,runs:[{text:s.text,style:{font:"Helvetica",size,color:"#000000",bold:false,italic:false}}]});
      need(!r.layout?.overflow,"TEXT_OVERFLOW","Inserted text exceeds frame");return summary(r);
    }
    case "rotate":return summary(d.rotatePages(s.pages,s.degrees));
    case "reorder":need(s.pages.length===d.pageCount&&new Set(s.pages).size===d.pageCount,"INVALID_ORDER","Expected a permutation of all pages");return summary(d.reorderPages(s.pages));
    case "deletePages":return summary(d.deletePages(s.pages));
    case "duplicate":return summary(d.duplicatePages(s.pages,{at:s.at}));
    case "blank":return summary(d.insertBlankPage(s.at,{width:s.width,height:s.height}));
    case "crop":return summary(d.cropPages(s.pages,box(s.rect)));
    case "merge":return summary(d.insertPagesFrom(await readLocal(io.root,s.path),{at:s.at??d.pageCount,pages:s.pages}));
    case "image":return summary(d.addImage(s.page,await readLocal(io.root,s.path),box(s.rect)));
    case "metadata":return summary(d.setMetadata(s.values));
    case "annotations":return d.listAnnotations({pages:s.pages});
    case "note":return summary(d.addAnnotation(s.page,{type:"note",at:[s.x,s.y],contents:s.text}));
    case "forms":return d.listFormFields();
    case "fill":return summary(d.setFormFieldValues(s.values));
    case "flattenForms":return summary(d.flattenForms());
    case "redact":return summary(d.redact([{page:s.page,rects:s.rects.map(box)}]));
    case "stamp":return summary(d.addStamp({text:s.text,kind:s.kind??"watermark",pages:s.pages}));
    case "optimize":return summary(d.optimize({preset:s.preset??"lossless"}));
    case "validatePdfA":return d.validatePdfA();
    case "outline":return d.getOutline();
    case "signatures":return d.listSignatures();
    default:throw error("INTERNAL","Unimplemented operation");
  }
}
export async function execute(job,context){
  validate(contract,job);
  need(!job.create||((job.create.width===undefined)===(job.create.height===undefined)),"INVALID_JOB","Specify both width and height");
  need(job.input||!job.ifSha256,"INVALID_JOB","ifSha256 only applies to an existing input");
  need(!job.steps.some(s=>writes.has(s.op))||job.output,"INVALID_JOB","Mutating jobs require an output declaration, even in preview mode");
  const target=job.output?await outTarget(context.root,job.output.path):null;
  const bytes=job.input?await readLocal(context.root,job.input):null;
  const inputSha256=bytes?digest(bytes):null;
  need(!job.ifSha256||job.ifSha256===inputSha256,"STALE_INPUT","Source SHA-256 differs; re-inspect before editing");
  const engine=await PdfEngine.create({fontFetch:false});
  let d;
  try{
    d=bytes?engine.open(bytes,{password:context.password}):engine.createDocument({pageCount:job.create.pages??1,pageSize:job.create.width?{width:job.create.width,height:job.create.height}:undefined});
    if(d.isSigned() && (job.steps.some(s=>writes.has(s.op)) || (job.output&&job.output.kind!=="png")))throw error("SIGNED_INPUT","Refusing to edit a signed document; inspect it or supply an unsigned original.");
    const results=[];
    for(const [index,s] of job.steps.entries()){
      try { results.push({op:s.op,value:await act(d,s,context)}); }
      catch(e){e.step=index;e.op=s.op;throw e;}
    }
    let artifact=null;
    if(job.output){
      const o=job.output; let b,report;
      if(o.kind==="png"){checkPage(o.page,d);const size=d.getPageSize(o.page),scale=o.scale??1;need(Math.ceil(size.width*scale)*Math.ceil(size.height*scale)<=32000000,"RENDER_LIMIT","A PNG render may not exceed 32 megapixels; lower its scale");b=d.renderPage(o.page,{scale});}
      else if(o.kind==="extract"){o.pages.forEach(p=>checkPage(p,d));b=d.extractPages(o.pages);}
      else if(o.kind==="pdfa"){const exportResult=d.saveAsPdfA({});b=exportResult.bytes;report=exportResult.report;}
      else b=d.save();
      const reopened=o.kind==="png"?null:engine.open(b);
      try{
        artifact={kind:o.kind,path:o.path,bytes:b.byteLength,sha256:digest(b),written:false,...(reopened?{pages:reopened.pageCount}:{}),...(report?{report}:{})};
        if(context.commit){await commit(target,b,o.path);artifact.written=true;}
      }finally{reopened?.close();}
    }
    return {inputSha256,results,artifact};
  }finally{try{d?.close();}finally{engine.dispose();}}
}
