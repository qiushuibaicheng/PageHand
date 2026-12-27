// Local hints are separate from permissions and shared knowledge. Store operation
// shapes, never HTTP parameters, page text, screenshots or field/expected values.
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {dirs,writeJson} from "./util.mjs";
import {failWith,pageKey,appRoute} from "./activity.mjs";
import {queryControl} from "./knowledge.mjs";
import {plan,controlInfo} from "./verify.mjs";

const hash=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0,20);
const file=s=>path.join(dirs.profile(s.cfg.profile),"experience","index.json");
const state=s=>s.experience??=load(s);
function load(s){
  try{
    const data=JSON.parse(fs.readFileSync(file(s),"utf8"));
    if(data.version===1 && Array.isArray(data.items) && data.items.length<=150 && typeof data.enabled==="boolean")return data;
  }catch(e){if(e.code==="ENOENT")return {version:1,enabled:true,items:[]};}
  throw failWith("bad-memory","本机经验文件不可读，已暂停学习，请检查 "+file(s));
}
function save(s,updates){
  const data={...state(s),...updates};
  writeJson(file(s),data);
  s.experience=data;
}
function here(s){
  const url=s.pages.get(s.active)?.page.url();
  if(!url || !pageKey(url))return null;
  const u=new URL(url);
  if(u.username || u.password || /(?:^|[/#])(?:login|sign-?in|auth|oauth|sso|reset-password)([/?#]|$)/i.test(u.pathname+u.hash))return null;
  // The exact URL is a comparison key only, including tenant query/hash values.
  return {route:hash(url),site:u.protocol==="file:"?"本地页面":u.origin};
}
const safeText=v=>typeof v==="string" && !/[\d]{3}|pass(word|code)|token|secret|cookie|验证码|口令|密码|密钥|[\da-f]{12}/i.test(v);
function topic(value){
  const clean=String(value || "").trim();
  return safeText(clean) && /^[\p{L} _-]{2,40}$/u.test(clean)?clean:"页面核对";
}
function selector(value){
  return safeText(value) && value.length<=120 &&
    /^(?:[a-zA-Z][\w-]*)?(?:[.#][\p{L}_-][\p{L}\d_-]*|\[(?:name|data-testid)=["']?[\p{L}_-][\p{L}\d_-]*["']?\])+(?:\s+(?:[a-zA-Z][\w-]*|[.#][\w-]+)(?::(?:first-child|last-child|nth-child\(\d{1,2}\)))?)*$/u.test(value);
}
const query=label=>queryControl({kind:"button",blocked:false,label});
const editable=(c,cmd)=>cmd==="fill" && ["input","textarea"].includes(c.tag) && ["text","search","number","textarea"].includes(c.type)
  || cmd==="select" && c.tag==="select" && c.type==="select-one";
function allowed(c,cmd){
  return c?.target && selector(c.target) && !c.sensitive && !c.login && !c.disabled && !c.hidden && !c.submit &&
    (editable(c,cmd) || cmd==="click" && c.tag==="button" && query(c.label));
}
function signature(c,cmd){
  return hash([cmd,c.target,c.tag,c.type,c.label]);
}
const moves=["click","fill","select","check"];
const reads=["text","count","assert"];
const single=[...moves,...reads,"wait","snap","find","diag","events","status","pages","kb","net","console"];
export function startPath(s,cmd,a){
  s.tracing=false;
  if(s.activity.paused || s.activity.demo){s.pathDraft=null;return;}
  if(!state(s).enabled)return;
  if(cmd==="memory"){
    if(a.action==="use" || a.action==="off")s.pathDraft=null;
    return;
  }
  if(cmd==="flow" && a.action==="start"){
    s.pathDraft=null;
    return;
  }
  if(["run","verify"].includes(cmd)){
    s.pathDraft={name:topic(a.goal),steps:[],revision:s.activity.revision,at:Date.now()};
    s.tracing=true;
    return;
  }
  if(!single.includes(cmd) && cmd!=="flow"){s.pathDraft=null;return;}
  if(moves.includes(cmd) && !s.pathDraft){
    s.pathDraft={name:topic(a.goal || s.activity.flow?.goal),steps:[],revision:s.activity.revision,at:Date.now()};
  }
  s.tracing=!!s.pathDraft;
}
export async function traceStep(s,cmd,a){
  const d=s.pathDraft;
  if(!s.tracing || !d || d.invalid || ["run","verify","flow"].includes(cmd))return;
  if(["open","goto"].includes(cmd) && !d.steps.length)return;
  if(cmd==="wait" && d.steps.length)d.hintOnly=true;
  if(["events","status","pages","kb","net","console","diag","find","snap","wait","shot"].includes(cmd))return;
  const origin=here(s);
  if(!origin || d.route && d.route!==origin.route || d.steps.length>=40 || Date.now()-d.at>180000 ||
    d.revision!==s.activity.revision || a.force || a.retry || a.submit || a.allowPassword || a.index){
    d.invalid=true;return;
  }
  Object.assign(d,origin);
  if(moves.includes(cmd)){
    const page=s.pages.get(s.active).page;
    const c=s.audit?.control || await controlInfo(page,a.target);
    if(!c?.target || c.login || c.sensitive || !selector(c.target) || c.type==="file" || c.submit){d.invalid=true;return;}
    if(!allowed(c,cmd))d.hintOnly=true;
    const value=cmd==="fill"?a.text:cmd==="select"?a.value:null;
    if(value && d.name.includes(value))d.name="页面核对";
    d.steps.push({cmd,target:c.target,binding:signature(c,cmd)});
  }else if(cmd==="assert"){
    const rules=a.checks || [{target:a.target,text:a.expect}];
    if(rules.some(r=>Object.values(r).some(v=>typeof v==="string" && v && d.name.includes(v))))d.name="页面核对";
    const checks=rules.map(r=>({target:r.target,test:Object.keys(r).find(k=>k!=="target")}));
    if(!checks.every(c=>selector(c.target)) || a.fresh && !selector(a.fresh))d.invalid=true;
    else d.steps.push({cmd,checks,...(a.fresh?{fresh:a.fresh}:{})});
  }else if(["text","count"].includes(cmd) && selector(a.target)){
    d.steps.push({cmd,target:a.target});
  }else d.invalid=true;
}
function summary(x){
  const {id,name,kind,site,level,uses,updated,reference,reusable}=x;
  return {id,name,kind,site,level,uses,updated,reference,reusable:!!reusable && level==="checked"};
}
function remember(s,entry){
  const items=state(s).items;
  const id=hash([entry.route,entry.kind,entry.steps,entry.reference,entry.revision]);
  const old=items.find(x=>x.id===id);
  const item={id,...entry,uses:(old?.uses || 0)+1,updated:new Date().toISOString()};
  if(item.name==="页面核对" && old?.name)item.name=old.name;
  save(s,{items:[item,...items.filter(x=>x.id!==id)].slice(0,150)});
  return summary(item);
}
function stale(s,id){
  const items=state(s).items;
  if(items.some(x=>x.id===id && x.level==="checked"))save(s,{items:items.map(x=>x.id===id?{...x,level:"review"}:x)});
}
export function endPath(s,cmd,a,r){
  const d=s.pathDraft;
  s.tracing=false;
  if(!state(s).enabled || s.activity.paused || s.activity.demo){s.pathDraft=null;return;}
  const current=here(s);
  if(cmd==="memory" && a.action==="use" && a.execute){
    const e=a.entry;
    if(!e)return;
    if(r.passed && current?.route===e.route)r.learned=remember(s,e);
    else if(r.ok===false && !["need-login","human-intervention"].includes(r.error))stale(s,e.id);
    return;
  }
  if(["open","goto","snap"].includes(cmd) || cmd==="run" && a.steps.at(-1)?.cmd==="snap" || cmd==="kb" && a.action==="search"){
    if(current && r.ok!==false){
      const hints=search(s,cmd==="kb"?a.text || a.name:"",3);
      if(hints.length)r.experience=hints;
    }
  }
  if(current && a.execute && r.ok!==false && (cmd==="task" && ["run","resume"].includes(a.action) &&
     !r.stop && !r.remaining && !r.exceptions?.length && r.verified>0 || cmd==="replay" && r.receipt?.state==="verified")){
    const reference=r.task || r.name;
    if(safeText(reference) && /^[\p{L}\d_-]{1,40}$/u.test(reference)){
      r.learned=remember(s,{...current,kind:cmd,reference,revision:r.revision,name:topic(a.goal || reference),level:"checked"});
    }
  }
  if(!d)return;
  const final=["run","verify","assert","text","count"].includes(cmd) || cmd==="flow" && a.action==="finish";
  if(final || r.ok===false || d.invalid)s.pathDraft=null;
  if(!final || d.invalid || d.route!==current?.route || d.revision!==s.activity.revision)return;
  const last=d.steps.at(-1)?.cmd;
  const inspected=cmd==="run" && a.steps.at(-1)?.cmd==="snap" || cmd==="flow" && a.action==="finish";
  if(!reads.includes(last) && !inspected)return;
  const checked=last==="assert";
  if(!checked && !d.steps.some(x=>moves.includes(x.cmd)))return;
  if(!checked && d.hintOnly && !d.steps.some(x=>x.cmd==="fill" || x.cmd==="select"))return;
  const kind="path";
  const key=hash([d.route,kind,d.steps,undefined,undefined]);
  if(r.ok===false){if(checked)stale(s,key);return;}
  if(cmd==="verify" && (!r.passed || !r.strict && (r.diagnostics.network.length || r.diagnostics.consoleErrors.length || r.diagnostics.overflow)))return;
  const reusable=checked && !d.hintOnly && d.steps.at(-2)?.cmd==="click" && d.steps.filter(x=>x.cmd==="click").length===1 && d.steps.every(x=>["fill","select","click","assert"].includes(x.cmd));
  r.learned=remember(s,{...current,name:d.name,kind,level:checked?"checked":"draft",reusable,steps:d.steps});
}
function search(s,q="",limit=10,all=false){
  const route=here(s)?.route;
  const text=String(q).toLowerCase().replace(/\s/g,"");
  return state(s).items.filter(x=>(all || x.level!=="review" && (route===x.route || !route && text)) &&
    (!text || [x.name,x.reference,x.site].filter(Boolean).some(v=>{
      const t=v.toLowerCase().replace(/\s/g,"");return t.includes(text)||text.includes(t);
    }))).sort((a,b)=>Number(b.level==="checked")-Number(a.level==="checked")).slice(0,Math.max(1,Math.min(limit,150))).map(x=>({...summary(x),samePage:route===x.route}));
}
function materialize(entry,values){
  const params=[];
  let input=0,expect=0;
  function slot(target,test){
    const kind=["visible","enabled","checked"].includes(test)?"boolean":test==="count"?"number":"string";
    const name=test==="input"?"value"+(++input):"expect"+(++expect);
    params.push({name,target,test,type:kind});
    if(!values)return "$"+name;
    if(!Object.hasOwn(values,name) || typeof values[name]!==kind)throw failWith("missing-param","请提供 "+name+"，类型为 "+kind+"。");
    return values[name];
  }
  const steps=(entry.steps || []).map(s=>{
    const {cmd,target}=s;
    if(cmd==="assert")return {cmd,...(s.fresh?{fresh:s.fresh}:{}),checks:s.checks.map(c=>({target:c.target,[c.test]:c.test==="read"?true:slot(c.target,c.test)}))};
    return ["fill","select"].includes(cmd)?{cmd,target,value:slot(target,"input")}:{cmd,target};
  });
  if(values && Object.keys(values).length!==params.length)throw failWith("bad-params","参数数量与预览不符。");
  return {steps,params};
}
export function memoryCommand(s,a){
  const db=state(s),action=a.action || "list";
  if(["on","off"].includes(action)){
    save(s,{enabled:action==="on"});
    s.pathDraft=null;
    return {enabled:state(s).enabled,folder:path.dirname(file(s))};
  }
  if(["list","search"].includes(action))return {enabled:db.enabled,folder:path.dirname(file(s)),
    total:db.items.length,items:search(s,a.name,a.limit,action==="list")};
  const e=db.items.find(x=>x.id===a.name);
  if(!e)throw failWith("not-found","没有这条本机经验，请用 memory list 核对。");
  if(action==="forget"){
    if(a.execute)save(s,{items:db.items.filter(x=>x.id!==e.id)});
    return {forgotten:!!a.execute,item:summary(e)};
  }
  if(action!=="show" && action!=="use")throw failWith("bad-action","请用 memory list、search、show、use、forget、on 或 off。");
  const preview={...summary(e),...materialize(e),samePage:here(s)?.route===e.route,preview:true,
    next:e.kind==="task"?"按原知识库任务重新预览并核对授权。":e.kind==="replay"?"按原示范重新预览。":
      summary(e).reusable?"检查用途和本页范围，按 params 提供本次参数和验收条件，再明确执行。":"仅供定位参考，重新读页面并核对。"};
  if(action==="show" || !a.execute)return preview;
  if(!db.enabled || !preview.reusable || e.kind!=="path" || !e.steps.every(x=>["assert","click","fill","select"].includes(x.cmd)))
    throw failWith("review-required","学习已关闭或经验仅供参考，请重新核对。");
  if(!preview.samePage)throw failWith("wrong-page","当前地址与经验来源不一致，未执行。");
  const {steps}=materialize(e,a.values || {});
  const ready=plan({name:e.name,steps},null,true);
  return {...ready,current:s.pages.get(s.active).page.url(),entry:e,
    recheck(i,c){
      const old=e.steps[i];
      if(!allowed(c,old.cmd) || old.binding!==signature(c,old.cmd) || c.target!==old.target)
        throw failWith("review-required","控件用途或定位已变，停止复用。");
    }};
}
