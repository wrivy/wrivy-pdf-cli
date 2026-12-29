// The same restricted JSON-Schema vocabulary drives both discovery and validation.
export const protocol="wrivy.pdf/1";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
const pkg=require("../package.json");
export const cliVersion=pkg.version, sdkRevision=pkg.wrivySdk.revision;
export const sdkVersion=require("wrivy-pdf-engine/package.json").version;
const obj=(props,required=Object.keys(props))=>({type:"object",properties:props,required,additionalProperties:false});
const str={type:"string"}, nonempty={type:"string",minLength:1}, bool={type:"boolean"};
const int=(lo=0,hi=1000000)=>({type:"integer",minimum:lo,maximum:hi});
const num=(lo=-1e7,hi=1e7)=>({type:"number",minimum:lo,maximum:hi});
const array=(items,minItems=1,maxItems=10000)=>({type:"array",items,minItems,maxItems});
const choice=(...values)=>({enum:values});
const pos=int(), pages=array(pos), rect=array(num(),4,4);
const fields=(type)=>({type:"object",additionalProperties:type});
const fieldValues=fields({oneOf:[str,bool,{type:"null"},array(str,0,1000)]});
function variant(k,name,description,props={},required=[]){return {description,...obj({[k]:{const:name},...props},[k,...required])};}
const op=(name,description,props,required)=>variant("op",name,description,props,required);
export const steps=[
  op("info","Page count, dimensions, metadata, signature status."),
  op("text","Extract searchable text (not OCR).",{pages}),
  op("inspect","Paragraph IDs, text, bounds, images and links.",{page:pos},["page"]),
  op("find","Find literal text and geometry.",{text:nonempty,pages,caseSensitive:bool,wholeWord:bool,limit:int(1,1000)},["text"]),
  op("assertMatches","Abort if exact number of literal matches differs.",{text:nonempty,count:int(),pages,caseSensitive:bool},["text","count"]),
  op("replace","Native content replacement. Exact expected count required. Reject overflow.",{from:nonempty,to:str,expected:int(1),pages,caseSensitive:bool},["from","to","expected"]),
  op("paragraph","Replace one paragraph, guarding against stale text.",{page:pos,id:pos,before:str,after:str},["page","id","before","after"]),
  op("insertText","Place native text at an explicit position in PDF points.",{page:pos,text:nonempty,x:num(),y:num(),width:num(1),size:num(1,500)},["page","text","x","y","width"]),
  op("rotate","Rotate pages clockwise.",{pages,degrees:choice(90,180,270)},["pages","degrees"]),
  op("reorder","Supply a permutation of all current pages.",{pages},["pages"]),
  op("deletePages","Remove selected pages.",{pages},["pages"]),
  op("duplicate","Insert copies of selected pages.",{pages,at:pos},["pages","at"]),
  op("blank","Insert a blank page.",{at:pos,width:num(1,14400),height:num(1,14400)},["at"]),
  op("crop","Crop selected pages to a display-space rectangle.",{pages,rect},["pages","rect"]),
  op("merge","Insert pages from another local PDF.",{path:nonempty,at:pos,pages},["path"]),
  op("image","Insert a local PNG/JPEG.",{page:pos,path:nonempty,rect},["page","path","rect"]),
  op("metadata","Set PDF metadata.",{values:fields(str)},["values"]),
  op("annotations","List annotations.",{pages}),
  op("note","Add an anchored PDF note.",{page:pos,text:nonempty,x:num(),y:num()},["page","text","x","y"]),
  op("forms","List PDF form fields."),
  op("fill","Set form field values by name.",{values:fieldValues},["values"]),
  op("flattenForms","Flatten form appearances into page content."),
  op("redact","Remove page content in rectangles. Not a whole-document privacy audit.",{page:pos,rects:array(rect)},["page","rects"]),
  op("stamp","Apply a text watermark or running header.",{text:nonempty,kind:choice("watermark","header"),pages},["text"]),
  op("optimize","Optimize the PDF; defaults to lossless.",{preset:choice("lossless","default")}),
  op("validatePdfA","Run the SDK PDF/A checks (not independent certification)."),
  op("outline","Read outline/bookmarks."),
  op("signatures","Read SDK signature information.")
];
const output={oneOf:[
  variant("kind","pdf","Save PDF.",{path:nonempty},["path"]),
  variant("kind","png","Render one page.",{path:nonempty,page:pos,scale:num(0.1,4)},["path","page"]),
  variant("kind","extract","Export selected pages.",{path:nonempty,pages},["path","pages"]),
  variant("kind","pdfa","Export PDF/A-2b and report.",{path:nonempty},["path"])
]};
export const contract={
  $schema:"https://json-schema.org/draft/2020-12/schema",
  title:"Wrivy PDF agent job v1",description:"Exactly one source: input or create. Page indices start at zero. Paths are relative to runner --root.",
  ...obj({
    version:{const:1},id:nonempty,input:nonempty,create:obj({pages:int(1,1000),width:num(1,14400),height:num(1,14400)},[]),
    ifSha256:{type:"string",pattern:"^[a-f0-9]{64}$"},steps:array({oneOf:steps},0,256),output
  },["version","steps"]),
  oneOf:[{required:["input"]},{required:["create"]}]
};
export function error(code,message){return Object.assign(new Error(message),{code});}
function guard(ok,path,why){if(!ok)throw error("INVALID_JOB",path+": "+why);}
export function validate(s,v,path="$"){
  if(s.const!==undefined)guard(v===s.const,path,"expected "+JSON.stringify(s.const));
  if(s.enum)guard(s.enum.includes(v),path,"expected one of "+s.enum.join(", "));
  if(s.oneOf){
    let variants=s.oneOf;
    const discriminator=["op","kind"].find(key=>variants.every(x=>x.properties?.[key]?.const!==undefined));
    if(discriminator){
      const selected=variants.find(x=>x.properties[discriminator].const===v?.[discriminator]);
      guard(selected,path,"unknown "+discriminator);validate(selected,v,path);
    }else{
      const matches=variants.filter(x=>{try{validate(x,v,path);return true;}catch{return false;}});
      guard(matches.length===1,path,"expected exactly one permitted alternative");
    }
  }
  if(s.required)for(const k of s.required)guard(v!==null&&typeof v==="object"&&Object.hasOwn(v,k),path,"missing "+k);
  if(!s.type)return;
  switch(s.type){
    case "object":
      guard(v!==null&&typeof v==="object"&&!Array.isArray(v),path,"expected object");
      for(const [k,val] of Object.entries(v)){
        const sub=s.properties&&Object.hasOwn(s.properties,k)?s.properties[k]:s.additionalProperties;
        guard(sub&&typeof sub==="object"&&!["__proto__","constructor","prototype"].includes(k),path,"unexpected key "+k);
        validate(sub,val,path+"."+k);
      }break;
    case "array":
      guard(Array.isArray(v)&&v.length>=s.minItems&&v.length<=s.maxItems,path,"invalid array length");
      v.forEach((x,i)=>validate(s.items,x,path+"["+i+"]"));break;
    case "string":guard(typeof v==="string"&&v.length>=(s.minLength??0)&&(!s.pattern||new RegExp(s.pattern).test(v)),path,"invalid string");break;
    case "number":case "integer":guard(Number.isFinite(v)&&(s.type!=="integer"||Number.isSafeInteger(v))&&v>=s.minimum&&v<=s.maximum,path,"invalid number");break;
    case "boolean":guard(typeof v==="boolean",path,"expected boolean");break;
    case "null":guard(v===null,path,"expected null");break;
    default:throw error("INTERNAL","unhandled schema type");
  }
}
