// Electron emits before-*-event synchronously for sendInputEvent as well as
// physical input. Tag only the synchronous call. Never suppress a time interval.
const sending = new WeakSet();

export function agentInput(page, event) {
  const {wc,s} = page;
  if (s.activity?.running !== undefined) s.activity.assertFree();
  sending.add(wc);
  try { wc.sendInputEvent(event); }
  finally { sending.delete(wc); }
}

// Chromium marks injected input trusted too. Arm a single matching target in
// the isolated preload. Raw physical input is always handled independently.
export async function withIntent(page, intent, act) {
  const {wc,s}=page;
  if(!s.activity.journal?.enabled || !page.flushContext)return act();
  try {
    wc.send("ph:intent",intent);
    await page.flushContext();
    s.activity.assertFree();
    return await act();
  } finally {
    if(!wc.isDestroyed())wc.send("ph:intent",null);
  }
}

function watchContext(page,activity){
  const {wc}=page,journal=activity.journal;
  if(!journal)return;
  const setLogging=()=>{if(!wc.isDestroyed())wc.send("ph:logging",journal.enabled);};
  activity.on("logging",setLogging);
  wc.on("dom-ready",setLogging);
  wc.on("did-navigate",(_,url)=>journal.navigate(page.id,url));
  wc.on("did-navigate-in-page",(_,url,main)=>{if(main)journal.navigate(page.id,url);});
  wc.on("did-fail-load",(_,code,_desc,_url,main)=>{
    if(main && code!==-3)journal.add("page","load-error",page.id,"页面加载失败，请核对网络或权限");
  });
  wc.ipc.on("ph:context",(e,data)=>{
    if(wc.isDestroyed() || e.senderFrame!==wc.mainFrame || !data || !journal.enabled)return;
    journal.signal(page.id,data);
    if(["click","submit"].includes(data.action) && typeof data.label==="string" &&
      /提交|保存|办理|审批|发布|下单|支付|发送|submit|approve|send|publish|purchase/i.test(data.label)){
      // Short-lived, scoped to the same tab. Never persist request data or form values.
      page.manualWrite={title:data.label.trim(),at:Date.now()};
    }
    // A menu paste, drag or IME edit may arrive without a prior keydown.
    if(["fill","check","select","cut","paste","drop","file","submit"].includes(data.action)){
      if(!activity.paused)activity.human("edit",page.id);
      else {
        activity.revision++;
        activity.emit("update");
      }
    }
  });
  let seq=0;
  const waiting=new Map();
  wc.ipc.on("ph:flushed",(e,id)=>{
    if(!wc.isDestroyed() && e.senderFrame===wc.mainFrame)waiting.get(id)?.(true);
  });
  page.flushContext=()=>{
    if(!journal.enabled || wc.isDestroyed() || wc.getURL()==="about:blank")return Promise.resolve(true);
    if(wc.isLoadingMainFrame())return Promise.resolve(false);
    return new Promise(resolve=>{
      const id=++seq;
      const done=ok=>{clearTimeout(timer);waiting.delete(id);resolve(ok);};
      const timer=setTimeout(()=>done(false),120);
      waiting.set(id,done);
      try{wc.send("ph:flush",id);}catch{done(false);}
    });
  };
  wc.once("destroyed",()=>{
    activity.off("logging",setLogging);
    for(const done of waiting.values())done(false);
  });
}

export function observePage(page) {
  const {wc,s} = page;
  const activity = s.activity;
  watchContext(page,activity);
  const mode = () => {
    if (wc.isDestroyed()) return;
    const active = activity.demoPage === page;
    wc.send("ph:record",active,active && activity.picking);
    if (active || page.recording) {
      page.recording = active;
      wc.executeJavaScript(active ? "window.__phPlayback = {}; void 0" : "delete window.__phPlayback; void 0").catch(()=>{});
    }
  };
  activity.on("record",mode);
  wc.on("dom-ready",mode);
  wc.ipc.on("ph:result-area",(event,target)=>{
    if (activity.demoPage!==page || !activity.picking || event.senderFrame!==wc.mainFrame) return;
    activity.record("verify",target);
    if (!target) { activity.notice="请重新选择唯一的结果区域"; activity.emit("update"); }
  });
  wc.on("console-message",event => {
    if (activity.demoPage === page && /^\[pagehand\] (confirm|prompt)/.test(event.message || "")) {
      activity.append(page,{action:"manual"});
    }
  });
  wc.once("destroyed",() => activity.off("record",mode));
  wc.on("before-mouse-event", (_,e) => {
    if (sending.has(wc)) return;
    if (e.type === "mouseDown") activity.human("click",page.id);
    else if (e.type === "mouseWheel") {
      page.sizeRevision=(page.sizeRevision||0)+1;
      activity.human("wheel",page.id);
    }
  });
  wc.on("before-input-event", (_,e) => {
    if (!sending.has(wc) && e.type === "keyDown" && !e.isAutoRepeat) activity.human("key",page.id);
  });
  wc.ipc.on("ph:step",(event,step) => {
    if (activity.demoPage === page && event.senderFrame === wc.mainFrame) activity.append(page,step);
  });
}
