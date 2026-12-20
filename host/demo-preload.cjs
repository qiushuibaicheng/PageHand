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
