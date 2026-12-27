const api = window.pagehand;
const $ = id => document.getElementById(id);
const url = $("url");
const tabs = $("tabs");
let active, currentURL = "", editing = false, certificateId;

function makeTab(id) {
  const el = document.createElement("div");
  el.className = "tab";
  el.dataset.id = id;
  el.tabIndex = 0;
  el.setAttribute("role", "tab");
  const close = document.createElement("button");
  close.title = "关闭标签页";
  close.textContent = "×";
  el.append(document.createElement("span"), close);
  el.onclick = e => api.send(e.target === close ? "close" : "select", id);
  el.onkeydown = e => { if (e.key === "Enter" && e.target === el) api.send("select", id); };
  el.onauxclick = e => { if (e.button === 1) api.send("close", id); };
  tabs.append(el);
  return el;
}

api.onState(state => {
  const current = state.tabs.find(t => t.id === state.active);
  if (!current) return;
  const changed = active !== state.active;
  active = state.active;
  if (changed) editing = false;
  currentURL = current.welcome || current.url === "about:blank" ? "" : current.url;
  if (!editing && url.value !== currentURL) url.value = currentURL;
  $("back").disabled = !state.back;
  $("forward").disabled = !state.forward;
  $("stop").hidden = !current.loading;
  $("reload").hidden = current.loading;
  $("profile").textContent = state.profile;
  const issue = state.navigation;
  const banner = $("nav-error");
  banner.hidden = !issue || !!state.certificate;
  if (issue) {
    const proxy = {direct:"直连",proxy:"使用代理",mixed:"代理或直连",unknown:"未知"}[issue.proxy];
    banner.classList.toggle("side",!!state.panel);
    banner.style.height = state.errorHeight + "px";
    $("nav-reason").textContent = "未能打开网页 · " + issue.reason;
    $("nav-route").textContent = [issue.protocol,issue.port && "端口 " + issue.port,proxy && "代理策略 " + proxy].filter(Boolean).join("　");
    $("nav-hint").textContent = issue.hint;
  }
  $("full-trust").hidden=!state.fullTrust;
  $("pinned").hidden=!state.trustedInWindow || !!issue;
  const c=state.certificate;
  $("cert-review").hidden=!c;
  $("cert-review").classList.toggle("side",!!state.panel);
  if(certificateId!==c?.id){
    certificateId=c?.id;
    $("cert-confirm").checked=false;
    $("cert-accept").disabled=true;
    if(c){
      $("cert-title").textContent=c.changed?"该地址的证书已变化":"无法验证这台服务器的身份";
      $("cert-origin").textContent=c.origin;
      $("cert-expiry").textContent=new Date(c.expires).toLocaleString("zh-CN",{hour12:false});
      $("cert-hash").textContent=c.fingerprint;
      $("cert-code").textContent=c.reason;
      $("cert-problem").textContent=(c.reason==="ERR_CERT_AUTHORITY_INVALID"?"当前系统不信任此证书的签发机构。":"")+
        (!c.matchesIP || c.reason==="ERR_CERT_COMMON_NAME_INVALID"?"证书与访问的 IP 不匹配，请优先使用证书对应的域名。":"");
    }
  }
  renderTools(state);
  const existing = new Map([...tabs.children].map(el => [el.dataset.id, el]));
  for (const t of state.tabs) {
    const el = existing.get(t.id) || makeTab(t.id);
    existing.delete(t.id);
    const label = t.title && t.title !== "about:blank" ? t.title :
      t.url && t.url !== "about:blank" ? t.url : "新标签页";
    el.title = t.id + " · " + label + "\n" + t.url;
    el.firstChild.textContent = label;
    el.setAttribute("aria-selected", String(t.id === active));
    el.classList.toggle("loading", t.loading);
  }
  for (const el of existing.values()) el.remove();
  if (changed) tabs.querySelector('[aria-selected="true"]')?.scrollIntoView({ inline: "nearest" });
});
tabs.onwheel = event => { tabs.scrollLeft += event.deltaY; };
for (const id of ["new","back","forward","reload","stop","resume"]) $(id).onclick = () => api.send(id);
api.onAddress(() => { url.focus(); url.select(); });
api.onInvalid(message => {
  editing = true;
  url.focus();
  url.setCustomValidity(message || "请输入有效网址");
  url.reportValidity();
});
url.oninput = () => { if(!editing && latest?.activity.progress && !latest.activity.progress.finished)api.send("address-edit");editing = true;url.setCustomValidity(""); };
url.onblur = () => { editing = false; url.setCustomValidity(""); };
url.onkeydown = e => {
  if (e.key === "Escape") { url.value = currentURL; api.send("focus"); }
};
$("address").onsubmit = e => {
  e.preventDefault();
  editing = false;
  api.send("navigate", url.value);
};

