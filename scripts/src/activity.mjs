import {assetURL} from "./assets.mjs";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";
import { dirs, ensureDir, safeName } from "./util.mjs";
import { classify } from "./guard.mjs";

export const failWith = (code, message) => Object.assign(new Error(message), { code });
const changes = new Set(["open","goto","tab","use","close-page","back","forward","reload",
  "click","fill","type","hover","scroll","press","check","select","eval","upload","download"]);
const playable = new Set(["click","fill","select","check"]);
// Only remap the bundled offline exercise to this installation. Never broaden site matching.
export function portableDemo(data,url) {
  const here=pageKey(assetURL("demo.html").href);
  if (pageKey(url)!==here || !/^file:\/\/\/.*\/pagehand\/(?:scripts\/tests|assets)\/demo\.html$/i.test(data.start) ||
      data.steps.some(s=>s.page!==data.start || !(s.action==="fill" && s.target==="#ticket" ||
        s.action==="click" && s.target==="#search" && s.label==="查询"))) return data;
  return {...data,start:here,originalStart:data.start===here?undefined:data.start,
    steps:data.steps.map(s=>({...s,page:here,...(s.target==="#ticket"?{field:s.field || "工单号"}:{})}))};
}
export function describeDemo(data) {
  const manual = data.steps.findIndex(s => !playable.has(s?.action) || typeof s.target!=="string" ||
    !s.target || !pageKey(s.page) || !s.tag || (s.action==="click" && (!s.label || requiresReview(s.label))) ||
    (["fill","select"].includes(s.action) && !s.param));
  const fields = data.steps.filter(s=>s?.param).map(s=>({key:s.param,label:s.field || s.target || s.param,target:s.target}));
  return {name:data.name,start:data.start,originalStart:data.originalStart,count:data.steps.length,manualAt:manual<0?undefined:manual+1,
    ready:!!data.steps.length && manual<0,fields,verify:data.verify};
}
const actions = new Set(["click","fill","select","check","manual"]);

export function pageKey(url) {
  try {
    const u = new URL(url);
    if (u.protocol === "http:" || u.protocol === "https:") return u.origin + u.pathname;
    if (u.protocol === "file:") return "file://" + u.pathname;
  } catch {}
  return "";
}

export function appRoute(url){
  try{
    const u=new URL(url);
    return /^#!?\//.test(u.hash)?u.hash.split("?")[0]:"";
  }catch{return "";}
}

// URL parameters may contain private values. Never store or reconstruct them for replay.
export function atDemoStart(data,url) {
  return !!data.start && pageKey(url)===data.start && appRoute(url)===(data.hash || "");
}

// The normal history is a bounded, in-memory list of action types. A demonstration
// is a separate, explicitly started operation. Never pass typed text to this class.
export class Activity extends EventEmitter {
  constructor(profile) {
    super();
    this.folder = path.join(dirs.profile(profile), "workflows");
    this.history = [];
    this.seq = 0;
    this.revision = 0;
    this.paused = false;
    this.denials=0;
    this.saved = this.catalog().latest;
  }

  status() {
    return { paused:this.paused, revision:this.revision, contextEnabled:this.journal?.enabled, contextVersion:this.journal?.version, contextWarning:this.journal?.warning, lastHuman:this.lastHuman,effects:this.effects!==false,
      recording:this.demo?.name, steps:this.demo?.steps.length, saved:this.saved, notice:this.notice, recent:this.recent,
      manualAt:this.demo && describeDemo(this.demo).manualAt, picking:!!this.picking,
      verify:this.demo?.verify, progress:this.progress };
  }

  log(source, action, page) {
    const event = { id:++this.seq, at:Date.now(), source, action, page };
    this.history.push(event);
    if(source==="human")this.journal?.toolbar(action,page);
    if (this.history.length > 150) this.history.shift();
    return event;
  }

  events(after = 0, limit = 30) {
    return { ...this.status(), cursor:this.seq,
      events:this.history.filter(e => e.id > after).slice(-Math.max(1, Math.min(150,limit))) };
  }

  human(action, page) {
    const last = this.history.at(-1);
    if(action==="wheel"){
      if(last?.action!=="wheel" || last.page!==page || Date.now()-last.at>=450)this.log("human",action,page);
      return;
    }
    if (["key","wheel"].includes(action) && this.paused && last?.source === "human" &&
        last.action === action && last.page === page && Date.now()-last.at < 400) return;
    const p=this.progress;
    if(p && !p.finished && !p.halt){
      p.halt=action==="stop-task"?"stop":"takeover";
      this.flow=null;
      if(p.idle){
        Object.assign(p,{finished:true,ended:Date.now(),idle:false,message:p.halt==="stop"?"已停止任务。":"已交给你操作。"});
      }
    }
    this.unhold();
    this.lastHuman = this.log("human",action,page);
    this.revision++;
    this.paused = true;
    if (!this.demo && action!=="record-start") this.notice = "";
    this.emit("interrupt");
    this.emit("update");
  }

