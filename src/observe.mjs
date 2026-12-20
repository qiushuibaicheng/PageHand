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

export function observePage(page) {
  const {wc,s} = page;
  const activity = s.activity;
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
    else if (e.type === "mouseWheel") activity.human("wheel",page.id);
  });
  wc.on("before-input-event", (_,e) => {
    if (!sending.has(wc) && e.type === "keyDown" && !e.isAutoRepeat) activity.human("key",page.id);
  });
  wc.ipc.on("ph:step",(event,step) => {
    if (activity.demoPage === page && event.senderFrame === wc.mainFrame) activity.append(page,step);
  });
}
