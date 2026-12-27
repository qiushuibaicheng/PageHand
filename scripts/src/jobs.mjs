import fs from "node:fs";
import path from "node:path";
import {randomUUID} from "node:crypto";
import {check,getCard,rootOf,validName,fingerprint} from "./knowledge.mjs";
import {makePlan,bindPage,notes} from "./kb-page.mjs";
import {nextId,caption} from "./progress.mjs";
import {replay} from "./replay.mjs";

function parseCSV(source){
  const rows=[];
  let cells=[],field="",quoted=false,ended=false;
  const s=source.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n");
  for(let i=0;i<=s.length;i++){
    const c=s[i]??"\n";
    if(quoted){
      if(c!=='"')field+=c;
      else if(s[i+1]==='"'){field+='"';i++;}
      else {quoted=false;ended=true;}
    }else if(c==="," || c==="\n"){
      cells.push(field);
      if(c==="\n" && (i!==s.length || cells.length>1 || field || ended)) {rows.push(cells);cells=[];}
      field="";ended=false;
    }else if(c==='"' && !field && !ended)quoted=true;
    else {check(c!=='"' && !ended,"CSV 引号不完整。","bad-input");field+=c;}
  }
  check(!quoted,"CSV 引号未结束。","bad-input");
  return rows;
}
export function makeRows(data,a){
  const header=data.inputs.map(x=>x.field);
  const bad=(ok,msg)=>check(ok,msg,"bad-input");
  bad([a.value,a.source,a.values].filter(v=>v!==undefined).length===1,"请提供一份列表、参数文件或单个值。");
  let obj=a.values;
  if(a.value!==undefined)obj={[header[0]]:a.value};
  if(a.source!==undefined){
    bad(typeof a.source==="string" && a.source.length<=400000,"请缩短输入列表。");
    const src=a.source.replace(/^\uFEFF/,"");
    if(/^\s*[\[{]/.test(src)){try{obj=JSON.parse(src);}catch{bad(false,"JSON 无效，请用字符串保留编号的前导零。");}}
    else {
      const list=parseCSV(src);
      bad(list.length,"请提供非空列表。");
      let keys=list[0].map(k=>k.trim());
      if(keys.length===header.length && header.every(k=>keys.includes(k)))list.shift();
      else {bad(header.length===1 && keys.length===1,"CSV 表头应为 "+header.join("，"));keys=header;}
      obj=list.map((cells,i)=>{
        bad(cells.length===keys.length,"第 "+(i+1)+" 项列数不正确。");
        return Object.fromEntries(keys.map((k,i)=>[k,cells[i]]));
      });
    }
  }
  const list=Array.isArray(obj)?obj:[obj];
  bad(list.length && list.length<=200,"每批支持 1–200 项，请分批处理。");
  const seen=new Map();
  return list.map((item,i)=>{
    if(typeof item==="string" && header.length===1)item={[header[0]]:item};
    const loc="第 "+(i+1)+" 项";
    bad(item && typeof item==="object" && Object.keys(item).length===header.length && header.every(k=>Object.hasOwn(item,k)),loc+"字段必须为 "+header.join("、")+"。");
    const input=Object.fromEntries(header.map(k=>{
      const x=item[k],v=typeof x==="string"?x.trim():"";
      const rule=data.rules.constraints?.[k] || {};
      const number=data.controls[data.inputs.find(f=>f.field===k).index].type==="number";
      bad(v.length>=(rule.min||1) && v.length<=(rule.max||180) && !/[\u0000-\u001f\u007f]/.test(v)
        && (!rule.options?.length || rule.options.includes(v)) && (rule.type!=="code" || /^[\w-]+$/.test(v)) &&
        (!(number || rule.type==="digits") || /^\d+$/.test(v)),loc+"「"+k+"」为空、不是字符串或不符合参数规则。");
      return [k,v];
    }));
    const key=JSON.stringify(input);
    const index=i+1;
    if(seen.has(key))return {index,input,sameAs:seen.get(key),state:"duplicate"};
    seen.set(key,index);
    return {index,input,state:"pending"};
  });
}
const dir=profile=>path.join(rootOf(profile),"jobs");
function jobFile(profile,id){
  check(/^job-\d+-[a-f0-9]{8}$/.test(validName(id)),"请从 task jobs 选择任务编号。","bad-job");
  return path.join(dir(profile),id+".json");
}
function save(profile,job){
  job.updated=new Date().toISOString();
  fs.mkdirSync(dir(profile),{recursive:true});
  const f=jobFile(profile,job.id),tmp=f+"."+randomUUID();
  fs.writeFileSync(tmp,JSON.stringify(job),{flag:"wx",mode:0o600});
  fs.renameSync(tmp,f);
}
export function readJob(profile,id){
  const file=jobFile(profile,id);
  check(fs.existsSync(file),"当前身份下没有该记录。","missing-job");
  const j=JSON.parse(fs.readFileSync(file,"utf8"));
  check(j.id===id && j.profile===profile && Array.isArray(j.rows),"任务记录与身份不符。","bad-job");
  for(const row of j.rows)if(row.state==="running"){row.state="interrupted";row.message=notes.interrupted;}
  return j;
}
const pending=["pending","interrupted","running"];
const retryable=["timeout","failed","offline","denied","scope","changed","wrong-page"];
const stops=[...retryable,"interrupted","review-required","input","overflow","error","stale-state","not-ready"];
export function summary(job){
  const counts={};
  for(const row of job.rows)counts[row.state]=(counts[row.state]||0)+1;
  const remaining=pending.reduce((n,state)=>n+(counts[state]||0),0);
  const duplicates=counts.duplicate||0,verified=counts.verified||0;
  const exceptions=job.rows.filter(x=>!pending.includes(x.state) && !["verified","duplicate"].includes(x.state)).map(x=>x.index);
  const retry=job.rows.filter(x=>retryable.includes(x.state)).length;
  return {id:job.id,task:job.task,profile:job.profile,revision:job.revision,scope:job.scope,route:job.route,updated:job.updated,
    total:job.rows.length,verified,duplicates,exceptions,remaining,retry,counts,expect:job.expect,stop:job.stop,
    message:"共 "+job.rows.length+" 项，核实 "+verified+"，异常 "+exceptions.length+"，重复 "+duplicates+"，待查 "+remaining+"。"};
}
export function listJobs(profile,limit=25){
  const folder=dir(profile);
  let invalid=0;
  const items=[];
  if(fs.existsSync(folder))for(const f of fs.readdirSync(folder).filter(f=>f.endsWith(".json")).sort().reverse()){
    try{items.push(summary(readJob(profile,f.slice(0,-5))));}catch{invalid++;}
    if(items.length>=Math.min(200,limit))break;
  }
  return {items,invalid};
}
export function describeJob(job){
  return {...summary(job),rows:job.rows.map(r=>{
    if(!r.sameAs)return r;
    const src=job.rows[r.sameAs-1];
    return {...r,sourceState:src.state,values:src.values,message:"复用第 "+r.sameAs+" 项，未重复查询。",at:src.at};
  })};
}
export function csv(job){
  const escape=text=>{
    const x=String(text??"").replace(/^[\t\r\n ]*[=+@-]/,m=>"'"+m);
    return '"'+x.replaceAll('"','""')+'"';
  };
  const headers=["序号",...job.inputs.map(k=>"输入."+k),"核验结果","引用项","源结果",...job.columns.map(k=>"返回."+k),"说明","时间","任务","身份","范围要求","页面","版本","批次","期望","定位变动"];
  return "\uFEFF"+[headers,...describeJob(job).rows.map(x=>[x.index,...job.inputs.map(k=>x.input[k]),x.state,x.sameAs,x.sourceState,
    ...job.columns.map(k=>x.values?.[k]),x.message,x.at,job.task,job.profile,job.scope,job.route,job.revision,job.id,
    job.expect?JSON.stringify(job.expect):"",x.repairs?.length?JSON.stringify(x.repairs):""])].map(row=>row.map(escape).join(",")).join("\r\n")+"\r\n";
}
function createJob(profile,card,a){
  const {data:d,revision}=card;
  let expect;
  if(a.field!=null || a.expect!=null){
    check(d.rules.columns.includes(a.field) && typeof a.expect==="string" && !!a.expect.trim(),"请同时指定返回字段 --field 与期望值 --expect。","bad-input");
    expect={field:a.field,value:a.expect.trim()};
  }
  return {id:"job-"+Date.now()+"-"+randomUUID().slice(0,8),task:d.name,profile,revision,scope:d.rules.equals,route:d.route,
    inputs:d.inputs.map(x=>x.field),columns:d.rules.columns,rows:makeRows(d,a),expect};
}
export async function runJob(s,a,dispatch){
  const profile=s.cfg.profile,again=a.action==="resume";
  const prior=again?readJob(profile,a.name):null;
  const card=getCard(profile,prior?.task || a.name);
  const {data:d,revision}=card;
  check(d.kind==="task","请选择查询任务。");
  check(!a.revision || revision===a.revision,"版本已变，请重新审查。","stale-state");
  check(!again || prior.revision===revision,"模板已变化，不能沿用旧进度。","stale-state");
  check(!again || [a.source,a.value,a.values,a.field,a.expect].every(v=>v===undefined),"续跑沿用原来的输入与核验规则。","bad-input");
  const job=prior || createJob(profile,card,a);
  if(again){
    const parsed=makeRows(d,{values:job.rows.map(x=>x.input)});
    check(parsed.every((row,i)=>row.sameAs===job.rows[i].sameAs && row.index===job.rows[i].index && fingerprint(row.input)===fingerprint(job.rows[i].input)),"原始输入已变化，请新建批次。","bad-job");
  }
  const limit=a.limit??200,timeout=a.timeout??4500;
  check(Number.isInteger(limit) && limit>0 && limit<=200 && Number.isInteger(timeout) && timeout>=150 && timeout<=60000,"试跑数量须在 1–200，等待时间须在 150–60000 毫秒。","bad-input");
  const queue=job.rows.filter(x=>pending.includes(x.state) || a.retry && retryable.includes(x.state)).slice(0,limit);
  if(!queue.length)return {...describeJob(job),skipped:true,next:"没有待查项。仅在核实异常原因后使用 --retry。"};
  if(a.execute)check(card.allowed,"此版本尚未在本身份下启用，请先看任务摘要和范围，再明确启用。","not-allowed");
  const page=s.pages.get(s.active)?.page;
  const binding=await bindPage(page,d);
  if(!a.execute)return {...summary(job),id:prior?.id,allowed:card.allowed,preview:true,summary:card.summary,first:queue[0].input,planned:queue.length,
    repairs:binding.repairs,indices:queue.map(r=>r.index),next:"请核对身份、范围、参数和数量，再明确执行。"};
  s.activity.assertFree();
  s.activeJob=job.id;
  delete job.stop;
  const id=nextId(),started=Date.now();
  s.activity.flow=null;
  s.activity.notice="";
  const progress=(message,finished=false,index=null,nextIndex=null)=>{
    const x=summary(job),unique=job.rows.length-x.duplicates;
    const halt=s.activity.progress?.id===id?s.activity.progress.halt:undefined;
    const detail=job.stop?job.rows.find(r=>r.state===job.stop)?.message:"";
    s.activity.setProgress({kind:"batch",id,job:job.id,known:true,started,ended:finished?Date.now():undefined,
      goal:caption(a.goal) || d.name,task:d.name,scope:d.rules.equals,columns:d.rules.columns,steps:Array(unique).fill("查询"),
      planned:queue.length,attempted,total:x.total,verified:x.verified,exceptions:x.exceptions.length,remaining:x.remaining,duplicates:x.duplicates,
      done:unique-x.remaining,index,nextIndex,message,finished,halt,failed:!!job.stop,attention:!!x.exceptions.length,
      phase:finished?(detail || (x.remaining?"进度已保存，可续跑":"结果已保存")):"核对页面和范围",stop:job.stop});
  };
  let attempted=0;
  try {
    save(profile,job);
    progress("准备查询 · "+d.name);
    for(const row of queue){
      if(s.activity.hold)await s.activity.checkpoint().catch(()=>{});
      if(s.activity.paused){job.stop="interrupted";break;}
      if(row.state!=="pending"){
        const {history,...previous}=row;
        row.history=[...(history||[]),previous];
      }
      row.state="running";
      delete row.message;
      save(profile,job);
      progress("正在查询第 "+row.index+" 项 · "+d.name,false,row.index);
      const begin=Date.now();
      let evidence,plan;
      try{
        const latest=getCard(profile,d.name);
        check(latest.revision===revision && latest.allowed,"任务版本或授权已变化。","stale-state");
        plan=await makePlan(s,page,d,row.input,job.expect,timeout);
        const values=Object.fromEntries(d.inputs.map((x,i)=>["value"+(i+1),row.input[x.field]]));
        const response=await replay(s,{execute:true,values,timeout},dispatch,plan);
        if(!response.evidence)throw Object.assign(Error(response.message || notes.changed),{code:response.error});
        evidence=response.evidence;
      }catch(e){
        const state=e.code==="human-intervention"?"interrupted":[...stops,"confirmation-declined"].includes(e.code)?e.code:"error";
        evidence={state:state==="confirmation-declined"?"review-required":state,message:e.message};
      }
      const state=evidence.state;
      Object.assign(row,evidence,{at:new Date().toISOString(),ms:Date.now()-begin,repairs:plan?.repairs||[],message:evidence.message || notes[state]});
      attempted++;
      if(stops.includes(state))job.stop=state;
      else if(s.activity.paused)job.stop="interrupted";
      save(profile,job);
      if(job.stop)break;
      if(s.activity.hold)progress("已处理原清单第 "+row.index+" 项",false,null,queue[attempted]?.index);
    }
    if(job.stop)save(profile,job);
    const result=describeJob(job);
    progress(result.message,true);
    return {...result,attempted,next:job.stop?"已保存进度。核对原因后预览续跑。":result.remaining?"试跑已保存。核对结果后继续剩余项。":"请核对异常项，按需导出结果。"};
  }finally{
    s.activeJob=null;
    if(!s.activity.progress?.finished)progress("任务已停止，请检查保存位置与任务记录。",true);
  }
}
