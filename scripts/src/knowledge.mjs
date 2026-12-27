import {assetURL} from "./assets.mjs";
import fs from "node:fs";
import path from "node:path";
import {createHash} from "node:crypto";
import {dirs,ensureDir} from "./util.mjs";
import {failWith,requiresReview,pageKey} from "./activity.mjs";

// The shared format is declarative. No executable text, file operations, credentials,
// RPC options or site navigation are interpreted from a knowledge file.
export const schema="pagehand.knowledge/1";
export const bundled=["team","demo"];
export function routeOf(address) {
  for (const key of bundled) if (pageKey(address)===pageKey(assetURL(key+".html"))) return "sample:"+key;
  const u=new URL(address);
  if (!["http:","https:"].includes(u.protocol) || u.username || u.password) throw failWith("site","知识库仅支持 HTTP、HTTPS 业务网页与本版随包练习页。");
  const route=/^#!?\//.test(u.hash)?u.hash.split("?")[0]:"";
  return u.origin+u.pathname+route;
}
export function check(ok,message,code="bad-template") {
  if(!ok)throw failWith(code,message);
}
export function validName(name) {
  check(typeof name==="string" && /^[\p{L}\p{N}_-]{1,40}$/u.test(name) && !/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(name),"请使用 1–40 个汉字、字母、数字、下划线或短横线命名。","bad-name");
  return name;
}
function text(v,max=72){
  check(typeof v==="string" && v.trim() && v.length<=max && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(v),"名称、标签或规则为空、过长或含有控制字符。");
  return v.trim();
}
function keys(obj,allowed) {
  check(obj && typeof obj==="object" && !Array.isArray(obj) && Object.keys(obj).every(k=>allowed.includes(k)),"模板包含未知字段。请使用原始分享文件。");
}
function labels(list,max){
  check(Array.isArray(list) && list.length<=max,"字段或别名数量超出限制。");
  const out=list.map(x=>text(x));
  check(new Set(out).size===out.length,"字段名或别名重复。");
  return out;
}
export function parseTags(v) {
  return labels(Array.isArray(v)?v:[...new Set(String(v||"").split(/[,，、;\n]/).map(t=>t.trim()).filter(Boolean))],24);
}
export function selector(value) {
  const s=text(value,180);
  // An intentionally small subset for scope and result containers.
  check(s.split(/\s+/).every(token=>/^(?:[A-Za-z][\w-]*)?(?:[#.][\p{L}_-][\p{L}\p{N}_-]*|\[(?:name|role|data-testid|aria-label)=["']?[\p{L}\p{N}_-]+["']?\])*$/u.test(token) && !!token),"定位请使用简单的标签、#id、.类名、name、role 或 data-testid。");
  return s;
}
export function queryControl(c){
  return c && c.kind==="button" && !c.blocked && !requiresReview(c.label) &&
    /^(?:(?:立即|重新|按(?:工单号|编号|单号|条件))?(?:查找|查询|检索|搜索|筛选)(?:工单|订单|记录|数据|进度|结果|库存|单据|信息|详情)?|search|query|look up|find|filter)$/i.test(c.label);
}
function control(c) {
  keys(c,["kind","label","target","type","tag","blocked"]);
  check(["field","button","link","other"].includes(c.kind) && typeof c.blocked==="boolean","控件类型不受支持。");
  return {kind:c.kind,label:text(c.label),tag:text(c.tag,30),type:c.type?text(c.type,30):"",target:c.target?selector(c.target):"",blocked:c.blocked};
}
export function validateRules(r,inputs){
  keys(r,["scope","equals","root","format","columns","key","id","empty","separator","constraints"]);
  const columns=labels(r.columns,24);
  const id=text(r.id);
  const key=text(r.key);
  check(columns.length>=2 && columns.includes(id) && inputs.some(x=>x.field===key),"请指定输入主键、结果中的编号列和至少一个返回字段。");
  const format=r.format || "table";
  check(["table","parts"].includes(format),"核验支持带表头的表格或分隔文本。");
  const root=selector(r.root);
  const val={scope:selector(r.scope),equals:text(r.equals,100),root,format,key,id,columns,empty:text(r.empty || "未找到记录",100)};
  if(r.constraints!=null){
    keys(r.constraints,inputs.map(i=>i.field));
    val.constraints=Object.fromEntries(Object.entries(r.constraints).map(([field,rule])=>{
      keys(rule,["type","min","max","options"]);
      const {type="text",min=1,max=180}=rule;
      check(["text","digits","code"].includes(type) && Number.isInteger(min) && Number.isInteger(max) && min>=1 && min<=max && max<=180,"字段规则需要 text、digits 或 code，长度在 1–180 之间。");
      const options=labels(rule.options || [],100);
      return [field,{type,min,max,options}];
    }));
  }
  if(format==="parts")val.separator=text(r.separator || "·",4);
  return val;
}
export function normalize(raw){
  keys(raw,["schema","kind","name","tags","route","controls","inputs","button","rules"]);
  check(raw.schema===schema && ["page","task"].includes(raw.kind),"无法识别的 PageHand 知识文件。");
  const route=text(raw.route,512);
  check(bundled.some(key=>route==="sample:"+key) || route===routeOf(route),"站点必须是无账号、查询串的业务地址或随包练习。");
  check(Array.isArray(raw.controls) && raw.controls.length<=300,"一张页面卡片最多保存 300 个控件。");
  const controls=raw.controls.map(control);
  const data={schema,kind:raw.kind,name:validName(raw.name),tags:labels(raw.tags,24),route,controls};
  if(raw.kind==="page"){
    check(raw.inputs==null && raw.rules==null && raw.button==null,"页面卡片不允许包含操作规则。");
    return data;
  }
  check(Array.isArray(raw.inputs) && raw.inputs.length>0 && raw.inputs.length<=12,"共享查询支持 1–12 个输入项。");
  const inputs=raw.inputs.map(x=>{
    keys(x,["field","index"]);
    const c=controls[x.index],field=text(x.field);
    check(Number.isInteger(x.index) && c?.kind==="field" && !c.blocked && c.label===field && c.target &&
      ((c.tag==="input" && ["text","search","tel","number"].includes(c.type)) ||
        (c.tag==="select" && c.type==="select-one")),"仅允许普通、可定位的查询字段。");
    return {field,index:x.index};
  });
  labels(inputs.map(i=>i.field),12);
  check(inputs.every(i=>!["__proto__","prototype","constructor"].includes(i.field)),"字段名称保留。");
  const c=controls[raw.button];
  check(Number.isInteger(raw.button) && c?.target && c.tag==="button" && queryControl(c),"仅允许结束于明确的查询按钮，不能包含写入、提交或敏感操作。");
  check(controls.length===inputs.length+1 && new Set([raw.button,...inputs.map(i=>i.index)]).size===controls.length,"任务只能包含参与查询的控件。");
  return {...data,inputs,button:raw.button,rules:validateRules(raw.rules,inputs)};
}
export const fingerprint=data=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
export function describe(data) {
  if(data.kind==="page")return "已编目 "+data.controls.length+" 个可见控件。只提供定位线索，不执行操作。";
  const r=data.rules;
  return "在「"+r.equals+"」按"+data.inputs.map(i=>i.field).join("、")+"输入，点「"+data.controls[data.button].label+"」。"+
    "用"+r.key+"精确匹配唯一的"+r.id+"，只读同一行的"+r.columns.filter(c=>c!==r.id).join("、")+"。范围变化、结果不唯一或证据不足时不报成功。";
}
export function rootOf(profile) {
  return path.join(dirs.profile(validName(profile)),"knowledge");
}
const fileFor=(profile,name)=>path.join(rootOf(profile),"cards",validName(name)+".json");
const grantFor=(profile,revision)=>path.join(rootOf(profile),"permissions",revision+".json");
export function getCard(profile,name) {
  const file=fileFor(profile,name);
  check(fs.existsSync(file),"找不到此知识条目，请先用 kb list 查看当前身份的知识库。","missing-card");
  check(fs.lstatSync(file).isFile() && fs.statSync(file).size<=512000,"知识文件不可用。");
  let data;
  try {data=normalize(JSON.parse(fs.readFileSync(file,"utf8")));}
  catch(e){throw failWith("bad-template","无法读取知识文件。"+e.message);}
  check(data.name===name,"知识文件与条目名称不一致。");
  return info(profile,data);
}
export function info(profile,data) {
  const revision=fingerprint(data);
  return {data,revision,summary:describe(data),allowed:data.kind==="task" && fs.existsSync(grantFor(profile,revision))};
}
export function saveCard(profile,data) {
  data=normalize(data);
  const file=fileFor(profile,data.name);
  ensureDir(path.dirname(file));
  try {fs.writeFileSync(file,JSON.stringify(data,null,2),{flag:"wx",mode:0o600});}
  catch(e){throw failWith("save-failed",e.code==="EEXIST"?"同名条目已保留。新版本请换名，或在导入时用 --as 指定新名称。":"无法保存知识文件，请检查目录写入权限。");}
  return info(profile,data);
}
export function grant(profile,card,allow) {
  check(card.data.kind==="task","页面卡片不执行动作。");
  const file=grantFor(profile,card.revision);
  if(allow){
    ensureDir(path.dirname(file));
    if(!fs.existsSync(file))fs.writeFileSync(file,JSON.stringify({at:Date.now(),route:card.data.route}),{flag:"wx",mode:0o600});
  }else if(fs.existsSync(file))fs.unlinkSync(file);
  return info(profile,card.data);
}
const cache=new Map();
function lookup(profile,file){
  const absolute=path.join(rootOf(profile),"cards",file);
  const stat=fs.lstatSync(absolute,{bigint:true});
  const version=stat.mtimeNs+"-"+stat.ctimeNs+"-"+stat.size;
  let entry=cache.get(absolute);
  if(!entry || entry.version!==version){
    const {data}=getCard(profile,file.slice(0,-5));
    entry={data,version};
    if(cache.size>=1000)cache.delete(cache.keys().next().value);
    cache.set(absolute,entry);
  }
  return info(profile,entry.data);
}
const clean=q=>q.toLowerCase().normalize("NFKC").replace(/[^\p{L}\p{N}]/gu,"");
function weight(q,term){
  const s=clean(term);
  if(!s || !q)return 0;
  if(s===q)return 120;
  if(s.includes(q))return 85;
  if(s.length>=2 && q.includes(s))return 70+Math.min(s.length,10);
  const parts=[...new Set(Array.from(s.slice(1),(_,i)=>s.slice(i,i+2)))];
  return Math.min(50,parts.filter(k=>q.includes(k)).length*13);
}
export function search(profile,query="",limit=12,route="",kind=""){
  const dir=path.join(rootOf(profile),"cards");
  const q=clean(String(query).slice(0,256)),items=[];
  let invalid=0;
  if(fs.existsSync(dir))for(const f of fs.readdirSync(dir)){
    if(!f.endsWith(".json"))continue;
    let card;
    try{card=lookup(profile,f);}catch{invalid++;continue;}
    const {data:d,revision,allowed,summary}=card;
    if(kind && kind!==d.kind)continue;
    const names=[d.name,...d.tags],controls=d.controls.map(c=>c.label),fields=d.rules?.columns || [];
    const rank=terms=>Math.max(0,...terms.map(t=>weight(q,t)));
    const score=rank(names)*2+rank(controls)+rank(fields)+Math.round(rank([d.route,d.rules?.equals || ""])*0.4);
    if(q && !score)continue;
    const here=d.route===route;
    items.push({name:d.name,kind:d.kind,tags:d.tags,route:d.route,here,summary,allowed,revision:revision.slice(0,12),
      inputs:d.inputs?.map(i=>i.field),scope:d.rules?.equals,columns:d.rules?.columns,
      matchedControls:q?d.controls.filter(c=>weight(q,c.label)>0).slice(0,5):undefined,
      matched:[...new Set([...names,...controls,...fields].filter(x=>weight(q,x)>0))].slice(0,8),score:score+(here?8:0)});
  }
  items.sort((a,b)=>b.score-a.score || a.name.localeCompare(b.name));
  return {total:items.length,items:items.slice(0,Math.min(200,Math.max(1,limit))),invalid,
    next:"仅为候选。请核对任务名、页面和业务范围，再预览。"};
}
