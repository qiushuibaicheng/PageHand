// Isolated world. No browser API is exposed to sites. Do not read field values,
// typed characters, clipboard contents, file names or DOM text from input fields.
const { ipcRenderer,contextBridge } = require("electron");
let enabled=false,picking=false;
// Sites can request a decision but cannot reply on the separate toolbar channel.
contextBridge.exposeInMainWorld("__phAskOnce", text =>
  ipcRenderer.sendSync("ph:confirm",String(text).slice(0,1200))===true);
ipcRenderer.on("ph:record", (_, flag, pick) => { enabled=flag===true; picking=pick===true; });
const send = step => ipcRenderer.send("ph:step",step);
const manual = () => send({ action:"manual" });
const privateField = el => /password|passcode|passwd|one-time|otp|credit|cc-|token|验证码|口令|密码|密钥|短信|cvv|pin\b/i
  .test([el.type,el.name,el.id,el.autocomplete,el.placeholder,el.getAttribute("aria-label")].join(" "));

function selector(el) {
  const tag = el.localName;
  const choices = [];
  if (el.id) choices.push("#" + CSS.escape(el.id));
  for (const key of ["data-testid","name","aria-label"]) {
    const value = el.getAttribute(key);
    if (value && value.length <= 60) choices.push(tag + "[" + key + "=" + CSS.escape(value) + "]");
  }
  const cls = [...el.classList].filter(c=>!/\d{5}|active|focus|hover|selected/i.test(c)).slice(0,2);
  if (cls.length) choices.push(tag+"."+cls.map(c=>CSS.escape(c)).join("."));
  choices.push(tag);
  return choices.find(s=>document.querySelectorAll(s).length === 1 && document.querySelector(s) === el);
}

function describe(el, action) {
  if (privateField(el) || el.isContentEditable || el.getRootNode() !== document || el.type === "file") return manual();
  const target = selector(el);
  if (!target) return manual();
  const step = { action, target, tag:el.localName, type:el.type || "" };
  if (action === "click") {
    step.label = (el.getAttribute("aria-label") || el.title || (el.localName === "input" ? "" : el.innerText) || "")
      .replace(/\s+/g," ").trim().slice(0,70);
    step.submit = !!el.form && el.type === "submit";
    if (!step.label || el.hasAttribute("download") || el.target === "_blank") return manual();
  }
  if (action === "fill" || action === "select") {
    const label=el.labels?.[0]?.cloneNode(true);
    label?.querySelectorAll("input,textarea,select,button,[contenteditable]").forEach(n=>n.remove());
    step.field=(el.getAttribute("aria-label") || label?.textContent?.trim() || el.placeholder || el.name || el.id || target)
      .replace(/\s+/g," ").slice(0,60);
  }
  if (action === "check") step.checked = el.checked;
  send(step);
}

window.addEventListener("click", e => {
  if (!enabled || !e.isTrusted) return;
  const first = e.composedPath()[0];
  if (picking) {
    e.preventDefault(); e.stopImmediatePropagation();
    picking=false;
    const node=first.closest?.("output,[role=status],[aria-live],[data-testid],p,td,section,div") || first;
    const sel=first.closest?.("input,textarea,select,button,a,[contenteditable]") ? "" : selector(first) || selector(node);
    ipcRenderer.send("ph:result-area",sel || "");
    return;
  }
  const el = first.closest?.("button,a[href],input,[role=button],[role=link],[onclick],select,textarea,label");
  if (!el) return manual();
  if (el.matches("select,textarea,label") || (el.localName === "input" && !["submit","button"].includes(el.type))) {
    if (el.type === "file") manual();
    return;
  }
  describe(el,"click");
},true);
window.addEventListener("input", e => {
  if (!enabled || !e.isTrusted) return;
  const el = e.composedPath()[0];
  if (el.localName === "select") return describe(el,"select");
  if (el.type === "checkbox") return describe(el,"check");
  if (!["text","search","email","tel","url","number","textarea"].includes(el.type)) return manual();
  describe(el,"fill");
},true);
window.addEventListener("keydown", e => {
  if (enabled && e.isTrusted && e.key === "Enter" && !e.isComposing) manual();
},true);

