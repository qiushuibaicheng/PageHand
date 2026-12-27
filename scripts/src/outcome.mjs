import {failWith} from "./activity.mjs";

const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const autoAreas="output,[role=status],[role=alert],[aria-live],#result,#out,#receipt,#file,#message,#files,[data-ph-result]";
export const hints={
  denied:"当前身份没有权限，请核对账号或申请权限。",
  offline:"连接中断，请检查网络。先查收件或办理记录，再决定是否重试。",
  failed:"页面报告失败，请核对页面提示。",
  pending:"仍在等待结果，请先核对页面，不要重复提交。",
  unknown:"未核实本次结果。请核对页面的新增内容或指定核验区域。",
  mismatch:"返回内容与本次期望不符，请核对对象，勿直接重试。",
  empty:"本次查询没有找到记录。",
  verified:"已匹配文字，请核对范围与同一条记录。",
  selected:"文件已选中，未核实接收。请查看收件记录或完成提示。",
  received:"页面已给出本次接收回执。"
};
export function failureSignal(requests) {
  if(requests.some(r=>[401,403].includes(r.status))) return "denied";
  if(requests.some(r=>r.error && !r.error.includes("ABORTED"))) return "offline";
  if(requests.some(r=>r.status>=400)) return "failed";
}
export async function ensureRecordable(page) {
  if (!page?.wc) throw failWith("no-page","先打开待演示的页面。");
  if ([401,403].includes(page.lastStatus)) throw failWith("denied",hints.denied);
  if (page.lastStatus>=400) throw failWith("page-error","页面返回 "+page.lastStatus+"，请检查地址。");
  if (page.navigationError) throw failWith("offline",hints.offline);
  const ready=await page.evaluate(()=>!!document.body && document.readyState!=="loading" &&
    !document.getElementById("main-frame-error") &&
    !!document.querySelector("input,textarea,button,select,[role=button],[role=link],a[href],[onclick],label,[contenteditable],iframe"));
  if (!ready) throw failWith("not-ready","页面还没有可录制的控件。请等待加载或检查网址、网络与权限。");
}

// Only a change since the action counts. Descendant text replacement can produce
// an identical string on a deliberate refresh, which still counts as a fresh reply.
function observeAreas({selector,start,stop}) {
  const key="__phResultWatch";
  if(stop || start) {
    window[key]?.observer?.disconnect();
    delete window[key];
    if(stop)return;
  }
  const visible=node=>node.getClientRects().length && getComputedStyle(node).visibility!=="hidden";
  const read=node=>(node.innerText || "").trim().replace(/\s+/g," ").slice(0,400);
  const nodes=Array.from(document.querySelectorAll(selector)).filter(n=>!n.matches("input,select,textarea,[contenteditable]")).slice(0,40);
  if (start) {
    const before=new Map(nodes.map(n=>[n,read(n)])),changed=new WeakSet();
    const observer=new MutationObserver(batch=>{
      for (const change of batch) {
        const node=change.target.nodeType===1 ? change.target:change.target.parentElement;
        const area=node?.closest(selector);
        if (area && (change.type==="characterData" || [...change.addedNodes,...change.removedNodes].some(n=>n.textContent?.trim()))) changed.add(area);
      }
    });
    observer.observe(document.documentElement,{childList:true,subtree:true,characterData:true});
    window[key]={before,changed,observer};
    return nodes.length;
  }
  const w=window[key];
  if(!w)return [];
  return nodes.filter(n=>visible(n) && (w.changed.has(n) || w.before.get(n)!==read(n))).map(read).filter(Boolean);
}

