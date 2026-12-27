import { withIntent } from "./observe.mjs";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { home } from "./util.mjs";
import { failWith } from "./activity.mjs";
import { startWatch,finishWatch,stopWatch,failureSignal,hints } from "./outcome.mjs";
import { resolveTarget } from "./session.mjs";

function waitForTransfer(page, timeout, install, trigger) {
  const {wc,s} = page;
  const activity = s.activity;
  activity.assertFree();
  return new Promise((resolve,reject) => {
    let done = false, cleanup, timer;
    const finish = (error,result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      activity.off("interrupt",interrupt);
      wc.removeListener("destroyed",closed);
      cleanup?.(error);
      if (error) reject(error);
      else resolve(result);
    };
    const interrupt = () => finish(failWith("human-intervention","人工接管，文件操作停止。请检查页面与本地文件。"));
    const closed = () => finish(failWith("page-closed","文件操作所在标签已关闭。"));
    timer = setTimeout(() => finish(failWith("file-timeout","文件操作超时。请核对页面及文件状态后再操作。")),timeout);
    activity.once("interrupt",interrupt);
    wc.once("destroyed",closed);
    try {
      cleanup = install(finish);
      Promise.resolve(trigger()).catch(finish);
    } catch (e) { finish(e); }
  });
}

async function setFiles(page,backendNodeId,files,args) {
  const dbg = page.wc.debugger;
  if (!backendNodeId) throw failWith("not-file-input","该选择器没有对应的 HTML 文件输入框。");
  const {node} = await dbg.sendCommand("DOM.describeNode",{backendNodeId});
  const attrs = new Map();
  for (let i=0; i<node.attributes?.length; i+=2) attrs.set(node.attributes[i],node.attributes[i+1]);
  if (node.localName !== "input" || attrs.get("type")?.toLowerCase() !== "file" ||
      attrs.has("disabled") || attrs.has("webkitdirectory")) {
    throw failWith("not-file-input","只支持可用的普通文件输入框，不支持文件夹选择。");
  }
  if (files.length > 1 && !attrs.has("multiple")) throw failWith("single-file","该输入框只接受一个文件。");
  const key=JSON.stringify(files);
  const names=files.map(f=>path.basename(f));
  const before=page.lastSelection;
  const repeated=before?.id===backendNodeId && before.key===key;
  if(repeated && !args.retry) throw failWith("already-selected","此控件刚选过同一文件，本次未重传。先查接收回执，确定要再次交付时加 --retry。");
  const watch=await startWatch(page,args);
  try {
    page.s.activity.assertFree();
    if(repeated){
      const {object}=await dbg.sendCommand("DOM.resolveNode",{backendNodeId});
      try {
        await dbg.sendCommand("Runtime.callFunctionOn",{objectId:object.objectId,functionDeclaration:"function(){this.value=''}"});
      } finally { await dbg.sendCommand("Runtime.releaseObject",{objectId:object.objectId}).catch(()=>{}); }
    }
    page.s.activity.assertFree();
    await withIntent(page,{kind:"file"},()=>dbg.sendCommand("DOM.setFileInputFiles",{backendNodeId,files}));
    page.lastSelection={id:backendNodeId,key};
    page.s.activity.setProgress({...page.s.activity.progress,message:"文件已选，正在核对接收状态",selected:true});
    const outcome=await finishWatch(page,watch,{upload:true});
    return {selected:files.length,names,...outcome};
  } finally {await stopWatch(page);}
}

export async function upload(page, args, click) {
  if (!args.files?.length) throw failWith("bad-args","请指定文件路径。");
  const files = args.files.map(file => {
    if (!path.isAbsolute(file) || !fs.statSync(file,{throwIfNoEntry:false})?.isFile()) {
      throw failWith("missing-file","指定的上传文件不存在或不是普通文件。");
    }
    if(!args.allowEmpty && fs.statSync(file).size===0) throw failWith("empty-file","文件 "+path.basename(file)+" 为空，未交付。确实要上传空文件时加 --allow-empty。");
    try {fs.accessSync(file,fs.constants.R_OK);} catch {throw failWith("file-permission","无法读取文件，请检查本机读取权限。");}
    return fs.realpathSync(file);
  });
  const dbg = page.wc.debugger;
  if (!dbg.isAttached()) throw failWith("no-debugger","当前标签无法连接浏览器内核，请关闭开发者工具后再试。");
  const target = resolveTarget(page,args.target);
  if (target.frame) throw failWith("unsupported-frame","请在主页面选择上传控件。子框架内的上传请手动处理。");
  const count = await page.locator(target.sel).count();
  if (!count || (count>1 && args.index == null)) throw failWith("ambiguous","上传目标必须唯一，请用最新的编号或 --index。");
  const index = args.index ?? 0;
  const {result} = await dbg.sendCommand("Runtime.evaluate",{
    expression:"window.__phList("+JSON.stringify(target.sel)+")["+Number(index)+"]",
    objectGroup:"ph-upload"
  });
  if (result.subtype !== "node") throw failWith("not-found","上传目标已变化，请重新 snap。");
  try {
    const {node} = await dbg.sendCommand("DOM.describeNode",{objectId:result.objectId});
    if (node.localName === "input") {
      const i = node.attributes.findIndex((v,n)=>n%2===0 && v==="type");
      if (i>=0 && node.attributes[i+1]?.toLowerCase()==="file") return await setFiles(page,node.backendNodeId,files,args);
    }
  } finally {
    await dbg.sendCommand("Runtime.releaseObjectGroup",{objectGroup:"ph-upload"}).catch(()=>{});
  }

  // A custom button can create a hidden input only after it has been clicked.
  // Intercept the chooser just for this action. Never attach to another tab.
  const {frameTree} = await dbg.sendCommand("Page.getFrameTree");
  await dbg.sendCommand("Page.setInterceptFileChooserDialog",{enabled:true});
  try {
    const nodeId = await waitForTransfer(page,args.timeout || 10000,finish=>{
      const handler = (_,method,params) => {
        if (method !== "Page.fileChooserOpened") return;
        if (params.frameId !== frameTree.frame.id) return finish(failWith("wrong-frame","其他框架打开了选择器，未交付文件。"));
        finish(null,params.backendNodeId);
      };
      dbg.on("message",handler);
      return () => dbg.removeListener("message",handler);
    },click);
    return await setFiles(page,nodeId,files,args);
  } finally {
    if (dbg.isAttached()) await dbg.sendCommand("Page.setInterceptFileChooserDialog",{enabled:false});
  }
}