// Passive handoff context is independent of teaching a replayable demonstration.
// Keep this in the isolated preload. Do not expose the channels to the website.
(() => {
  if (window !== window.top) return;
  let logging=true, pending, timer, intent;
  let previous=new WeakMap();
  const emit=data=>{if(logging)ipcRenderer.send("ph:context",data);};
  const listen=(type,fn)=>window.addEventListener(type,e=>{
    if(logging && e.isTrusted)fn(e,e.composedPath()[0]);
  },{capture:true,passive:true});

  // A site cannot opt itself in to recording text, even by marking a field safe.
  const sensitive=/password|passcode|passwd|pwd|one.?time|otp|secret|credential|credit|card.?number|cc-|token|authorization|captcha|session|api.?key|email|e-mail|phone|mobile|username|(?:^|\W)pin(?:$|\W)|cvv|密码|口令|验证码|短信|密钥|令牌|安全码|手机号|电话|邮箱|账号|身份证|银行卡|信用卡|私钥/i;
  const unsafe=/[\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069]|[@<>\\]|\d{6,}|[A-Za-z0-9_-]{24,}|:\/\/|www\.|(?:ignore|disregard)\s|system\s*prompt|powershell|javascript:|忽略.{0,6}指令|执行.{0,6}命令/i;
  const clean=v=>{
    const s=String(v ?? "").trim();
    return s.length<=48 && !sensitive.test(s) && !unsafe.test(s) ? s.replace(/\s+/g," ") : "";
  };
  // Inspect only small control labels, excluding any embedded editors.
  function shortText(el){
    if(!el || el.isContentEditable || /^(input|select|textarea|form|body|html)$/.test(el.localName))return "";
    let text="",budget=12;
    function visit(node){
      budget--;
      if(node.nodeType===3)text+=node.nodeValue.slice(0,129);
      else if(node.nodeType===1 && !node.matches("script,style,svg,input,select,textarea,[contenteditable],[hidden],[aria-hidden=true],[data-ph-context=private],[data-ph-context=off]")){
        for(const child of node.childNodes){
          if(!budget || text.length>128)break;
          visit(child);
        }
      }
    }
    visit(el);
    return text.trim();
  }
  function info(el,button=false){
    if(!el?.getAttribute)return {};
    const aria=el.getAttribute("aria-label");
    const ref=el.getAttribute("aria-labelledby")?.split(/\s+/)[0];
    const associated=shortText(ref && document.getElementById(ref)) || shortText(el.labels?.[0]);
    const title=el.getAttribute("title");
    const meta=[el.type,el.name,el.id,el.autocomplete,el.placeholder,aria,associated,title,el.getAttribute("data-testid")].join(" ");
    if(el.closest('[data-ph-context="private"],[data-ph-context="off"]') ||
        /^(password|hidden|tel|email|url)$/i.test(el.type) || sensitive.test(meta))return {private:true};
    const name=aria || associated || title || (button?shortText(el):el.name || el.id || el.placeholder);
    return {name:clean(name)};
  }
  const editor=el=>el?.closest?.("input,select,textarea,[contenteditable]");
  function choice(el,field){
    if(el.type==="checkbox" || el.type==="radio")return el.checked?"checked":"unchecked";
    // The displayed option may contain a person's name. Limit it to business
    // categories, never the backend value, personnel or the entire option list.
    if(el.localName!=="select" || el.selectedOptions.length!==1 ||
        !/状态|类型|类别|优先级|区域|地区|分类|阶段|进度|级别|范围|排序|status|priority|region|category|stage|sort|^type$/i.test(field) ||
        /人员|姓名|用户|负责人|联系人|客户|经办|员工|user|owner|name|assignee/i.test(field))return;
    const label=clean(el.selectedOptions[0].label);
    if(/^[\p{L}\p{N} _.（）()-]{1,18}$/u.test(label))return label;
  }
  function baseline(el){
    if(!el || !(el.localName==="select" || /^(checkbox|radio)$/.test(el.type)))return;
    const field=info(el);
    if(!field.private)previous.set(el,choice(el,field.name));
  }
  function flush(){
    if(!pending)return;
    clearTimeout(timer);
    const field=info(pending);
    pending=null;
    emit(field.private?{action:"fill",state:"private"}:{action:"fill",field:field.name || "输入框",state:"changed"});
  }

  // sendInputEvent is trusted by Chromium. Match the announced input once,
  // plus activation events on that control. Never suppress an entire time range.
  const keys={Return:"Enter",Space:" ",Up:"ArrowUp",Down:"ArrowDown",Left:"ArrowLeft",Right:"ArrowRight",Prior:"PageUp",Next:"PageDown"};
  ipcRenderer.on("ph:intent",(_,next)=>{
    intent=next && logging ? {...next,at:performance.now(),focus:document.activeElement} : null;
  });
  function automated(e,el){
    const i=intent;
    if(!i || performance.now()-i.at>750)return false;
    if(i.kind==="mouse" && (e.type==="pointerdown" || e.type==="click")){
      if(!i.clicked && Math.abs(i.x-e.clientX)<=1 && Math.abs(i.y-e.clientY)<=1){
        i.target=el.closest?.("button,input") || el.closest?.("label")?.control || el;
        if(e.type==="click")i.clicked=true;
        return true;
      }
      return i.target===el && e.detail===0;
    }
    if(i.kind==="key" && e.type==="keydown" && !i.target &&
        (keys[i.key] || i.key)=== (e.key?.length===1?e.key.toUpperCase():e.key)){
      i.target=el;
      return true;
    }
    if(!i.used && (i.kind==="text" && e.type==="input" && (i.focus===el || i.focus===e.target) ||
        i.kind==="file" && el.type==="file" && e.type==="change")){
      i.used=true;
      return true;
    }
    if(!i.target)return false;
    if(e.type==="submit")return i.target.form===el || i.target.closest?.("form")===el;
    if(e.type==="click" && !e.detail)return i.target===el || !!el.form && el.form===i.target.form;
    return el===i.target && ["change","input","copy","paste","cut"].includes(e.type);
  }
  // A scripted .click() is untrusted but its checkbox change / submit can
  // still be trusted. Ignore just this control's synchronous default action.
  const scripted=new WeakSet();
  window.addEventListener("click",e=>{
    if(!logging || e.isTrusted)return;
    const target=e.composedPath()[0];
    const el=target.closest?.("label")?.control || target.closest?.("button,input");
    const next=el?.type==="submit"?el.form:/^(checkbox|radio)$/.test(el?.type)?el:null;
    if(!next)return;
    scripted.add(next);
    queueMicrotask(()=>scripted.delete(next));
  },{capture:true,passive:true});
  const control="button,a[href],summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=switch],[role=checkbox],[onclick],input[type=button],input[type=submit],input[type=reset]";
  listen("focusin",(_,el)=>baseline(editor(el)));
  listen("pointerdown",(e,el)=>{
    if(automated(e,el))return;
    flush();
    baseline(editor(el) || el.closest?.("label")?.control);
  });
  listen("click",(e,el)=>{
    mark();
    if(automated(e,el))return;
    flush();
    if(el.closest?.("[role=option]")){emit({action:"click",label:"列表选项"});return;}
    const button=el.closest?.(control);
    if(!button)return;
    const item=info(button,true);
    emit({action:"click",label:item.name || (item.private?"敏感控件":button.localName==="a"?"链接":"控件")});
  });
  listen("input",(e,el)=>{
    if(automated(e,el) || !(el.isContentEditable || el.matches?.("input,textarea")) ||
        /^(file|checkbox|radio|button|submit|reset)$/.test(el.type))return;
    if(pending && pending!==el)flush();
    pending=el;
    clearTimeout(timer);
    timer=setTimeout(flush,350);
  });
  listen("change",(e,el)=>{
    if(scripted.has(el) || automated(e,el))return;
    flush();
    const action=el.localName==="select"?"select":el.type==="file"?"file":/^(checkbox|radio)$/.test(el.type)?"check":"";
    if(!action)return;
    mark();
    const field=info(el);
    if(field.private){emit({action,state:"private"});return;}
    if(action==="file"){emit({action,field:field.name || "文件",state:"changed"});return;}
    const after=choice(el,field.name);
    emit({action,field:field.name || (action==="select"?"选项":"勾选框"),
      state:action==="check"?after:"changed",before:previous.get(el),after});
    previous.set(el,after);
  });
  listen("focusout",flush);
  listen("pagehide",flush);
  listen("visibilitychange",()=>{
    flush();
    emit({action:"visibility",state:document.visibilityState==="visible"?"visible":"hidden"});
  });
  listen("keydown",(e,el)=>{
    if(automated(e,el) || e.repeat || e.isComposing)return;
    if(el.localName==="select")baseline(el);
    let state;
    if(e.key==="Enter" || e.key==="Escape")state=e.key;
    else if((e.metaKey || e.ctrlKey) && /^[syzfrp]$/i.test(e.key))state="Ctrl+"+e.key.toUpperCase();
    if(!state)return;
    flush();mark();
    emit({action:"shortcut",state});
  });
  listen("submit",(e,form)=>{
    if(scripted.has(form))return;
    mark();
    if(automated(e,form))return;
    flush();
    emit({action:"submit",label:info(e.submitter,true).name || "表单"});
  });
  for(const action of ["paste","copy","cut","drag","drop"]){
    listen(action==="drag"?"dragstart":action,(e,el)=>{
      if(automated(e,el))return;
      flush();
      const field=info(editor(el));
      emit(field.private?{action,state:"private"}:{action,field:field.name || undefined});
    });
  }
  let wheelAt=-Infinity,direction;
  listen("wheel",e=>{
    const vertical=Math.abs(e.deltaY)>=Math.abs(e.deltaX);
    const delta=vertical?e.deltaY:e.deltaX;
    if(!delta || e.ctrlKey || !e.deltaMode && Math.abs(delta)<2)return;
    const state=vertical?(delta<0?"up":"down"):(delta<0?"left":"right");
    const now=performance.now();
    if(state!==direction || now-wheelAt>450){
      wheelAt=now;direction=state;
      emit({action:"wheel",state});
    }
  });

  // These are claims shown by the page, never proof of a successful transaction.
  // Watch only around an action, and emit fixed labels instead of receipt text.
  const status="output,[role=status],[role=alert],[aria-live=polite],[aria-live=assertive],[data-ph-result],.toast,.el-message,.ant-message,#toast,#notice,#result,#status,#message,#feedback,#out,#msg";
  const shown=new Set();
  let expiry;
  function feedback(el){
    if(!el.isConnected || el.closest('[aria-hidden=true],[aria-busy=true],[data-ph-context=private],[data-ph-context=off]'))return;
    const msg=shortText(el);
    if(!msg || msg.length>128)return;
    let state,label;
    if(/失败|出错|错误|无权限|超时|未保存|未提交|未成功|拒绝|\b(?:fail(?:ed|ure)?|error|denied|timeout|unsuccessful)\b/i.test(msg)){
      state="error";label="页面提示错误";
    }else{
      const hit=msg.match(/^(?:已(?:保存|提交|更新|删除|发送|上传)|(?:保存|提交|更新|删除|发送|上传|操作|处理|查询)成功)/);
      if(!hit && !/^(?:成功|saved|submitted|success(?:ful)?)\s*[!！。.]?$/i.test(msg))return;
      state="success";label=hit?"页面提示"+hit[0]:"页面提示成功";
    }
    if(shown.has(label) || !el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return;
    shown.add(label);
    emit({action:"feedback",state,label});
  }
  const observer=new MutationObserver(records=>{
    const seen=new Set();
    // Keep work bounded even when a virtualized grid replaces a whole subtree.
    let budget=56;
    function inspect(node){
      if(node.nodeType!==1 || budget<=0)return;
      budget--;
      if(node.matches(status))seen.add(node);
      else for(let c=node.firstElementChild;c && budget>0;c=c.nextElementSibling)inspect(c);
    }
    for(const m of records.slice(0,40)){
      const target=m.target.nodeType===1?m.target:m.target.parentElement;
      const area=target?.closest(status);
      if(area)seen.add(area);
      for(let j=0;j<Math.min(m.addedNodes.length,4);j++)inspect(m.addedNodes[j]);
      if(seen.size>=8)break;
    }
    seen.forEach(feedback);
  });
  function mark(){
    shown.clear();
    if(!expiry)observer.observe(document,{subtree:true,childList:true,characterData:true,attributes:true,
      attributeFilter:["hidden","aria-hidden","aria-busy"]});
    clearTimeout(expiry);
    expiry=setTimeout(()=>{observer.disconnect();expiry=null;},12000);
  }
  ipcRenderer.on("ph:flush",(_,id)=>{
    flush();
    ipcRenderer.send("ph:flushed",id);
  });
  ipcRenderer.on("ph:logging",(_,flag)=>{
    logging=flag===true;
    if(logging)return;
    clearTimeout(timer);
    clearTimeout(expiry);
    pending=intent=expiry=null;
    previous=new WeakMap();
    wheelAt=-Infinity;
    shown.clear();
    observer.disconnect();
  });
})();
