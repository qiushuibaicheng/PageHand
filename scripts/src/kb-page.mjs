import {check,normalize,parseTags,routeOf,schema,selector,queryControl} from "./knowledge.mjs";
import {appRoute,pageKey,portableDemo,requiresReview} from "./activity.mjs";
import {ensureRecordable,failureSignal,hints} from "./outcome.mjs";

// Serialized into the active page. Do not return field values, data rows or link hrefs.
function scan({rules,targets}) {
  const visible=e=>e && e.getClientRects().length && e.checkVisibility({visibilityProperty:true,opacityProperty:true});
  const clean=v=>String(v||"").trim().replace(/\s+/g," ");
  const sensitive=/password|passcode|passwd|one-time|otp|credit|cc-|token|验证码|口令|密码|密钥|短信|cvv|pin\b/i;
  function locate(e) {
    if(!e)return "";
    const tag=e.localName, choices=[];
    const safe=s=>s && /^[\p{L}_-][\p{L}\p{N}_-]{0,67}$/u.test(s);
    if(safe(e.id))choices.push("#"+e.id);
    for(const key of ["data-testid","name","aria-label"]){
      const v=e.getAttribute(key);
      if(safe(v))choices.push(tag+"["+key+"="+v+"]");
    }
    const cls=[...e.classList].filter(c=>safe(c) && !/\d{5}|active|focus|hover|selected/i.test(c)).slice(0,2);
    if(cls.length)choices.push(tag+"."+cls.join("."));
    choices.push(tag);
    return choices.find(s=>document.querySelectorAll(s).length===1 && document.querySelector(s)===e) || "";
  }
  const controls=[],indices=[],verbs=new Set();
  let truncated=false;
  for(const e of document.querySelectorAll("input,textarea,select,button,a[href],[role=button],[role=link]")){
    if(!visible(e) || e.isContentEditable || e.type==="file")continue;
    if(e.closest("tbody,[role=rowgroup]")){
      // Index common row verbs once. Never save row-specific targets, names or anchors.
      const verb=clean(e.getAttribute("aria-label") || e.innerText);
      if(e.matches("button,a,[role=button],[role=link]") && /^(查看|查看详情|详情|明细|编辑|修改|删除|审批|办理|取消|下载|导出|打印|复制|展开|收起|view|details|edit|delete)$/i.test(verb) && !verbs.has(verb)){
        if(controls.length===300){truncated=true;break;}
        verbs.add(verb);
        controls.push({kind:"other",label:verb,tag:e.localName,type:e.type||"",target:"",blocked:true});
        indices.push(e);
      }
      continue;
    }
    const tag=e.localName,type=e.type||"",kind=e.matches("input,textarea,select")?"field":e.matches("button,[role=button]")?"button":"link";
    const copy=e.labels?.[0]?.cloneNode(true);
    copy?.querySelectorAll("input,select,textarea,button,[contenteditable]").forEach(n=>n.remove());
    const label=clean(e.getAttribute("aria-label") || (kind==="field"?copy?.textContent?.trim() || e.placeholder || e.name || e.id:e.title || e.innerText));
    if(!label || label.length>70 || sensitive.test([label,type,e.id,e.name,e.autocomplete,e.placeholder].join(" ")))continue;
    if(controls.length===300){truncated=true;break;}
    const target=locate(e);
    const blocked=!!(!target || e.matches(":disabled,[aria-disabled=true],[readonly]") || e.form && type==="submit" ||
      e.hasAttribute("download") || e.target==="_blank" || e.formAction && e.hasAttribute("formaction"));
    controls.push({kind,label,tag,type,target,blocked});
    indices.push(e);
  }
  const pick=q=>{try{const nodes=document.querySelectorAll(q);return nodes.length===1 && visible(nodes[0])?nodes[0]:null;}catch{return null;}};
  const scope=rules.scope || ["#team","#department","#org","#tenant"].find(q=>pick(q)) || "";
  const root=rules.root || locate(pick("table")) || (pick("#result")?"#result":"");
  const area=pick(root),marker=pick(scope);
  const actual=marker && !marker.matches("input,textarea,select,[contenteditable]")?clean(marker.innerText).slice(0,101):"";
  const headers=Array.from(area?.querySelectorAll("thead tr:first-child th")||[]).filter(visible).map(e=>clean(e.innerText));
  const fields=controls.filter(c=>c.kind==="field" && !c.blocked);
  const format=rules.format || (area?.matches("table")?"table":"parts");
  const columns=headers.length?headers:format==="parts"?["工单号","事项","状态"]:[];
  const key=fields.find(f=>columns.includes(f.label))?.label || fields[0]?.label || "";
  return {controls,truncated,actual,headers,hasRoot:!!area,indices:targets.map(q=>indices.indexOf(pick(q))),
    occupied:targets.map(q=>{try{return !!document.querySelector(q);}catch{return true;}}),
    rules:{scope,equals:actual,root,format,key,id:columns.includes(key)?key:columns[0]||"",columns,empty:"未找到记录",...rules}};
}
export async function inspectPage(page,overrides={},targets=[]) {
  await ensureRecordable(page);
  const route=routeOf(page.url());
  if(overrides.scope)selector(overrides.scope);
  if(overrides.root)selector(overrides.root);
  const result=await page.evaluate(scan,{rules:route==="sample:demo"?{empty:"未找到该工单",...overrides}:overrides,targets});
  for(const c of result.controls)if(c.kind==="button" && (!queryControl(c) || requiresReview(c.label)))c.blocked=true;
  check(route===routeOf(page.url()),"页面已切换，请刷新后再试。","wrong-page");
  return {route,...result};
}
function checkRules(view,r){
  check(view.actual && view.actual===r.equals,"范围核对失败。要求「"+r.equals+"」，当前为「"+(view.actual || "无法定位")+"」。请核对身份与部门。","scope");
  check(view.hasRoot,"结果区域不可见或不唯一，请先手动查询一次。","changed");
  if(r.format==="table")check(r.columns.every(f=>view.headers.filter(h=>h===f).length===1),"结果列缺失、隐藏或重名，请在业务页面重新核对。","changed");
}
export async function learn(s,page,a,kind){
  const base={schema,kind,name:a.name,tags:parseTags(a.tags)};
  if(kind==="page"){
    const {route,controls,truncated}=await inspectPage(page);
    check(controls.length,"没有可以收录的带名称控件。");
    check(!truncated,"当前页超过 300 个控件，建议先缩小页面范围。");
    return normalize({...base,route,controls});
  }
  check(a.from,"请用 --from 指定本身份的一份查询示范。");
  const demo=portableDemo(s.activity.read(a.from),page.url());
  const steps=demo.steps, last=steps.at(-1);
  check(steps.length>=2 && steps.length<=13 && last.action==="click" && steps.slice(0,-1).every(x=>["fill","select"].includes(x.action)),
    "请单独录制 1–12 项输入和一次查询，不能含跳转、文件、提交或人工步骤。");
  check((demo.hash || "")===appRoute(page.url()) && steps.every(x=>x.page===pageKey(page.url())) && demo.start===pageKey(page.url()),"请先打开示范的原始页面。","wrong-page");
  const current=await inspectPage(page,a.rules,steps.map(x=>x.target));
  const controls=steps.map((x,i)=>{
    const c=current.controls[current.indices[i]];
    check(c && !c.blocked && x.type===c.type && x.tag===c.tag && (x.action==="click"?x.label===c.label:!x.field || x.field===c.label),
      "第 "+(i+1)+" 步与现场不符或不支持自动查询，请在当前页面重新录制。","changed");
    return c;
  });
  const inputs=controls.slice(0,-1).map((c,index)=>({index,field:c.label}));
  const rules=current.rules;
  if(!a.rules?.key && !inputs.some(x=>x.field===rules.key))rules.key=inputs[0].field;
  check(rules.scope && rules.equals,"请指定可见的部门标记 scope 和准确的范围 equals。","scope");
  const data=normalize({...base,route:current.route,controls,inputs,button:controls.length-1,rules});
  checkRules(current,data.rules);
  return data;
}
export async function bindPage(page,data){
  check(page && routeOf(page.url())===data.route,"请先打开任务指定的页面并用本人的账号登录。","wrong-page");
  const current=await inspectPage(page,data.rules,data.controls.map(c=>c.target));
  if(data.kind==="task")checkRules(current,data.rules);
  const repairs=[],missing=[];
  const bound=data.controls.map((old,i)=>{
    const same=c=>c && c.kind===old.kind && c.label===old.label && c.type===old.type && c.tag===old.tag && c.blocked===old.blocked;
    if(old.kind==="other" && !old.target && current.controls.some(same))return old;
    const direct=current.controls[current.indices[i]];
    if(same(direct))return direct;
    const hits=current.controls.filter(same);
    if(!current.truncated && !current.occupied[i] && old.target && hits.length===1 && hits[0].target && !hits[0].blocked){
      repairs.push({label:old.label,from:old.target,to:hits[0].target});
      return hits[0];
    }
    missing.push(old.label);
    return null;
  });
  if(data.kind==="task")check(!missing.length,"以下控件已变化、同名或不可用，请重新录制。"+missing.join("、"),"changed");
  return {bound,repairs,missing};
}

