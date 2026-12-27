// A case describes observable behaviour. It cannot supply scripts, paths to write,
// browser flags, or a command other than the small set below.
import {setTimeout as delay} from "node:timers/promises";
import {randomUUID,createHash} from "node:crypto";
import {failWith,requiresReview} from "./activity.mjs";
import {enterStep} from "./progress.mjs";
import {isLoginUrl,ruleFor} from "./sites.mjs";
import {toSelector} from "./selector.mjs";
import {ensurePage} from "./session.mjs";
import {address} from "./navigation.mjs";

const types=["text","contains","count","visible","value","enabled","checked","read"];
function need(valid,reason){
  if(!valid)throw failWith("bad-case",reason);
}
function only(o,keys){
  need(o && typeof o==="object" && !Array.isArray(o) && Object.keys(o).every(k=>keys.includes(k)),"验收文件含未知字段，请检查任务和步骤。");
}
const simple=v=>typeof v==="string" && !!v.trim() && v.length<=300;
function limit(t){
  need(t==null || Number.isInteger(t) && t>0 && t<=60000,"timeout 需为 1 到 60000 毫秒。");
}
export function checkRules(rules){
  need(Array.isArray(rules) && rules.length>=1 && rules.length<=24,"每组需要 1 到 24 个验收条件。");
  for(const r of rules){
    only(r,["target",...types]);
    const keys=types.filter(k=>Object.hasOwn(r,k));
    need(simple(r.target) && keys.length===1,"每条条件需要 CSS target 和一种判断。");
    const key=keys[0],v=r[key];
    need(key==="read"?v===true:key==="count"?Number.isInteger(v) && v>=0:
      ["text","contains","value"].includes(key)?typeof v==="string" && v.length<=2000 && (key!=="contains" || !!v.trim()):
      typeof v==="boolean","验收条件 "+key+" 的值无效。");
  }
}
export function plan(data,override,current=false){
  only(data,["name","url","strict","steps","timeout"]);
  const url=override || data.url;
  need(simple(data.name) && data.name.length<=88,"验收用例需要简短的 name。");
  need(data.strict===undefined || typeof data.strict==="boolean","strict 必须为布尔值。");
  limit(data.timeout);
  const steps=[];
  if(!current){
    let u;
    try{u=address(url,{verification:true});}catch{}
    need(u,"请提供不含凭据的 HTTP、HTTPS、本地文件地址、内网主机名或 IP:端口。");
    steps.push({cmd:"open",args:{url:u,step:"打开验收页面"}});
  }
  need(Array.isArray(data.steps) && data.steps.length>=1 && data.steps.length<=80 && data.steps.at(-1)?.cmd==="assert","验收需有 1–80 步，最后一步必须是 assert。");
  for(const raw of data.steps){
    const cmd=raw?.cmd;
    need(["assert","fill","click","check","select"].includes(cmd),"不支持的验收步骤，请用 fill、click、check、select、assert。");
    const hasValue=["fill","select","check"].includes(cmd);
    only(raw,["cmd","step",...(cmd==="assert"?["checks","timeout","fresh"]:["target"]),...(hasValue?["value"]:[])]);
    const args={};
    if(raw.step!==undefined){
      need(simple(raw.step),"step 需要简短说明。");
      args.step=raw.step;
    }
    if(cmd==="assert"){
      limit(raw.timeout);
      checkRules(raw.checks);
      if(raw.fresh!==undefined){
        need(simple(raw.fresh) && ["click","select","fill","check"].includes(steps.at(-1)?.cmd),"fresh 需紧跟触发动作，并指定结果区域。");
        args.fresh=raw.fresh;
      }
      args.checks=raw.checks;
      args.timeout=raw.timeout ?? data.timeout ?? 4000;
    }else{
      need(simple(raw.target),"动作缺少 CSS target。");
      args.target=raw.target;
      if(hasValue){
        need(cmd==="check"?typeof raw.value==="boolean":typeof raw.value==="string" && raw.value.length<=4096,"动作缺少有效的 value。");
        if(cmd==="fill")args.text=raw.value;
        if(cmd==="select")args.value=raw.value;
        if(cmd==="check")args.off=!raw.value;
      }
    }
    steps.push({cmd,args});
  }
  need(steps.at(-1).args.checks.some(r=>!r.read),"最后一组至少要有一个明确的验收条件。");
  return {steps,goal:data.name,strict:data.strict!==false};
}

