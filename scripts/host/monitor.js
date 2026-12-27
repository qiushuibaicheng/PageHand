// Local toolbar only. Render text using textContent, never site-provided HTML.
function monitorAction(action,id){
  act("monitor",{action,id});
}
function monitorTitle(p){
  if(p.halt)return p.halt==="stop"?"任务已停止":"人工接管";
  if(p.finished && p.kind==="verify")return p.failed?"验收未通过":"验收通过";
  if(p.finished)return p.failed?"需要核对":p.attention?"执行结束 · 有异常":p.remaining?"本轮结束":"执行结束";
  if(p.held)return "已暂停";
  if(p.holding)return "正在暂停";
  if(p.idle)return "等待下一步";
  return p.waiting?"正在等待":"正在执行";
}
let progressTimer;
function renderMonitorBar(state){
  const p=state.activity.progress,b=$("progress"),pause=$("quick-hold"),takeover=$("quick-takeover");
  clearTimeout(progressTimer);
  b.hidden=!p;
  pause.hidden=takeover.hidden=!p || !!p.finished || !!p.halt || !!state.approval;
  $("last-task").hidden=!p;
  if(!p)return;
  const warn=!!(p.failed || p.halt || p.attention || p.receipt?.verified===false || p.holding);
  if(p.finished && state.panel?.type!=="progress"){
    const left=(p.ended || p.started)+(warn?14000:5500)-Date.now();
    b.hidden=!!state.activity.paused || left<=0;
    if(!b.hidden)progressTimer=setTimeout(()=>{b.hidden=true;},left);
  }
  b.classList.toggle("warn",warn);
  b.classList.toggle("live",!p.finished);
  b.setAttribute("aria-expanded",String(state.panel?.type==="progress"));
  const part=p.known && p.steps.length?Math.min(p.steps.length,(p.active??p.done)+1)+" / "+p.steps.length+"　":"";
  const outcome=p.halt || p.failed || p.kind==="verify"?monitorTitle(p):
    p.receipt?.verified===true?"已核实结果":warn?"请核对结果":"执行结束";
  const show=p.finished?outcome+" · "+(p.kind==="batch"?p.message:p.goal):
    p.holding || p.halt?monitorTitle(p)+" · "+p.goal:
    part+(p.kind==="batch" && p.index?"第 "+p.index+" 项 · "+p.task:p.message);
  b.textContent=(p.finished?"":"AI · ")+show;
  b.title=p.goal+"\n"+monitorTitle(p)+"　"+p.message+"\n点击展开或收起任务";
  pause.textContent=p.holding?"继续":"暂停";
  pause.title=p.holding?"继续当前任务":"在下一处安全位置暂停，已发出的请求仍可返回";
  pause.onclick=()=>monitorAction(p.holding?"continue":"pause",p.id);
  takeover.onclick=()=>monitorAction("takeover",p.id);
}
function monitorClock(){
  const el=$("live-time"),p=latest?.activity?.progress;
  if(!el || !p || !p.started || el.dataset.id!==String(p.id))return;
  const t=Math.max(0,Math.floor(((p.ended || Date.now())-p.started)/1000));
  const formatted=Math.floor(t/60)+":"+String(t%60).padStart(2,"0");
  if(el.textContent!==formatted)el.textContent=formatted;
}
setInterval(monitorClock,500);

