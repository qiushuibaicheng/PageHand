const api = window.pagehand;
const $ = id => document.getElementById(id);
const url = $("url");
const tabs = $("tabs");
let active, currentURL = "", editing = false;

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
  currentURL = current.url === "about:blank" ? "" : current.url;
  if (!editing && url.value !== currentURL) url.value = currentURL;
  $("back").disabled = !state.back;
  $("forward").disabled = !state.forward;
  $("stop").hidden = !current.loading;
  $("reload").hidden = current.loading;
  $("profile").textContent = state.profile;
  const a = state.activity;
  $("record").textContent = a.recording ? "停止录制 · " + a.steps : "录制示范";
  $("record").setAttribute("aria-pressed",String(!!a.recording));
  $("resume").hidden = !a.paused || !!a.recording;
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
api.onInvalid(() => {
  url.focus();
  url.setCustomValidity("请输入有效网址");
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
  add(box,"div",data.verify?"核验区域　"+data.verify:"核验方式　观察网页新增结果，无法判断时提示核对。","path");
}
function drawPanel(panel,a){
  const body=$("body");
  if(panel.type==="progress" && a.progress)return drawMonitor(body,a);
  body.replaceChildren();
  $("panel").scrollTop=0;
  const title=s=>$("heading").textContent=s;
  const data=panel.detail;
  if(panel.type==="notice"){
    title("操作提示");
    add(body,"div",panel.message,"card");
    button(body,"查看示范库","library");
    return;
  }
  if(panel.type==="review"){
    title("检查本次示范");
    const name=field(body,"recordName","示范名称",draft?.id===data.name?draft.value:data.name);
    name.oninput=()=>{draft={id:data.name,value:name.value};};
    name.maxLength=40;
    steps(body,data);
    if(data.steps.some(s=>s.action==="manual"))add(body,"p","此段不能直接回放。可撤销末尾误点或在保存后单独保留前段。网页操作不会回滚。");
    const actions=add(body,"div",null,"actions");
    button(actions,"撤销末步","undo").disabled=!data.steps.length;
    button(actions,"选取结果区域","pick","pick");
    if(data.verify)button(actions,"清除核验","unpick");
    add(body,"p","选取时点击要核对的文字区域。只保存位置，不保存文字和输入值。");
    button(body,"保存示范",()=>act("stopAs",name.value),"saveAs").className="primary";
    return;
  }
  title("示范库");
  const top=add(body,"div",null,"actions");
  add(top,"div","当前身份　"+latest.profile+"　·　"+panel.items.length+" 份示范","tag");
  button(top,"打开文件夹","folder","folder").title=panel.folder;
  if(panel.items.length){
    const l=add(body,"label","选择示范");l.htmlFor="chooseDemo";
    const sel=add(body,"select");sel.id="chooseDemo";
    for(const item of panel.items){
      const t=new Date(item.updated);
      const date=item.invalid?"":t.toLocaleString("zh-CN",{hour12:false});
      const name=item.title && item.title!==item.name?item.title+" · "+item.name:item.name;
      const status=item.invalid?"无法读取":!item.count?"空录制":item.count+" 步"+(item.ready?"":" · 需人工");
      const opt=add(sel,"option",(item.name===panel.latest?"最近可用 · ":"")+name+" · "+status+" · "+date);
      opt.value=item.name;opt.selected=item.name===panel.chosen;
    }
    sel.onchange=()=>act("detail",sel.value);
  } else add(body,"p","暂无记录。打开业务页面，点「录制示范」教 AI 做一次。");
  if(data){
    if(data.originalStart)add(body,"p","旧版离线示范已对应到本版练习页，原文件未改动。");
    const item=panel.items.find(r=>r.name===data.name);
    add(body,"p",data.name+"　"+new Date(item.updated).toLocaleString("zh-CN",{hour12:false}));
    steps(body,data);
    if(item.manualAt){
      add(body,"p","第 "+item.manualAt+" 步需要人工处理。此记录不会成为默认回放。");
      if(item.manualAt>1)button(body,"另存前 "+(item.manualAt-1)+" 步，保留原件",()=>act("trim",data.name),"trim");
    }
    if(item.ready){
      add(body,"h3","用新参数回放");
      const inputs=item.fields.map(f=>[f.key,field(body,"param-"+f.key,f.label+"　·　"+f.key)]);
      const expect=field(body,"expect","期望结果包含（可选）");
      expect.placeholder="例如本次工单编号";
      add(body,"p","核对当前账号、网页和操作对象。仅用于非敏感参数。点击后将交还控制并执行一次。");
      const start=button(body,"确认并回放一次",()=>{
        for(const [,input] of inputs){
          if(!input.value.trim()){input.focus();input.setCustomValidity("请填写本次参数");input.reportValidity();input.oninput=()=>input.setCustomValidity("");return;}
        }
        start.disabled=true;
        act("play",{name:data.name,values:Object.fromEntries(inputs.map(([key,el])=>[key,el.value])),expect:expect.value,revision:latest.activity.revision,page:latest.active});
      },"execute");
      start.className="primary";
    }
  }
  add(body,"h3","保存位置");
  add(body,"div",panel.folder,"path");

}
function renderTools(state){
  latest=state;
  const a=state.activity,p=a.progress;
  const record=!!a.recording;
  if(!record)draft=null;
  $("resume").hidden=!a.paused || record;
  $("undo").hidden=$("cancel").hidden=!record;
  $("undo").disabled=!a.steps;
  $("library").textContent=record?"检查步骤":"示范库";
  $("record").disabled=state.busy;
  const notice=a.notice || (record?(a.manualAt?"第 "+a.manualAt+" 步需人工":a.verify?"已选核验区域":"输入值不保存"):a.paused?"人工接管中":"");
  $("notice").title=notice;
  $("notice").hidden=!notice;
  $("notice").textContent=notice;
  $("notice").classList.toggle("warn",!!(a.manualAt || /未录到|需人工|失败|权限|接管/.test(notice)));
  $("notice").onclick=()=>act(a.picking?"unpick":notice.startsWith("未录到")?"record":
    p && (notice===p.message || !a.notice)?"progress":record || notice.startsWith("已保存")?"library":"notice");
  renderMonitorBar(state);
  const panel=state.panel;
  $("panel").hidden=!panel;
  const fingerprint=panel?JSON.stringify([panel.type,panel.chosen,panel.detail,panel.type==="progress"?[p,a.paused,a.effects]:null,panel.items?.length]):"";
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
for(const id of ["library","dismiss","cancel","undo","progress"])$(id).onclick=()=>act(id);
$("record").onclick=()=>act(latest.activity.recording && draft?.value?"stopAs":"record",draft?.value);
$("no").onclick=()=>act("answer",{id:approvalId,allow:false});
$("yes").onclick=()=>act("answer",{id:approvalId,allow:true});
$("consent").oncancel=e=>{e.preventDefault();$("no").click();};
