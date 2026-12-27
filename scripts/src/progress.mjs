import {failWith} from "./activity.mjs";

const labels={assert:"核对页面条件",click:"点击控件",fill:"填写字段",type:"逐字输入",check:"设置勾选",select:"选择选项",wait:"等待网页响应",
  open:"打开页面",goto:"前往页面",upload:"上传文件",download:"下载文件",replay:"回放示范",press:"按键",manual:"人工核对",
  text:"读取文字",snap:"查看页面",attr:"读取属性",find:"查找控件",count:"统计匹配项",shot:"保存截图",hover:"移动指针",
  scroll:"滚动页面",eval:"执行页面脚本",tab:"新建标签",use:"切换标签","close-page":"关闭标签",back:"后退",forward:"前进",
  reload:"刷新页面",login:"打开登录页",diag:"检查页面"};
const inspect=new Set(["text","snap","attr","find","count","shot","diag"]);
const titles={run:"执行网页步骤",replay:"回放示范",upload:"上传文件",download:"下载文件"};
let serial=0;
export const nextId=()=>++serial;
export const caption=(text,n=88)=>typeof text==="string"?text.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/gu," ").replace(/\s+/g," ").trim().slice(0,n):"";

export function label(cmd,args={}){
  const custom=caption(args.step,60);
  if(custom)return custom;
  if(cmd==="wait")return args.text?"等待指定文字出现":args.selector?"等待控件出现":args.url?"等待页面跳转":"等待页面加载";
  if(cmd==="check" && args.off)return "取消勾选";
  return labels[cmd] || "执行操作";
}
export function trackable(a,cmd,args){
  if(cmd==="verify" || cmd==="run" || cmd==="replay" && args.execute)return true;
  if(cmd==="login")return args.action==="open";
  if(cmd==="replay" || !Object.hasOwn(labels,cmd))return false;
  return !inspect.has(cmd) || !!a.flow || !!args.goal;
}
export function flowCommand(a,args){
  a.assertFree();
  const goal=caption(args.name);
  if(args.action==="start"){
    if(!goal)throw failWith("bad-goal","请用 flow start 加上简短的业务目标。");
    if(a.flow || a.progress && !a.progress.finished)throw failWith("busy","已有活动任务，请先结束当前任务。");
    a.flow={id:nextId(),goal,started:Date.now(),done:0,rows:[]};
    a.setProgress({...a.flow,kind:"explore",steps:[],known:false,idle:true,message:"等待第一条指令"});
  }else if(args.action==="finish"){
    if(!a.flow)throw failWith("no-flow","当前没有进行中的探索任务。");
    const flow=a.flow;
    a.flow=null;
    a.setProgress({...a.progress,...flow,finished:true,idle:false,ended:Date.now(),message:"探索已结束，请核对结果。"});
  }else throw failWith("bad-flow","请用 flow start 目标 或 flow finish。");
  return a.progress;
}

// Only action names, operator-provided descriptions and safe field labels are
// projected into a plan. Never copy arguments, URL queries or typed values here.
export function taskStart(a,kind,args){
  const single=!["verify","run","replay","upload","download"].includes(kind);
  const flow=single?a.flow:null;
  if(a.flow && !single)a.flow=null;
  const steps=kind==="run" || kind==="verify"?(args.steps || []).map(s=>s.cmd):[kind];
  const names=kind==="run" || kind==="verify"?(args.steps || []).map(s=>label(s.cmd,s.args)):[label(kind,args)];
  const goal=flow?.goal || caption(args.goal) || titles[kind] || names[0] || "执行网页任务";
  a.notice="";
  a.setProgress({kind:single?"explore":kind,id:flow?.id || nextId(),goal,known:kind==="verify" || kind==="run" || kind==="replay",started:flow?.started || Date.now(),
    rows:flow?.rows || [],done:flow?.done || 0,steps,names,active:0,message:names[0] || "准备执行",finished:false});
}
export function startReplay(a,data,goal){
  const names=data.steps.map(s=>{
    const field=caption(s.field || s.label,48);
    return label(s.action)+(field?" · "+field:"");
  });
  const title=/^demo-\d+$/.test(data.name)?"复用示范":"回放 · "+caption(data.name);
  a.setProgress({...a.progress,goal:caption(goal) || title,steps:data.steps.map(x=>x.action),names,done:0,active:0,message:names[0]});
}
export function enterStep(a,index){
  const p=a.progress;
  if(!p || p.finished)return;
  a.setProgress({...p,active:index,done:index,waiting:false,message:p.names[index],selected:false});
}
export function stepTarget(a,name){
  const p=a.progress;
  if(!p || p.finished || p.kind==="batch" || !name || !p.names || p.active==null)return;
  const i=p.active,base=labels[p.steps[i]];
  if(!base || p.names[i]!==base || !caption(name) || name===base)return;
  const names=[...p.names];names[i]=base+" · "+caption(name,42);
  a.setProgress({...p,names,message:names[i]});
}
export function taskEnd(a,result) {
  const p=a.progress;
  if(!p || p.finished)return;
  const failed=result?.ok===false || !!p.halt;
  const done=failed ? result?.results?.length ?? p.done : p.steps.length;
  const step=result?.failedStep || (failed && done<p.steps.length ? done+1 : undefined);
  const requests=result.requests ?? result.receipt?.requests ?? p.requests;
  const receipt=result.receipt || p.receipt;
  const ambiguous=(result.error==="file-timeout" || result.error==="human-intervention" || receipt?.state==="pending" || receipt?.state==="offline");
  const message=p.halt==="stop"?"已停止后续操作。已发出的请求请在网页核对。":
    p.halt==="takeover"?"已交给你操作，请核对当前页面。":
    result.receipt?.message || result.message || receipt?.message ||
    (result.state==="completed"?"已下载 "+result.bytes+" 字节":failed?"已停止，请检查现场":"操作完成，请核实页面");
  const summary={...p,done,failed,finished:true,ended:Date.now(),waiting:false,message,step,active:null,
    error:result.error,receipt,path:result.path || result.screenshot || p.path,requests,
    learning:result.learned?(result.learned.reusable?"已记录可复用查询":result.learned.level==="draft"?"已保留操作草稿":"已记录核验方法"):undefined,
    remote:ambiguous && requests>0?"已发出的请求可能仍在处理。重试前请核对网站记录。":undefined,
    rows:p.steps.map((type,i)=>({action:p.names[i] || label(type),
      state:i<done?"已执行":i+1===step?"中断，需核对":"未执行"}))};
  if(p.kind==="explore" && p.rows){
    summary.rows=[...p.rows,...summary.rows].slice(-30);
    summary.done=p.done+(failed?0:1);
    if(a.flow && !failed){
      Object.assign(a.flow,{done:summary.done,rows:summary.rows});
      Object.assign(summary,{idle:true,message:"等待下一条指令",finished:false,ended:undefined});
    }else a.flow=null;
  }
  a.setProgress(summary);
  if(failed || a.paused)result.progress=a.progress;
}
