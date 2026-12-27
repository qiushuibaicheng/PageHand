import fs from "node:fs";
import path from "node:path";
import {randomUUID, createHmac} from "node:crypto";
import {dirs,ensureDir} from "./util.mjs";

const MAX=400, AGE=7*24*3600*1000;
const control={
  new:"新建标签",select:"切换标签",close:"关闭标签",back:"后退",forward:"前进",reload:"刷新",
  navigate:"从地址栏打开网页",stop:"停止加载", "record-start":"开始示范", "record-stop":"结束示范",
  "record-cancel":"取消示范","pause-task":"暂停任务","continue-task":"继续任务",takeover:"接管任务",
  "stop-task":"停止任务","batch-pause":"中断批次","batch-popup":"批次弹出新页，已中断",
  "approved-once":"同意本次网页确认",declined:"取消网页确认","window-closed":"关闭窗口",
  "file-dialog":"打开文件选择器"
};
const operations={
  open:"打开网页",goto:"前往网页",use:"切换标签",tab:"新建标签","close-page":"关闭标签",
  back:"后退",forward:"前进",reload:"刷新",click:"点击",fill:"填写",type:"输入",press:"按键",
  select:"选择",check:"更改勾选状态",scroll:"滚动",eval:"执行页面脚本",upload:"选择上传文件",
  download:"下载文件",resume:"恢复自动操作",assert:"核验页面条件"
};
const interactions={
  click:"点击",fill:"编辑",select:"选择",check:"更改勾选状态",file:"选择文件",copy:"复制",paste:"粘贴",
  cut:"剪切",drag:"拖动",drop:"放下",wheel:"滚动",shortcut:"快捷操作",submit:"提交表单"
};
function error(code,message){return Object.assign(new Error(message),{code});}
function safeNumber(n){return Number.isSafeInteger(n) && n>=0;}
function quoted(value){
  if(typeof value!=="string")return "";
  const v=value.trim().replace(/\s+/g," ");
  if(!v || v.length>36 || /[<>{}\[\]@\\/:=?#`]|[\u0000-\u001f\u202a-\u202e\u2066-\u2069]|\d{4}|[a-z\d_-]{20}|密码|口令|秘钥|密钥|令牌|验证码|身份证|手机号|私钥|银行卡|password|secret|token|otp|passwd|passcode|credit|cookie/i.test(v))return "";
  return "「"+v+"」";
}
function siteOf(u){
  return u.protocol==="file:"?"本地页面":u.href==="about:blank"?"空白页":/^https?:$/.test(u.protocol)?u.host.slice(0,64):"其他页面";
}
function humanPages(items,session){
  return [...new Set(items.filter(x=>x.session===session && x.page && x.source==="human" &&
    !["wheel","copy","resume","tab-select"].includes(x.action)).map(x=>x.page))];
}
function unavailable(page){
  return !page || page.isClosed() || page.isUsable?.()===false || !!page.navigationIssue;
}

// Only explicit context reads get a handoff. Never put it into passive deltas,
// reports, shared recordings or the on-disk journal.
function controls(pageId,snap){
  const elements=snap.elements.slice(0,12).map(e=>({
    ref:e.folded?undefined:e.ref,role:/^[a-z]{1,20}$/.test(e.role)?e.role:"clickable",
    name:quoted(e.name).slice(1,-1)||undefined,
    state:e.state,blocked:e.blocked,folded:e.folded
  }));
  return {pageId,truncated:!!(snap.truncated || snap.trimmed || snap.elements.length>elements.length),elements};
}

// A profile has one writer. Never serialize renderer payloads, command arguments,
// page text, URLs or input values. Only the summaries below cross the disk boundary.
export class Journal {
  constructor(s){
    this.s=s;
    this.file=path.join(dirs.profile(s.cfg.profile),"context","history.json");
    this.session=randomUUID().slice(0,12);
    this.salt=randomUUID();
    this.items=[];
    this.version=0;
    this.enabled=true;
    this.readers=new Map();
    if(!fs.existsSync(this.file))return;
    try{
      const stat=fs.lstatSync(this.file);
      if(!stat.isFile() || stat.size>1024*1024)throw Error();
      const saved=JSON.parse(fs.readFileSync(this.file,"utf8"));
      if(saved.schema!==1 || !safeNumber(saved.version) || typeof saved.enabled!=="boolean" ||
        !Array.isArray(saved.items) || saved.items.length>MAX ||
        !saved.items.every((item,i,arr)=>safeNumber(item.version) && item.version<=saved.version &&
          (!i || item.version>arr[i-1].version) && safeNumber(item.at) && typeof item.summary==="string"))throw Error();
      this.enabled=saved.enabled;
      this.version=saved.version;
      this.items=saved.items;
      this.prune();
      if(this.enabled) this.add("system","session",null,"浏览器已重启，标签编号重新分配，请重新核对现场");
    }catch{
      this.enabled=false;
      this.corrupt=true;
      this.warning="无法读取时间线，记录已关闭。检查本地文件，或确认清空后重新开启。";
    }
  }

  prune(){
    const cut=Date.now()-AGE;
    const old=this.items.length;
    while(this.items.length && (this.items.length>MAX || this.items[0].at<cut))this.items.shift();
    return old!==this.items.length;
  }

  save(){
    if(this.corrupt)return;
    const temp=this.file+".tmp-"+process.pid;
    try{
      ensureDir(path.dirname(this.file));
      fs.writeFileSync(temp,JSON.stringify({schema:1,enabled:this.enabled,version:this.version,items:this.items}),{mode:0o600});
      fs.renameSync(temp,this.file);
      this.warning=undefined;
    }catch{
      try{fs.unlinkSync(temp);}catch{}
      this.warning="未能持久化时间线，当前改动只在内存中。请检查目录权限或磁盘空间。";
    }
  }

  add(source,action,page,summary){
    if(!this.enabled)return;
    const item={version:++this.version,at:Date.now(),session:this.session,source,action,page:page||undefined,summary};
    this.items.push(item);
    this.prune();
    this.save();
    this.s.activity.emit("update");
    return item;
  }
  toolbar(action,page){
    if(Object.hasOwn(control,action))this.add("human",action==="select"?"tab-select":action,page,control[action]);
  }
  agent(action,page,ok,hint){
    if(!Object.hasOwn(operations,action))return;
    // A refused resume never ends the current takeover.
    this.add("agent",action==="resume" && !ok?"resume-failed":action,page, operations[action]+quoted(hint)+(ok ? (action==="assert"?"通过":"") : "（未完成，需核对）"));
  }
  navigate(page,url){
    if(!this.enabled || !page || !url || url==="about:blank")return;
    try{
      const u=new URL(url);
      const site=siteOf(u);
      // Per-process opaque reference can distinguish A -> B -> A even for SPA routes.
      const ref=createHmac("sha256",this.salt).update(url).digest("hex").slice(0,8);
      this.add("page","navigate",page,"进入 "+site+" · "+ref);
    }catch{}
  }
  signal(page,data){
    if(!this.enabled || !page || !data)return;
    const {action,state}=data;
    if(action==="feedback"){
      const label=/^页面提示(?:已(?:保存|提交|更新|删除|发送|上传)|(?:保存|提交|更新|删除|发送|上传|操作|处理|查询)成功)$/.test(data.label)?data.label:"页面出现成功提示";
      const msg=state==="success"?label+"，业务结果待核对":state==="error"?"页面出现失败提示，请核对":"";
      if(msg)this.add("page",action,page,msg);
      return;
    }
    if(!Object.hasOwn(interactions,action))return;
    const label=state==="private"?"受保护字段":quoted(data.field)||quoted(data.label);
    let summary=interactions[action]+label;
    if(action==="select"){
      const allowed=/状态|类型|优先级|级别|分类|类别|进度|排序|区域|地区|阶段|范围|region|stage|sort|status|priority|category|type/i.test(label);
      const from=allowed && quoted(data.before),to=allowed && quoted(data.after);
      summary="更改"+(label || "选项")+(to?(from?"，从"+from+"改为":"为")+to:"");
    }
    if(action==="check" && state!=="private")summary=(state==="checked"?"勾选":"取消勾选")+label;
    if(action==="shortcut" && /^(Enter|Escape|Tab|Undo|Redo|Save|Ctrl\+[ZYSFRP]|Backspace|Delete)$/i.test(state))summary+=" "+state;
    if(action==="wheel"){
      const d={up:"向上",down:"向下",left:"向左",right:"向右"};
      summary=(Object.hasOwn(d,state)?d[state]:"")+"滚动";
    }
    this.add("human",action,page,summary);
  }

  validate({since,limit,agent,ifVersion}={}){
    if((since!==undefined && !safeNumber(since)) || (ifVersion!==undefined && !safeNumber(ifVersion)) ||
       (limit!==undefined && (!safeNumber(limit) || limit<1 || limit>MAX)))
      throw error("bad-args","游标和版本须为非负整数，limit 限 1–400。");
    if(agent!==undefined && (typeof agent!=="string" || !/^[\p{L}\p{N}_-]{1,40}$/u.test(agent)))
      throw error("bad-args","Agent 名称限 1–40 个字母、汉字、数字、下划线或短横线。");
  }
  guard(version){
    if(version===undefined)return;
    this.validate({ifVersion:version});
    if(version!==this.version || !this.enabled)
      throw error("stale-context","浏览器时间线已变化或已关闭，本次未执行。先查 context、pages 和 snap。");
  }
  read({since,limit=30}={}){
    this.validate({since,limit});
    if(this.prune())this.save();
    const oldest=this.items[0]?.version??this.version+1;
    const gap=since!==undefined && (since<oldest-1 || since>this.version);
    const all=since===undefined || since>this.version ? this.items : this.items.filter(e=>e.version>since);
    const items=since===undefined ? all.slice(-limit) : all.slice(0,limit);
    const cursor=items.at(-1)?.version??this.version;
    const a=this.s.activity;
    const reviewPages=humanPages(items,this.session);
    return {reviewPages:reviewPages.length?reviewPages:undefined,enabled:this.enabled,version:this.version,cursor,oldest,session:this.session,active:this.s.active,
      paused:a.paused,revision:a.revision,gap,hasMore:cursor<this.version,
      truncated:since===undefined && all.length>items.length,warning:this.warning,items};
  }
  // The timeline can be read even during a long-running task. Inspect the DOM
  // only if the active tab is stable and no other command is using its refs.
  blocked(busy,pending){
    const {activity:a,active,pages,activeJob}=this.s;
    const page=pages.get(active)?.page;
    if(a.pendingConsent)return {state:"confirmation",next:"等待本人处理网页确认。"};
    if(a.demo)return {state:"recording",next:"正在示范，等本人结束示范后再核对。"};
    if(a.hold)return {state:"held",next:"任务暂停中，等待本人继续或接管，别另起任务。"};
    if(busy || a.running!==undefined || activeJob)return {state:"busy",next:"操作仍在进行，等结束后再读现场。"};
    if(!this.enabled)return {state:"disabled",next:"时间线已关闭，先与本人核对已做的操作。"};
    if(!active)return {state:"empty",next:"当前没有打开的标签。"};
    if(unavailable(page))return {state:"unavailable",next:"当前标签不可用，请先核对标签和加载情况。"};
    if(pending?.length || page.wc?.isLoadingMainFrame?.())return {state:"pending",next:"标签尚未同步，稍后重新读取现场。"};
  }
  handoff(result,{busy,snap,changed}={}){
    const {active,activity:a,pages}=this.s;
    if(result.paused && this.enabled){
      // Another command may already have consumed the named agent's delta.
      // Keep the pages touched during this takeover until control is returned.
      const last=this.items.findLastIndex(x=>x.action==="resume" && x.session===this.session);
      const review=humanPages(this.items.slice(last+1),this.session);
      if(review.length)result.reviewPages=review;
    }
    const ids=new Set([active,...(result.reviewPages||[]),...pages.keys()]);
    result.pages=[];
    for(const id of ids){
      if(!pages.has(id))continue;
      const {page}=pages.get(id);
      const row={id};
      if(unavailable(page))row.unavailable=true;
      else if(this.enabled){
        try{row.site=siteOf(new URL(page.url()));}catch{}
      }
      result.pages.push(row);
      if(result.pages.length===10)break;
    }
    if(pages.size>result.pages.length)result.morePages=pages.size-result.pages.length;
    const blocked=this.blocked(busy,result.pending);
    if(!blocked && !changed && snap)result.snapshot=controls(active,snap);
    const p=a.progress;
    if(blocked)result.handoff=blocked;
    else if(changed)result.handoff={state:"pending",next:"未取得稳定的当前页快照，请重新读取现场。"};
    else if(result.hasMore)result.handoff={state:"more",next:"时间线尚未读完，用 --since "+result.cursor+" 续读。"};
    else if(p?.halt==="stop" || p?.error==="confirmation-declined")
      result.handoff={state:"stopped",next:"本人已停止或拒绝确认，核对已发出的请求，勿自动重试。"};
    else if(result.gap || result.truncated || result.warning)
      result.handoff={state:"review",next:"记录可能不完整，请核对相关标签和实际回执，勿重做已生效的步骤。"};
    else if(result.paused)
      result.handoff={state:"paused",next:"核对相关标签和实际回执。仅在本人明确交还后恢复，跳过已完成步骤。",
        resume:{since:result.revision,ifVersion:result.version}};
    else result.handoff={state:"ready",next:"按当前页面继续，跳过已生效的步骤。"};
    return result;
  }
  // No option consumes another reader's cursor. Explicit --since always wins.
  delta(agent="",limit=16,since){
    const start=since??this.readers.get(agent);
    const result=this.read({since:start,limit});
    if(this.readers.size>=64 && !this.readers.has(agent))this.readers.delete(this.readers.keys().next().value);
    this.readers.set(agent,result.cursor);
    return result;
  }
  preview(agent){
    // Paused logging never supplies earlier history implicitly.
    if(!this.enabled)return {enabled:false,version:this.version,paused:this.s.activity.paused,warning:this.warning,items:[]};
    const data=this.delta(agent);
    if(!data.gap && !data.truncated && !data.hasMore && !data.warning && !data.paused && !data.items.length)
      return {version:data.version,cursor:data.cursor,items:[]};
    return data;
  }
  command(args={}){
    this.validate(args);
    const action=args.action||"list";
    if(action==="list") return args.agent?this.delta(args.agent,args.limit??30,args.since):this.read(args);
    if(action==="clear"){
      if(args.execute!==true)throw error("needs-confirm","清空时间线不可撤销，确认请加 --execute。");
      this.items=[];
      this.corrupt=false;
      this.version++;
    }else if(action==="off" || action==="on"){
      if(this.corrupt)throw error("context-damaged",this.warning);
      const enabled=action==="on";
      if(this.enabled===enabled && !this.warning)return this.read();
      if(!enabled && this.enabled)this.add("system","off",null,"已关闭时间线，人工接管保护仍然生效");
      const previous=this.enabled;
      this.enabled=enabled;
      if(enabled && !previous)this.add("system","on",null,"已重新开启时间线，关闭期间没有记录");
    }else throw error("bad-args","context 支持 list、on、off 和 clear --execute。");
    this.save();
    this.s.activity.emit("logging",this.enabled);
    this.s.activity.emit("update");
    if(this.warning)throw error("context-save-failed",this.warning);
    return this.read();
  }
}