// Observe changes after the actual click. A banner, stale table, echo of an
// input or change to a neighbouring record cannot validate the requested row.
function evidence({mode,r,inputs,button,value}) {
  const key="__phTaskWatch";
  const visible=e=>e && e.getClientRects().length && e.checkVisibility({visibilityProperty:true,opacityProperty:true});
  const single=q=>{const a=document.querySelectorAll(q);return a.length===1 && visible(a[0])?a[0]:null;};
  const txt=e=>e?.innerText?.trim().replace(/\s+/g," ")||"";
  const w=window[key];
  if(mode==="cleanup"){w?.observer.disconnect();window.removeEventListener("click",w?.listener,true);delete window[key];return;}
  if(!r.equals || txt(single(r.scope))!==r.equals)return {state:"scope"};
  const area=single(r.root);
  if(mode==="check")return {state:"ready"};
  if(mode==="arm"){
    if(!area)return {state:"changed"};
    if(inputs.some(({target,expected})=>{
      const el=single(target);
      if(el?.tagName!=="SELECT")return el?.value!==expected;
      const choices=Array.from(el.options).filter(o=>o.value===expected || o.label===expected || o.text===expected);
      return choices.length!==1 || !choices[0].selected || choices[0].disabled;
    }))return {state:"input"};
    const btn=single(button);
    if(!btn)return {state:"changed"};
    const ctx=window[key]={seen:new WeakSet(),clicked:false};
    ctx.observer=new MutationObserver(records=>{
      for(const rec of records){
        const node=rec.target.nodeType===1?rec.target:rec.target.parentElement;
        if(rec.type!=="characterData" && ![...rec.addedNodes,...rec.removedNodes].some(n=>n.textContent?.trim()))continue;
        if(node)ctx.seen.add(node.closest("tr") || node);
        if(node?.closest(r.root))ctx.seen.add(node.closest(r.root));
        for(const n of rec.addedNodes)if(n.nodeType===1) {
          ctx.seen.add(n);
          for(const child of n.querySelectorAll("tr,"+r.root))ctx.seen.add(child);
        }
      }
    });
    ctx.listener=e=>{
      if(!e.composedPath().includes(btn))return;
      ctx.clicked=true;
      ctx.observer.observe(document.documentElement,{subtree:true,childList:true,characterData:true});
    };
    window.addEventListener("click",ctx.listener,true);
    return {state:"ready"};
  }
  if(window.__phPlayback?.requested)return {state:"review-required"};
  if(!w?.clicked || !area || !w.seen.has(area))return null;
  const rows=[];
  if(r.format==="parts") {
    rows.push({node:area,cells:txt(area).split(r.separator).map(s=>s.trim())});
  }else{
    const heads=Array.from(area.querySelectorAll("thead tr:first-child th")).filter(visible).map(txt);
    if(r.columns.some(h=>heads.filter(t=>t===h).length!==1))return {state:"changed"};
    const body=Array.from(area.querySelectorAll(":scope > tbody > tr")).filter(visible);
    if(body.length>1000)return {state:"overflow"};
    for(const tr of body) {
      const cells=Array.from(tr.cells).filter(visible);
      rows.push({node:tr,cells:cells.length===heads.length?r.columns.map(h=>txt(cells[heads.indexOf(h)])):[txt(tr)]});
    }
  }
  if(!rows.length || area.getAttribute("aria-busy")==="true")return null;
  if(rows.length===1 && rows[0].cells.length===1) {
    const msg=rows[0].cells[0];
    if(msg===r.empty)return {state:"empty"};
    if(/无权限|没有权限|权限不足|拒绝访问|未授权|forbidden|access denied/i.test(msg))return {state:"denied"};
    if(/离线|断网|网络中断|网络异常|offline|network error/i.test(msg))return {state:"offline"};
    if(/出错|失败|error|failed/i.test(msg))return {state:"failed"};
    return null;
  }
  if(rows.some(row=>row.cells.length!==r.columns.length))return null;
  const matches=rows.filter(row=>row.cells[r.columns.indexOf(r.id)]===value);
  if(matches.length!==1)return {state:matches.length?"ambiguous":"mismatch",matches:matches.length};
  const row=matches[0];
  if(!w.seen.has(row.node))return null;
  if(row.cells.some(x=>!x || x.length>500 || /^(加载中|正在查询|loading)\.*$/i.test(x)))return {state:"incomplete"};
  return {state:"verified",values:Object.fromEntries(r.columns.map((h,i)=>[h,row.cells[i]])),matches:1};
}
export const notes={...hints,verified:"已核对范围、唯一编号与同一行的返回字段。",ambiguous:"编号对应多条记录，请人工选择。",scope:"部门范围发生变化，已停下。",
  input:"页面实际输入与参数不一致。",changed:"控件、列或页面结构变化，请核查。",incomplete:"目标行有缺失或过长字段。",overflow:"结果超过 1000 行，请缩小范围。",
  timeout:"未观察到本次查询对应的新结果，请检查页面。",interrupted:"人工接管或程序中断。","review-required":"页面请求人工确认，已停下。"};