// Read one synchronous DOM snapshot for the whole group, so two observations
// from different render cycles cannot jointly pass.
// Observe a specified result region before a trigger. Equal text can be fresh if
// the page replaces its row. Ignore decoration attributes added by PageHand.
function watch(targets){
  const key="__phAcceptanceWatch";
  window[key]?.observer?.disconnect();
  delete window[key];
  if(!targets)return;
  const roots=()=>targets.flatMap(t=>[...document.querySelectorAll(t)]);
  const before=roots();
  const w={changed:false};
  w.observer=new MutationObserver(list=>{
    const now=roots();
    if(before.length!==now.length || before.some((n,i)=>n!==now[i]) ||
      list.some(m=>now.some(n=>n.contains(m.target)))){
      w.changed=true;
      w.observer.disconnect();
    }
  });
  w.observer.observe(document,{childList:true,subtree:true,characterData:true,attributes:true,attributeFilter:["aria-busy","data-revision"]});
  window[key]=w;
}

function readChecks({rules,watching}){
  const visible=e=>!!e && e.getClientRects().length>0 && e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
  const login=[...document.querySelectorAll('input[type=password]')].some(visible);
  if(login)return {login};
  const items=rules.map(rule=>{
    const {target}=rule;
    const test=Object.keys(rule).find(k=>k!=="target"),expected=rule[test];
    let list;
    try{list=document.querySelectorAll(target);}catch{return {target,invalid:true};}
    const e=list[0];
    const busy=[...list].some(n=>!!n.closest('[aria-busy=true]') || !!n.querySelector('[aria-busy=true]'));
    const base={target,test,expected};
    if(test==="count")return {...base,actual:list.length,busy,pass:!busy && expected===list.length};
    if(list.length>1 || (!e && test!=="visible"))return {...base,actual:null,matches:list.length,pass:false};
    if(test==="visible")return {...base,actual:visible(e),busy,pass:!busy && visible(e)===expected};
    if(!visible(e))return {...base,actual:null,hidden:true,pass:false};
    if(test==="value" && (/password|hidden|file/.test(e.type) || /password|passwd|token|otp|one-time|secret|cc-|验证码|密钥|密码/i.test([e.id,e.name,e.autocomplete,e.getAttribute("aria-label")].join(" "))))
      return {sensitive:true};
    const actual=test==="checked"?e.checked:test==="enabled"?!e.matches(":disabled,[aria-disabled=true]"):
      test==="value"?e.value:(e.innerText??e.textContent??"").trim();
    const pass=!busy && (test==="read"?!!actual:test==="contains"?actual.includes(expected):actual===expected);
    return {...base,actual:typeof actual==="string"?actual.slice(0,300):actual,pass,busy};
  });
  return {items,fresh:!watching || !!window.__phAcceptanceWatch?.changed};
}
function active(s,page){
  s.activity.assertFree();
  if(s.pages.get(s.active)?.page!==page)throw failWith("wrong-page","验收标签已改变，请检查现场。");
  if(isLoginUrl(page.url(),ruleFor(page.url())))throw failWith("need-login","请本人完成登录后再验收。");
  if(page.navigationError)throw failWith("offline","页面连接失败。");
  if(page.lastStatus>=400)throw failWith([401,403].includes(page.lastStatus)?"denied":"page-error","网页响应状态 "+page.lastStatus);
}
export async function assertPage(s,a){
  const rules=a.checks || [{target:a.target,text:a.expect}];
  checkRules(rules);
  limit(a.timeout);
  const {page}=await ensurePage(s);
  let until=Date.now()+(a.timeout ?? 4000);
  const selectors=rules.map(r=>({...r,target:toSelector(r.target)}));
  for(;;){
    until+=await s.activity.checkpoint();
    active(s,page);
    const {items,login,fresh}=await page.evaluate(readChecks,{rules:selectors,watching:!!s.audit?.watching});
    if(login)throw failWith("need-login","请本人完成登录后再验收。");
    active(s,page);
    if(items.some(i=>i.sensitive))throw failWith("password-field","验收不读取敏感字段。");
    if(items.some(i=>i.invalid))throw failWith("bad-case","请检查验收条件中的 CSS 选择器。");
    const pending=!!s.audit && page.traffic.some(t=>t.seq>s.audit.start && !t.done);
    if(fresh && !pending && items.every(i=>i.pass))return {checks:items,passed:true,fresh:s.audit?.watching?true:undefined};
    if(Date.now()>=until)return {ok:false,error:"assertion-failed",checks:items,pending,fresh,passed:false,
      message:!fresh?"未观察到本次操作引起的结果刷新，原值不算通过。":pending?"仍有本次请求未结束，暂不能判定。":"验收条件未全部满足，请对照 expected 和 actual。"};
    await delay(45);
  }
}