function drawMonitor(body,activity){
  const p=activity.progress,batch=p.kind==="batch",live=!p.finished && !p.halt;
  const key=String(p.id);
  const fresh=$("live-task")?.dataset.id!==key;
  $("heading").textContent="任务进度";
  if(fresh){
    body.replaceChildren();$("panel").scrollTop=0;
    const root=add(body,"section");root.id="live-task";root.dataset.id=key;
    const card=add(root,"div",null,"live-summary");
    const top=add(card,"div",null,"live-top");
    const status=add(top,"span");status.id="live-state";status.setAttribute("role","status");
    const elapsed=add(top,"div","已用 ");
    const time=add(elapsed,"span");time.id="live-time";time.dataset.id=key;
    add(card,"h3").id="live-goal";
    add(card,"p").id="live-focus";
    const meter=add(card,"div",null,"live-meter");meter.id="live-meter";
    add(meter,"span").id="live-done";
    add(meter,"strong").id="live-pct";
    const bar=add(card,"progress");bar.id="live-bar";bar.setAttribute("aria-label","任务完成进度");
    add(card,"div").id="live-counts";
    const controls=add(root,"div",null,"live-controls");controls.id="live-controls";
    button(controls,"暂停",()=>monitorAction(latest.activity.progress.holding?"continue":"pause",p.id),"task-hold");
    button(controls,"我来操作",()=>monitorAction("takeover",p.id),"task-takeover").title="中断自动操作并返回网页";
    button(controls,"停止任务",()=>monitorAction("stop",p.id),"task-stop").title="停止后续操作，已发出的请求不会撤销";
    add(root,"div").id="live-tip";
    add(root,"div").id="live-steps";
    add(root,"div").id="live-proof";
    const foot=add(root,"div",null,"live-foot");
    button(foot,"",()=>monitorAction("effects",p.id),"task-effects");
    add(foot,"small","蓝色正在操作 · 绿色动作已执行 · 橙色需核对");
  }
  const root=$("live-task");
  root.className=p.halt || p.failed || p.holding || p.attention?"attention":p.finished?"complete":"";
  $("live-state").textContent=monitorTitle(p);
  $("live-goal").textContent=p.goal;
  $("live-focus").textContent=p.halt && !p.finished?"正在结束，已发出的请求可能仍在进行":p.message;
  monitorClock();
  const total=p.steps.length,determinate=p.known && total>0;
  $("live-bar").hidden=!determinate;
  $("live-pct").hidden=!determinate;
  if(determinate){
    $("live-bar").max=total;$("live-bar").value=p.done;
    $("live-pct").textContent=Math.floor(100*p.done/total)+"%";
  }
  $("live-done").textContent=determinate?(batch?"已处理 "+p.done+" / "+total+" 项（去重后）":"已执行 "+p.done+" / "+total+" 步"):
    "已执行 "+p.done+" 个动作"+(p.finished?"":" · 总步数待定");
  const stats=$("live-counts");stats.hidden=!batch;
  if(batch){
    stats.replaceChildren();
    for(const [name,value] of [["核实",p.verified],["异常",p.exceptions],["重复",p.duplicates],["待查",p.remaining]]){
      const item=add(stats,"span");add(item,"b",value);add(item,"small",name);
      if(name==="异常" && value)item.className="warn-count";
    }
  }
  $("live-controls").hidden=!live;
  $("task-hold").textContent=p.holding?"继续执行":"暂停";
  $("task-hold").setAttribute("aria-pressed",String(!!p.holding));
  const tip=$("live-tip");
  tip.textContent=p.halt?"交给 AI 后需要在对话中说「继续」。已经发出的请求不会撤销。":
    p.held?"任务已暂停。继续会从暂停处往下走，直接操作网页将转为人工接管。":
    p.holding?"已请求暂停。当前动作或网络请求可能仍在进行。":
    live?"手动点击网页会接管任务。停止不会撤回已经发出的操作。":
    p.failed?"请先核对页面和已执行的步骤，再决定是否重试。":"";
  tip.hidden=!tip.textContent;
  const steps=$("live-steps");steps.replaceChildren();
  const item=(name,status,kind)=>{
    const line=add(steps,"div",null,"live-row "+kind);
    add(line,"i",({done:"✓",current:"●",error:"!",next:"○"})[kind]);
    add(line,"span",name);
    add(line,"small",status);
  };
  if(batch){
    add(steps,"div","本轮查询","live-label");
    item("范围 · "+p.scope,"任务要求","next");
    if(p.finished || p.halt){
      item("本轮已尝试 "+p.attempted+" / "+p.planned+" 项",p.failed?"中断":"结束",p.failed?"error":"done");
      item(p.phase,"",p.failed?"error":"done");
    }else if(p.nextIndex){
      item("原清单第 "+p.nextIndex+" / "+p.total+" 项","下一项","current");
      item("核对 "+p.columns.join("、"),"每项","next");
      item("保存结果并汇总异常","待完成","next");
    }else{
      item(p.index?"原清单第 "+p.index+" / "+p.total+" 项":"检查查询条件",p.held?"暂停":"当前","current");
      item(p.phase+(p.substep && !p.waiting?" · "+p.substep+"/"+p.subcount:""),p.waiting?"等待":"",p.held?"next":"current");
      item("核对 "+p.columns.join("、"),"每项","next");
      item("保存结果并汇总异常","待完成","next");
    }
  }else{
    add(steps,"div",p.known?"操作步骤":"操作记录"+(p.done>30?" · 最近 30 项":""),"live-label");
    if(p.finished || !p.known){
      for(const r of p.rows || [])item(r.action,r.state,r.state==="已执行"?"done":r.state==="未执行"?"next":"error");
      if(live && !p.idle)item(p.names?.[0] || p.message,p.held?"暂停":"进行中","current");
    }else{
      const start=Math.max(0,p.done-4),end=Math.min(total,start+10);
      if(start)add(steps,"small","前 "+start+" 步已执行");
      for(let i=start;i<end;i++){
        const kind=i<p.done?"done":i===p.active?"current":"next";
        item(p.names?.[i] || p.steps[i],kind==="done"?"已执行":kind==="current"?p.held?"暂停":"进行中":"待执行",kind);
      }
      if(end<total)add(steps,"small","后续还有 "+(total-end)+" 步");
    }
  }
  const proof=$("live-proof");proof.replaceChildren();
  if(batch){
    if(p.finished)button(proof,"查看批次与异常",()=>window.showBatch(p.job),"task-report").className="primary";
    add(proof,"small","批次　"+p.job);
  }
  if(p.learning)add(proof,"div",p.learning+" · 更多 → 知识库 → 本机经验","card");
  if(p.receipt?.text)add(proof,"div",p.receipt.text,"card");
  if(p.requests!=null)add(proof,"p","观察到 "+p.requests+" 个页面请求。接收情况以网站回执为准。");
  if(p.path)add(proof,"div","已保存　"+p.path,"card");
  if(p.local)add(proof,"p",p.local);
  if(p.remote)add(proof,"p",p.remote,"manual");
  $("task-effects").textContent=activity.effects?"关闭网页标记":"开启网页标记";
  $("task-effects").setAttribute("aria-pressed",String(activity.effects));
}