function suggestedName(name) {
  const cleaned = path.basename(String(name || "")).replace(/[\x00-\x1f<>:"/\\|?*]/g,"_").replace(/[ .]+$/,"").slice(0,150);
  return !cleaned || /^(con|prn|nul|aux|com\d|lpt\d)(\.|$)/i.test(cleaned) ? "download.bin" : cleaned;
}

export async function download(page,args,click) {
  const {wc} = page;
  if (args.out && args.dir) throw failWith("bad-args","--out 与 --dir 只能选一个。");
  const folder = args.out ? path.dirname(args.out) : args.dir || path.join(home(),"downloads");
  const key=JSON.stringify([wc.getURL(),args.target,args.index || 0,folder]);
  const known=args.out || (!args.retry && page.lastDownloads?.get(key));
  if (known && fs.existsSync(known)) throw failWith("exists","已有 "+path.basename(known)+"，未请求下载。请用 --out 指定新文件名。");
  if (fs.existsSync(folder) && !fs.statSync(folder).isDirectory()) throw failWith("not-folder","选中的是文件，请用 --dir 选择文件夹，或用 --out 指定新文件名。");
  try {fs.mkdirSync(folder,{recursive:true});fs.accessSync(folder,fs.constants.W_OK);}
  catch {throw failWith("folder-permission","无法创建或写入下载文件夹，请检查路径和写入权限。");}
  const seq=page.requestIndex;
  const session = wc.session;
  const temp = path.join(folder, ".ph-" + randomUUID() + ".part");
  return waitForTransfer(page,args.timeout || 60000,finish => {
    let item;
    const check=setInterval(()=>{
      if(item)return;
      const issue=failureSignal(page.traffic.filter(r=>r.seq>seq));
      if(issue) finish(failWith("download-"+issue,hints[issue]));
    },50);
    const receive = (event, candidate, source) => {
      if (source !== wc || item) return;
      item = candidate;
      const dest = args.out || path.join(folder,suggestedName(item.getFilename()));
      if (!args.out) {
        page.lastDownloads ||= new Map();
        if(page.lastDownloads.size>=50)page.lastDownloads.delete(page.lastDownloads.keys().next().value);
        page.lastDownloads.set(key,dest);
      }
      if (fs.existsSync(dest)) {
        event.preventDefault();
        item = null;
        finish(failWith("exists","同名文件已存在，已阻止覆盖。请改用 --out。"));
        return;
      }
      try {
        item.setSavePath(temp);
        item.once("done",(_,state) => {
          if (!item) { fs.unlink(temp,()=>{}); return; }
          item = null;
          try {
            if (state !== "completed") throw failWith("download-failed","下载未完成，状态为 " + state);
            const bytes = fs.statSync(temp).size;
            // A same-volume hard link publishes the completed file atomically
            // without copying large downloads. FAT/network shares may require a copy.
            try { fs.linkSync(temp,dest); }
            catch (e) {
              if (e.code === "EEXIST") throw failWith("exists","下载过程中出现同名文件，已阻止覆盖。");
              fs.copyFileSync(temp,dest,fs.constants.COPYFILE_EXCL);
            }
            finish(null,{path:dest,bytes,state,requested:true,requests:page.requestIndex-seq});
          } catch (err) { finish(err); }
          finally { fs.unlink(temp,()=>{}); }
        });
      } catch (e) { event.preventDefault(); item = null; finish(e); }
    };
    session.on("will-download",receive);
    return () => {
      clearInterval(check);
      session.off("will-download",receive);
      if (item) {
        const pending = item;
        item = null;
        try { pending.cancel(); } catch {}
      }
    };
  },click);
}