export async function startWatch(page,options={}) {
  const selector=options.verify || autoAreas;
  let count;
  try {count=await page.evaluate(observeAreas,{selector,start:true});}
  catch {throw failWith("bad-verify","核验区域无效，请重新选择一个结果区域。");}
  if(options.verify && count>1) {
    await stopWatch(page);
    throw failWith("bad-verify","核验区域不唯一，请选择单个结果区域。");
  }
  return {selector,explicit:!!options.verify,seq:page.requestIndex,expect:options.expect?.replace(/\s+/g," ").trim(),timeout:options.timeout};
}
export async function stopWatch(page) {
  if(!page.wc.isDestroyed()) await page.evaluate(observeAreas,{stop:true}).catch(()=>{});
}
function includesValue(text,value){
  if (!value) return false;
  if (!/^[a-z0-9_-]+$/i.test(value)) return text.includes(value);
  return text.split(/[^a-z0-9_-]+/i).includes(value);
}
function assess(texts,requests,watch,upload,values) {
  const issue=failureSignal(requests);
  const pending=requests.some(r=>!r.done && !r.error);
  if(issue) return issue;
  const text=texts.join(" ");
  if(/无权限|没有权限|拒绝访问|权限不足|未授权|无.{0,6}权限|forbidden|access denied/i.test(text))return "denied";
  if(/网络中断|网络异常|连接已?断开|离线|断网|offline|network error/i.test(text))return "offline";
  if(/失败|出错|已拒绝|已取消|未收到|未接收|未上传|未完成上传|not (?:received|uploaded)|failed|error\b/i.test(text))return "failed";
  if(pending || /正在(查询|上传|加载|提交|请求)|查询中|上传中|加载中|请稍候|loading|uploading/i.test(text)) return "pending";
  if(!upload && /未找到|查无|暂无数据|无匹配|没有找到|no results|not found/i.test(text))return "empty";
  if(!text)return "unknown";
  if (upload && !requests.some(r=>r.done && r.status>=200 && r.status<300))return "selected";
  if(watch.expect) return texts.some(t=>includesValue(t,watch.expect))?(upload?"received":"verified"):"mismatch";
  if(upload) return /已收到|接收成功|上传成功|上传完成|upload(?:ed| complete| successful)|file received/i.test(text)?"received":"selected";
  if(values.length && texts.some(t=>values.some(v=>includesValue(t,v))))return "verified";
  return "unknown";
}
export async function finishWatch(page,watch,{upload=false,values=[]}={}) {
  const end=Date.now()+Math.min(60000,Math.max(100,watch.timeout || 5500));
  const began=Date.now();
  let state,requests=[],texts=[],last="",since=0;
  while(true) {
    page.s.activity.assertFree();
    if (page.s.active!==page.id || page.wc.isDestroyed()) {state="unknown";texts=[];break;}
    texts=await page.evaluate(observeAreas,{selector:watch.selector}).catch(()=>[]);
    page.s.activity.assertFree();
    requests=page.traffic.filter(r=>r.seq>watch.seq);
    state=assess(texts,requests,watch,upload,values);
    const now=Date.now();
    if(["denied","offline","failed"].includes(state))break;
    const fingerprint=state+JSON.stringify(texts);
    if(last!==fingerprint){since=now;last=fingerprint;}
    const definite=["verified","received","empty"].includes(state);
    const wait=watch.explicit || watch.expect || state==="pending";
    if(now>=end || (definite && now-since>=35) || (!wait && !definite && now-began>=125)) break;
    if(now-began>160 && !page.s.activity.progress?.waiting) {
      page.s.activity.setProgress({...page.s.activity.progress,waiting:true,message:upload?"等待接收回执":"动作已发出，等待网页返回结果"});
    }
    await sleep(now-began<175?40:90);
  }
  if(upload && state==="unknown")state="selected";
  const receipt={state,level:upload?"upload":"text",verified:["verified","received","empty"].includes(state),message:hints[state],
    text:texts.join(" · ").slice(0,360) || undefined,requests:requests.length,
    response:requests.map(r=>r.status || (r.error?"offline":"pending"))};
  const failed=["offline","denied","failed","mismatch"].includes(state) ||
    (!receipt.verified && (watch.explicit || !!watch.expect || state==="pending"));
  return {receipt,next:receipt.message,...(failed?{ok:false,error:"result-"+state,message:receipt.message}:{})};
}