export async function makePlan(s,page,data,row,expect,timeout){
  const {bound,repairs}=await bindPage(page,data);
  const start=pageKey(page.url()),r=data.rules;
  const inputs=data.inputs.map(x=>({target:bound[x.index].target,expected:row[x.field]}));
  const steps=data.inputs.map(({index,field},i)=>({...bound[index],field,page:start,action:bound[index].tag==="select"?"select":"fill",param:"value"+(i+1)}));
  steps.push({...bound[data.button],page:start,action:"click"});
  let seq;
  const current=()=>{
    s.activity.assertFree();
    check(s.active===page.id && !page.wc.isDestroyed() && routeOf(page.url())===data.route,"标签或路径已变化。","wrong-page");
  };
  return {
    data:{version:1,name:data.name,start,hash:appRoute(data.route),steps},repairs,
    async before(index){
      current();
      const click=index===steps.length-1;
      const e=await page.evaluate(evidence,{mode:click?"arm":"check",r,inputs,button:steps.at(-1).target});
      check(e?.state==="ready",notes[e?.state] || notes.changed,e?.state || "changed");
      if(click)seq=page.requestIndex;
    },
    async finish(){
      s.activity.setProgress({...s.activity.progress,phase:"等待新结果并核对同一行",waiting:true});
      const end=Date.now()+timeout;
      let last="";
      for(;;){
        current();
        const result=await page.evaluate(evidence,{mode:"read",r,value:row[r.key]});
        current();
        const requests=page.traffic.filter(q=>q.seq>seq);
        const issue=failureSignal(requests);
        if(issue)return {evidence:{state:issue}};
        if(result?.state==="scope" || result?.state==="review-required")return {evidence:result};
        const ready=result && !requests.some(q=>!q.done && !q.error);
        const stamp=ready?JSON.stringify(result):"";
        if(ready && last===stamp){
          if(result.state==="verified" && expect && result.values[expect.field]!==expect.value)result.state="mismatch";
          return {evidence:{...result,requests:requests.length}};
        }
        last=stamp;
        if(Date.now()>=end)return {evidence:{state:"timeout"}};
        await new Promise(resolve=>setTimeout(resolve,55));
      }
    },
    async cleanup(){if(!page.wc.isDestroyed())await page.evaluate(evidence,{mode:"cleanup"}).catch(()=>{});}
  };
}