  // Pausing waits at an action boundary. Taking over invalidates the running
  // revision and wakes every gate, so a later resume can never replay a click.
  controlTask(action,id,page){
    const p=this.progress;
    if(!p || p.finished || p.id!==id || this.paused || p.halt)return false;
    if(action==="pause"){
      if(this.hold)return false;
      this.hold={};
      this.hold.promise=new Promise(resolve=>this.hold.resolve=resolve);
      p.holding=true;
      p.held=!!p.idle;
    }else if(action==="continue"){
      if(!this.hold)return false;
      this.unhold();
    }else if(action==="takeover" || action==="stop"){
      this.human(action==="stop"?"stop-task":"takeover",page);
      return true;
    }else return false;
    this.log("human",action+"-task",page);
    this.emit("update");
    return true;
  }
  unhold(){
    if(this.hold){this.hold.resolve();this.hold=null;}
    if(this.progress){this.progress.holding=false;this.progress.held=false;}
  }
  async checkpoint(){
    this.assertFree();
    const start=Date.now();
    while(this.hold){
      if(!this.progress.held){this.progress.held=true;this.emit("update");}
      await this.hold.promise;
      this.assertFree();
    }
    return Date.now()-start;
  }
  begin() { this.running = this.revision; }
  end() { this.running = undefined; }
  assertFree() {
    if (this.paused || (this.running !== undefined && this.running !== this.revision)) {
      throw failWith("human-intervention", this.demo ? "示范录制中，自动操作已暂停。" :
        "当前由人操作。核对页面和已做的步骤后点「交给 AI」。AI 请先读 context --snap，明确交还后再按提示 resume，不会重跑。");
    }
  }
  guard(cmd,args,page) {
    if (changes.has(cmd) || (cmd === "login" && args.action === "open")) {
      this.assertFree();
      this.log("agent",cmd,page);
    }
  }
  resume(revision) {
    if (this.demo) throw failWith("recording","请先点「完成」。");
    if (revision != null && revision !== this.revision) throw failWith("stale-state","人工操作又有变化，请重新查看页面。");
    this.paused = false;
    this.notice = "";
    this.emit("update");
    return this.status();
  }