let latest,rendered="",approvalId,draft;
const act=(cmd,value)=>api.send(cmd,value);
window.addEventListener("keydown",e=>{
  if(e.key!=="Escape" || e.isComposing || !latest?.panel || latest.approval || latest.desk)return;
  e.preventDefault();
  act("dismiss");
});
$("cert-confirm").onchange=e=>{ $("cert-accept").disabled=!e.isTrusted || !e.target.checked; };
$("cert-cancel").onclick=e=>{if(e.isTrusted)act("certificate",{id:certificateId,allow:false});};
$("cert-accept").onclick=e=>{
  if(e.isTrusted && $("cert-confirm").checked && certificateId) {
    $("cert-accept").disabled=true;
    act("certificate",{id:certificateId,allow:true});
  }
};
const actionText={fill:"填写",select:"选择",click:"点击",check:"勾选",manual:"人工处理"};
const add=(parent,tag,text,cls)=>{
  const el=document.createElement(tag);
  if(cls)el.className=cls;
  if(text!=null)el.textContent=text;
  parent.append(el);
  return el;
};
function button(parent,label,cmd,id){
  const b=add(parent,"button",label);
  if(id)b.id=id;
  b.onclick=typeof cmd==="function"?cmd:()=>act(cmd);
  return b;
}
function field(parent,id,label,value="") {
  const l=add(parent,"label",label);
  l.htmlFor=id;
  const entry=add(parent,"input");
  entry.id=id;entry.value=value;entry.autocomplete="off";entry.spellcheck=false;
  return entry;
}
function row(parent,left,right,manual){
  const line=add(parent,"div",null,manual?"line manual":"line");
  add(line,"span",left);add(line,"span",right);
}
function steps(parent,data) {
  const box=add(parent,"div",null,"card");
  add(box,"div",data.steps.length+" 步　·　"+(data.steps.some(s=>s.action==="manual")?"需要人工处理":"操作预览"),"tag");
  data.steps.forEach((step,i)=>{
    const label=step.reason || step.field || step.label || step.target;
    row(box,(i+1)+"　"+(actionText[step.action] || step.action),label,step.action==="manual");
  });
  if(!data.steps.length)add(box,"p","还没有录到动作。试试填写、选择或点击查询。");
  add(box,"p","起始页　"+data.start,"path");
  add(box,"div",data.verify?"结果区域　"+data.verify:"执行后会检查网页返回的新结果。","path");
}
function details(parent,label){
  const box=add(parent,"details");
  add(box,"summary",label);
  return box;
}
function overview(parent,data){
  const manual=data.steps.findIndex(s=>s.action==="manual");
  const summary=add(parent,"div",null,"outline"+(manual>=0?" manual":""));
  add(summary,"strong",manual>=0?"第 "+(manual+1)+" 步需要你操作":data.steps.length+" 步示范");
  const labels=data.steps.map(s=>s.field || s.label || actionText[s.action]);
  add(summary,"div",labels.slice(0,4).join(" → ")+(labels.length>4?" …":""),"replay-site");
  return summary;
}
function drawPanel(panel,a){
  const body=$("body");
  if(panel.type==="progress" && a.progress)return drawMonitor(body,a);
  body.replaceChildren();
  $("panel").scrollTop=0;
  const title=s=>$("heading").textContent=s;
  const data=panel.detail;
  if(panel.type==="more"){title("更多");return;}
  if(panel.type==="intro"){
    title("教 AI 做一次");
    add(body,"h3","先打开你要示范的网页");
    add(body,"p","点「教 AI」，像平时一样操作，然后点「完成」。下次可以换个编号再做。");
    add(body,"p","输入框里的内容会留空。登录和提交等步骤需要你自己处理。");
    button(body,"打开工单练习","practice","practice").className="primary";
    button(body,"我的示范","library");
    return;
  }
  if(panel.type==="notice"){
    title("操作提示");
    add(body,"div",panel.message,"card");
    button(body,"我的示范","library");
    return;
  }
  if(panel.type==="review"){
    title("检查步骤");
    const name=field(body,"recordName","示范名称（可选）",draft?.id===data.name?draft.value:"");
    name.placeholder="例如，查询工单进度";
    name.oninput=()=>{draft={id:data.name,value:name.value};};
    name.maxLength=40;
    steps(body,data);
    if(data.steps.some(s=>s.action==="manual"))add(body,"p","此段不能直接回放。可撤销末尾误点或在保存后单独保留前段。网页操作不会回滚。");
    const actions=add(body,"div",null,"actions");
    button(actions,"撤销末步","undo").disabled=!data.steps.length;
    button(actions,"选取结果区域","pick","pick");
    if(data.verify)button(actions,"清除核验","unpick");
    add(body,"p","可以直接保存。想让 AI 只检查某处的结果，点「选取结果区域」后在网页上选中它。");
    button(body,"保存示范",()=>act("stopAs",name.value),"saveAs").className="primary";
    return;
  }
  if(panel.type!=="library"){title("最近任务");add(body,"p","还没有可显示的任务。");return;}
  title("我的示范");
  if(panel.items.length>1 || panel.items.length && !data){
    const l=add(body,"label","选择示范");l.htmlFor="chooseDemo";
    const sel=add(body,"select");sel.id="chooseDemo";
    for(const item of panel.items){
      const t=new Date(item.updated);
      const date=item.invalid?"":t.toLocaleString("zh-CN",{hour12:false});
      const name=item.title && /^demo-\d+$/.test(item.name)?item.title:item.name;
      const status=item.invalid?"无法读取":!item.count?"空录制":item.count+" 步"+(item.ready?"":" · 需人工");
      const opt=add(sel,"option",(item.name===panel.latest?"最近可用 · ":"")+name+" · "+status+" · "+date);
      opt.value=item.name;opt.selected=item.name===panel.chosen;
    }
    sel.onchange=()=>act("detail",sel.value);
  } else if(!panel.items.length){
    add(body,"h3","你还没有教过 AI");
    add(body,"p","打开业务页面，点「教 AI」并示范一次。下一次可以换个值再做。");
    button(body,"返回网页","dismiss").className="primary";
  }
  if(data){
    if(data.originalStart)add(body,"p","旧版离线示范已对应到本版练习页，原文件未改动。");
    const item=panel.items.find(r=>r.name===data.name);
    const summary=overview(body,data);
    const site=data.start.startsWith("file:")?"本地页面":data.start;
    add(summary,"div",site,"path");
    if(!/^demo-\d+$/.test(item.name))add(summary,"div",data.name,"path");
    const preview=details(body,"查看步骤");
    steps(preview,data);
    add(preview,"p",data.name+"　"+new Date(item.updated).toLocaleString("zh-CN",{hour12:false}));
    if(item.manualAt){
      add(body,"p","第 "+item.manualAt+" 步需要人工处理。此记录不会成为默认回放。");
      if(item.manualAt>1)button(body,"另存前 "+(item.manualAt-1)+" 步，保留原件",()=>act("trim",data.name),"trim");
    }
    if(item.ready && !panel.onStartPage){
      add(body,"h3","先回到示范的起始页");
      if(panel.practice){
        button(body,"打开工单练习","practice","practice").className="primary";
      }else{
        add(body,"p","请先打开下面的页面，确认账号和业务对象后，再从「更多」打开「我的示范」。");
        add(body,"p",data.start+(data.hash || ""),"path");
        button(body,"返回网页","dismiss").className="primary";
      }
    }else if(item.ready){
      add(body,"h3",item.fields.length?"这次用什么值？":"再做一次");
      const inputs=item.fields.map((f,i)=>[f.key,field(body,"param-"+f.key,
        (data.steps.find(s=>s.param===f.key)?.field || f.label)+(item.fields.filter(x=>x.label===f.label).length>1?"（第 "+(i+1)+" 项）":""))]);
      const expect=field(details(body,"指定要检查的结果（可选）"),"expect","期望结果包含");
      expect.placeholder="例如本次工单编号";
      add(body,"p","请核对账号、网页和操作对象。不要输入密码和验证码。");
      const start=button(body,"确认并执行一次",()=>{
        for(const [,input] of inputs){
          if(!input.value.trim()){input.focus();input.setCustomValidity("请填写本次参数");input.reportValidity();input.oninput=()=>input.setCustomValidity("");return;}
        }
        start.disabled=true;
        act("play",{name:data.name,values:Object.fromEntries(inputs.map(([key,el])=>[key,el.value])),expect:expect.value,revision:latest.activity.revision,page:latest.active});
      },"execute");
      start.className="primary";
    }
  }
  const info=details(body,"查看保存位置");
  add(info,"div","当前身份　"+latest.profile,"tag");
  add(info,"p",panel.folder,"path");
  button(info,"打开文件夹","folder","folder").title=panel.folder;

}
let returnedAt=0,returnTimer;
function renderTools(state){
  if(latest?.activity.paused && !state.activity.paused && !state.busy){
    returnedAt=Date.now();
    clearTimeout(returnTimer);
    returnTimer=setTimeout(()=>{returnedAt=0;renderTools(latest);},5200);
  }
  latest=state;
  const a=state.activity,p=a.progress;
  const record=!!a.recording;
  if(!record)draft=null;
  const live=p && !p.finished && !p.halt;
  if(record || a.paused || live || state.busy)returnedAt=0;
  $("resume").hidden=!a.paused || record || state.desk;
  $("undo").hidden=$("cancel").hidden=$("review").hidden=!record;
  $("undo").disabled=!a.steps;
  $("record-label").textContent=record?"完成 · "+a.steps+" 步":"教 AI";
  $("record").title=record?"结束并自动保存这次示范":"示范一次，之后可以换个值再做";
  $("record").setAttribute("aria-pressed",String(record));
  $("record").disabled=!!(state.busy || live || state.desk);
  $("more").disabled=!!state.desk || record;
  $("library").disabled=!!live || !!state.busy;
  $("more").setAttribute("aria-expanded",String(state.panel?.type==="more"));
  $("more").classList.toggle("attention",!!a.contextWarning);
  $("privacy").textContent=a.contextWarning || (a.contextEnabled?"时间线在本机记录操作摘要。处理敏感内容前，可在操作时间线中暂停记录。":"操作时间线已暂停记录。");
  const saved=a.notice?.startsWith("已保存 ") && a.saved && a.saved===a.recent;
  const notice=saved?a.notice.split(" · ")[0]+" · 再用一次":a.notice || (record?(a.manualAt?"第 "+a.manualAt+" 步需人工":a.verify?"已选核验区域":"示范中 · 输入值不保存"):returnedAt?"已交还，请在 AI 对话中说「继续」":"");
  $("notice").title=notice;
  $("notice").hidden=!notice;
  $("notice").textContent=notice;
  $("notice").classList.toggle("warn",!!(a.manualAt || /未录到|需人工|失败|权限|接管/.test(notice)));
  $("notice").onclick=()=>{
    if(returnedAt && !a.notice){returnedAt=0;renderTools(latest);return;}
    act(a.picking?"unpick":notice.startsWith("未录到")?"record":
      record || notice.startsWith("已保存")?"library":p && notice===p.message?"progress":"notice");
  };
  renderMonitorBar(state);
  const panel=state.panel;
  $("panel").hidden=!panel;
  $("options").hidden=panel?.type!=="more";
  $("body").hidden=panel?.type==="more";
  const fingerprint=panel?JSON.stringify([panel.type,panel.chosen,panel.onStartPage,panel.message,panel.detail,panel.type==="progress"?[p,a.paused,a.effects]:null,panel.items?.length]):"";
  if(panel && rendered!==fingerprint)drawPanel(panel,a);
  rendered=fingerprint;
  $("warning").hidden=!panel?.error;
  $("warning").textContent=panel?.error || "";
  if(panel?.error && $("execute"))$("execute").disabled=false;
  const q=state.approval;
  if(q && q.id!==approvalId){
    approvalId=q.id;
    $("origin").textContent=q.title+"　·　"+q.url;
    $("context").textContent=q.text || "网页没有提供操作说明，请谨慎选择。";
    $("consent").showModal();
    $("no").focus();
  } else if(!q && approvalId){$("consent").close();approvalId=null;}
}
for(const id of ["more","library","review","dismiss","cancel","undo","progress"])$(id).onclick=()=>act(id);
$("last-task").onclick=()=>act("progress");
$("record").onclick=()=>act(latest.activity.recording && draft?.value?"stopAs":"record",draft?.value);
$("no").onclick=()=>act("answer",{id:approvalId,allow:false});
$("yes").onclick=()=>act("answer",{id:approvalId,allow:true});
$("consent").oncancel=e=>{e.preventDefault();$("no").click();};
