import {constants} from "node:fs";
import {open,realpath,mkdtemp,link,unlink,rmdir} from "node:fs/promises";
import {resolve,dirname,basename,relative,isAbsolute,sep,join} from "node:path";
import {createHash} from "node:crypto";
import {error} from "./contract.mjs";
export const digest=b=>createHash("sha256").update(b).digest("hex");
export const MAX_PDF=256*1024*1024,MAX_JOB=2*1024*1024;
const reasons={
  ENOENT:"File or directory not found",
  EEXIST:"Output already exists; choose a new path",
  EACCES:"Permission denied",
  EPERM:"Operation not permitted",
  ELOOP:"Symbolic links are not followed for this path",
  ENOTDIR:"A parent path is not a directory",
  EISDIR:"Path is a directory",
  ENOSPC:"No space left on device",
  EROFS:"Read-only file system"
};
// File-system errors are reported with the caller's relative path only, so
// responses never reveal absolute locations outside --root.
export function fsError(e,path){
  if(!e||typeof e.code!=="string"||!e.syscall)return e;
  return error(e.code,(reasons[e.code]??"File system error")+(path===undefined?"":": "+path));
}
function within(root,path) {
  const part=relative(root,path);
  if(part===".."||part.startsWith(".."+sep)||isAbsolute(part))throw error("OUTSIDE_ROOT","Job paths must stay inside --root");
  return path;
}
function local(root,path){
  if(isAbsolute(path)||path.includes("\0"))throw error("BAD_PATH","Expected relative local path");
  return within(root,resolve(root,path));
}
export async function readLocal(root,path,limit=MAX_PDF){
  try{
    const name=within(root,await realpath(local(root,path)));
    const file=await open(name,constants.O_RDONLY|constants.O_NONBLOCK|constants.O_NOFOLLOW);
    try{
      const stat=await file.stat();
      if(!stat.isFile()||stat.size>limit)throw error("INPUT_LIMIT","Not a regular file within size limit: "+path);
      return await file.readFile();
    }finally{await file.close();}
  }catch(e){throw fsError(e,path);}
}
export async function outTarget(root,path){
  try{
    const dest=local(root,path);
    return within(root,join(within(root,await realpath(dirname(dest))),basename(dest)));
  }catch(e){throw fsError(e,path);}
}
// An exclusive hard link publishes a fully written file, never a partial PDF.
// The temporary lives on the same filesystem inside a private (0700) folder, so
// the payload can take normal umask permissions; an existing destination always wins.
export async function commit(target,bytes,path){
  let folder,file,handle;
  try{
    folder=await mkdtemp(join(dirname(target),".wrivy-txn-"));
    file=join(folder,"payload");
    handle=await open(file,"wx",0o666);await handle.writeFile(bytes);await handle.sync();await handle.close();handle=null;
    try{await link(file,target);}
    catch(e){
      if(["EPERM","ENOTSUP","EOPNOTSUPP","ENOSYS"].includes(e.code))throw error("NO_HARD_LINKS","The output file system does not support hard links: "+path);
      throw e;
    }
  }catch(e){throw fsError(e,path);}
  finally{
    await handle?.close().catch(()=>{});
    if(file)await unlink(file).catch(()=>{});
    if(folder)await rmdir(folder).catch(()=>{});
  }
}