// Collect stable control metadata only. Text values and transient @e ids must
// never become parameters of a subsequent run.
function inspectControl(target){
  const nodes=document.querySelectorAll(target);
  if(nodes.length!==1)return {matches:nodes.length};
  const e=nodes[0];
  const unique=x=>document.querySelectorAll(x).length===1;
  const id=e.id?"#"+CSS.escape(e.id):"";
  const test=e.getAttribute("data-testid");
  const tid=test?'[data-testid="'+CSS.escape(test)+'"]':"";
  const name=e.getAttribute("name");
  const named=name?e.localName+'[name="'+CSS.escape(name)+'"]':"";
  const label=e.getAttribute("aria-label") || e.title || (e.localName==="input"?(/submit|button/.test(e.type)?e.value:""):e.innerText) || "";
  return {target:[tid,id,named,target].find(t=>t && unique(t)),tag:e.localName,type:e.type || "",
    login:[...document.querySelectorAll('input[type=password]')].some(n=>n.getClientRects().length && n.checkVisibility()),
    hidden:!e.getClientRects().length || !e.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}),
    label:label.trim().slice(0,90),disabled:e.matches(":disabled,[aria-disabled=true]"),
    submit:!!(e.form && e.type==="submit" || e.target==="_blank" || e.hasAttribute("download")),
    sensitive:/password|passcode|passwd|one-time|otp|secret|credit|cc-|token|验证码|口令|密码|密钥|短信|cvv|pin\b/i.test([e.type,e.name,e.id,e.autocomplete,e.placeholder,label].join(" "))};
}
export async function controlInfo(page,target){
  return page.evaluate(inspectControl,toSelector(target));
}
function guardControl(c,cmd){
  if(c.login)throw failWith("need-login","请本人完成登录后再验收。");
  if(!c.target || c.hidden || c.disabled)throw failWith("not-ready","验收控件缺失、重复、不可见或不可用，请先断言页面处于可操作状态。");
  if(c.sensitive || c.type==="file" || c.type==="hidden")throw failWith("review-required","验收不操作敏感字段和文件控件。");
  if(cmd==="check" && (c.tag!=="input" || c.type!=="checkbox") ||
     cmd==="select" && c.tag!=="select" ||
     cmd==="fill" && !["text","search","textarea","tel","url","number","email","date","datetime-local","time"].includes(c.type))
    throw failWith("review-required","验收控件类型与操作不符，请重新核对。");
  if(cmd==="click" && (requiresReview(c.label) || c.submit))throw failWith("review-required","此按钮可能提交或更改业务，请单独核对。");
}
function diagnostics(s,page){
  const a=s.audit;
  const traffic=page?.traffic?.filter(t=>t.seq>a.start)||[];
  const network=traffic.filter(t=>t.error || t.status>=400).map(({kind,method,status,error,endpoint})=>({kind,method,status,error,endpoint}));
  return {consoleErrors:a.errors,network,overflow:!!page && page.requestIndex-a.start>traffic.length};
}
function stay(s,page,a){
  active(s,page);
  const now=new URL(page.url());
  const expected=new URL(a.steps[0].cmd==="open"?a.steps[0].args.url:a.current);
  if(now.origin!==expected.origin || expected.protocol==="file:" && now.pathname!==expected.pathname ||
    a.current && now.href!==a.current)throw failWith("wrong-page","页面已离开预期范围，验收停止。");
  if(s.audit.tab && s.audit.tab!==page)throw failWith("wrong-page","标签发生变化，请检查现场。");
}
export async function verify(s,a,dispatch){
  const started=Date.now(),results=[];
  const report={name:a.goal,started:new Date(started).toISOString(),strict:a.strict,
    caseId:createHash("sha256").update(JSON.stringify(a.steps)).digest("hex").slice(0,16),results};
  let page,action,result,step=0,issues;
  s.audit={start:0,errors:[]};
  try{
    page=(await ensurePage(s)).page;
    s.audit.tab=page;
    s.audit.start=page.requestIndex;
    if(a.current){
      // Do not even type into earlier fields if the remembered button has
      // changed purpose since the preview. Check it again just before clicking.
      stay(s,page,a);
      const i=a.steps.findIndex(x=>x.cmd==="click");
      if(i<0)throw failWith("review-required","此经验不支持查询复用。");
      const c=await controlInfo(page,a.steps[i].args.target);
      a.recheck(i,{...c,disabled:false});
    }
    for(const {cmd,args} of a.steps){
      await s.activity.checkpoint();
      enterStep(s.activity,step++);
      const at=Date.now();
      action=cmd;
      if(cmd!=="open"){
        stay(s,page,a);
        if(cmd!=="assert"){
          const c=await controlInfo(page,args.target);
          guardControl(c,cmd);
          a.recheck?.(step-1,c);
          s.audit.control=c;
          const following=a.steps[step];
          if(following?.cmd==="assert" && (following.args.fresh || a.current && cmd==="click")){
            const targets=following.args.fresh?[following.args.fresh]:following.args.checks.map(c=>c.target);
            await page.evaluate(watch,targets);
            s.audit.watching=true;
          }
          stay(s,page,a);
        }
      }
      const r=await dispatch(cmd,args);
      s.audit.control=null;
      if(cmd==="assert" && s.audit.watching){
        await page.evaluate(watch);
        s.audit.watching=false;
      }
      if(!r || r.ok===false){result={ok:false,error:r?.error || "step-failed",message:r?.message || "操作失败",checks:r?.checks,fresh:r?.fresh,pending:r?.pending};break;}
      stay(s,page,a);
      results.push({step,cmd,ms:Date.now()-at,checks:r.checks,fresh:r.fresh});
      s.activity.setProgress({...s.activity.progress,done:step});
    }
    if(a.evidence && !s.activity.paused && page===s.pages.get(s.active)?.page){
      try{
        stay(s,page,a);
        if(await page.evaluate(()=>[...document.querySelectorAll('input[type=password]')].some(n=>n.getClientRects().length)))throw Error("登录页不留图");
        const shot=await dispatch("shot",{out:"verify-"+randomUUID()+".png"});
        report.screenshot=shot.path;
      }catch{report.evidenceError="未能保存截图，请检查现场。";}
    }
    await s.activity.checkpoint();
    if(!result){
      stay(s,page,a);
      issues=diagnostics(s,page);
      if(a.strict && (issues.consoleErrors.length || issues.network.length || issues.overflow))
        result={ok:false,error:"browser-errors",message:"本轮出现浏览器错误或请求记录不完整，请检查 diagnostics。"};
    }
    result??={message:"通过 "+results.filter(r=>r.checks).reduce((n,r)=>n+r.checks.length,0)+" 项浏览器验收条件。"};
  }catch(e){
    result={ok:false,error:e.code || "verify-failed",message:String(e.message).slice(0,300),
      ...(e.reason && e.code==="offline"?{reason:e.reason}:{})};
  }finally{
    if(s.audit.watching && page)await page.evaluate(watch).catch(()=>{});
    report.diagnostics=issues || diagnostics(s,page);
    delete s.audit;
  }
  const passed=result.ok!==false;
  return {...report,...result,ms:Date.now()-started,passed,
    ...(!passed?{failedStep:step || undefined,command:action || "preflight",next:"先核对失败条件、环境与错误。修复后用同一用例重新验收，勿盲目重发。"}:{})};
}