  file(name) {
    if (!name || safeName(name) !== name || !/^[\p{L}\p{N}_-]{1,40}$/u.test(name) ||
        /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name)) throw failWith("bad-name","名称限 1–40 个字母、汉字、数字、下划线或短横线。");
    return path.join(this.folder,name + ".json");
  }
  setProgress(progress) {
    const before=this.progress;
    this.progress = progress;
    if(progress){
      if(before?.id===progress.id && before?.halt)progress.halt=before.halt;
      if(progress.finished)this.unhold();
      else if(this.hold){progress.holding=true;progress.held=!!before?.held || !!progress.idle;}
    }
    this.emit("update");
  }
  load(name) {
    const file = this.file(name);
    if (!fs.existsSync(file)) throw failWith("no-recording","找不到这份示范，请打开「更多 → 我的示范」或用 record list 选择当前身份下的记录。");
    try {
      if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > 1024*1024) throw Error();
      const data = JSON.parse(fs.readFileSync(file,"utf8"));
      if (data.version!==1 || !Array.isArray(data.steps) || data.steps.length>200 ||
          !pageKey(data.start) || data.steps.some(s=>!actions.has(s?.action))) throw Error();
      return {...data,name};
    } catch { throw failWith("bad-recording","无法读取示范。请检查文件或从「更多 → 我的示范」选择其他记录。"); }
  }
  catalog() {
    const items=[];
    if (fs.existsSync(this.folder)) {
      for (const file of fs.readdirSync(this.folder)) {
        if (!file.endsWith(".json")) continue;
        const name=file.slice(0,-5);
        try {
          const data=this.load(name);
          items.push({...describeDemo(data),updated:fs.statSync(this.file(name)).mtimeMs,
            title:data.title || data.steps.find(s=>s.label)?.label || name});
        } catch { items.push({name,ready:false,invalid:true,updated:0}); }
      }
    }
    items.sort((a,b)=>b.updated-a.updated || b.name.localeCompare(a.name));
    return {folder:this.folder,names:items.map(d=>d.name),items,latest:items.find(d=>d.ready)?.name};
  }
  read(name) {
    if (!name) {
      const list=this.catalog();
      name=list.latest;
      if (!name) throw failWith("no-recording","当前身份没有可直接回放的示范。打开「更多 → 我的示范」查看或重新录制。");
    }
    return this.load(name);
  }
  save(data) {
    const file=this.file(data.name);
    ensureDir(this.folder);
    try { fs.writeFileSync(file,JSON.stringify(data,null,2),{flag:"wx",mode:0o600}); }
    catch(e){ throw failWith(e.code==="EEXIST"?"exists":"save-failed",e.code==="EEXIST"?"名称已存在，请换个名称。":"未能保存，请检查文件夹写入权限和磁盘空间。"); }
    const info=describeDemo(data);
    if (info.ready) this.saved=data.name;
    this.recent=data.name;
    this.notice="已保存 "+info.count+" 步"+(info.ready?" · "+data.name:" · 第 "+info.manualAt+" 步待处理");
    return file;
  }
  record(action, name, page, options={}) {
    if (action==="list") return this.catalog();
    if (action==="show") return !name && this.demo ? this.demo : this.read(name);
    if (action==="status") return this.status();
    if (action==="trim") {
      if (this.demo) throw failWith("recording","请先结束正在进行的录制。");
      const data=this.read(name);
      const at=describeDemo(data).manualAt;
      if (!at || at<=1) throw failWith("no-prefix","没有可单独保留的前段，请重新示范。");
      const copy={...data,name:options.to || "clip-"+Date.now(),steps:data.steps.slice(0,at-1)};
      delete copy.verify;
      const file=this.save(copy);
      this.emit("update");
      return {...describeDemo(copy),file};
    }
    if (action === "start") {
      if (this.demo) throw failWith("recording","已有示范正在录制。");
      name ||= "demo-" + Date.now();
      if (fs.existsSync(this.file(name))) throw failWith("exists","已存在同名流程，请换个名称。");
      const start = pageKey(page?.url());
      if (!start) throw failWith("no-page","先在标签页打开待演示的页面。");
      const hash=appRoute(page.url());
      this.demo = { version:1, name, start, ...(hash?{hash}:{}), steps:[] };
      this.progress=undefined;
      this.picking=false;
      this.demoPage = page;
      this.notice = "";
      this.human("record-start",page.id);
      this.emit("record",true);
      return this.status();
    }
    if (!this.demo) throw failWith("not-recording","请先在要示范的页面点「教 AI」。");
    const data = this.demo;
    this.picking=false;
    this.notice="";
    if (action==="undo") {
      if (!data.steps.length) throw failWith("no-step","还没有可撤销的操作。");
      data.steps.pop();
      this.notice="已撤销末步，网页操作不会回滚";
    } else if (action==="pick") {
      this.picking=true;
      this.notice="请点击结果区域";
    } else if (action==="verify") {
      if (name && typeof name==="string" && name.length<=250) data.verify=name;
      else delete data.verify;
      this.notice=data.verify?"已选核验区域":"已取消选择";
    } else if (action==="stop" || action==="cancel") {
      let file;
      const empty=action==="stop" && !data.steps.length;
      if (action==="stop" && !empty) {
        if (name) this.file(name);
        file=this.save({...data,name:name || data.name});
      } else this.notice=empty?"未录到动作 · 点此重录":"已取消录制";
      this.journal?.toolbar("record-"+action,this.demoPage?.id);
      this.demo=this.demoPage=null;
      this.emit("record",false);
      this.emit("update");
      return {...this.status(),file,count:data.steps.length,empty,stored:!!file,manualAt:describeDemo(data).manualAt};
    } else throw failWith("bad-action","支持 start、undo、verify、stop、cancel、list、show、trim 和 status。");
    this.emit("record",true);
    this.emit("update");
    return this.status();
  }
  append(page, candidate) {
    if (!this.demo || !candidate || !actions.has(candidate.action)) return;
    this.notice="";
    const { steps,start } = this.demo;
    const last = steps.at(-1);
    let step;
    const key = pageKey(page?.url());
    const manual = reason => ({action:"manual",reason});
    if (page !== this.demoPage || !key || appRoute(page?.url())!==(this.demo.hash || "") || new URL(key).origin !== new URL(start).origin) {
      step = manual("切换页面或站点，请人工核对");
    } else if (candidate.action === "manual" || !candidate.target) {
      step = manual("敏感字段、文件、快捷键或复杂控件，需人工处理");
    } else {
      const {action,target,tag,type,label} = candidate;
      if (typeof target !== "string" || target.length>250 || typeof tag !== "string") return;
      step = { action, page:key, target, tag, type };
      if (action === "click") {
        step.label = String(label || "").slice(0,70);
        if (requiresReview(step.label) || candidate.submit) step = manual("提交或高风险操作，需人工核对");
      } else if (action === "check") step.checked = !!candidate.checked;
      else {
        if (last?.action === action && last.target === target && last.page === key) return;
        step.field = String(candidate.field || target).trim().slice(0,60);
        step.param = "value" + (1+steps.filter(s=>s.param).length);
      }
    }
    if (step.action === "manual" && last?.reason === step.reason) return;
    if (steps.length >= 199) {
      if (steps.length === 199) steps.push(manual("达到录制长度上限，请分段录制"));
    } else steps.push(step);
    const at=describeDemo(this.demo).manualAt;
    if (at) this.notice="第 "+at+" 步需人工 · 查看";
    this.emit("update");
  }
}

export function requiresReview(label) {
  return !!classify({name:label}) || /确认|提交|办理|同意|授权|审批|通过|拒绝|发送|保存|上传|下载|导出|登录|点赞|关注|submit|confirm|approve|upload|download|save|send|login|export|authorize/i.test(label);
}
