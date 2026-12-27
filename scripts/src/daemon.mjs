/**
 * 守护进程：持有浏览器 + 登录态 + 当前页，对外只开一个回环地址的 JSON 端点。
 *
 * 为什么要常驻：每条命令重启一次浏览器要 1.5–3 秒，Agent 一次流程 20 条命令就是 1 分钟，
 * 而且窗口会闪。常驻之后每条命令 20–80ms，窗口一直开着——**用户能看见它正在做什么**，
 * 也能随时接手登录。
 */
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PKG_ROOT, VERSION, dirs, ensureDir, home, readJson, writeJson, truncate } from "./util.mjs";
import { assetURL } from "./assets.mjs";
import { fullTrust } from "./network-mode.mjs";
import { upload, download } from "./files.mjs";
import { taskStart, taskEnd,flowCommand,trackable,enterStep } from "./progress.mjs";
import { ensureRecordable } from "./outcome.mjs";
import { failWith } from "./activity.mjs";
import {resolveTarget} from "./session.mjs";
import {workbench} from "./workbench.mjs";
import { replay } from "./replay.mjs";
import { validateSteps } from "./run.mjs";
import { ensurePage, ensureContext, closeSession, newSession, pageList, probeTarget, closeBrowser, browserInfo, quitHost, engineName, engineDiagnostics, doOpen, doClick, doFill, doType, doPress, doHover, doSelect, doCheck, doScroll, doEval, doWait, doText, doAttr, doCount, doShot } from "./browser.mjs";
import { snapshot, find } from "./snapshot.mjs";
import { diagnose } from "./diag.mjs";
import { classify, isPasswordField, denyPassword, denyDestructive } from "./guard.mjs";
import { ruleFor, isLoginUrl, judgeByCookies, looksLikeLoginWall, SITES } from "./sites.mjs";
import { toSelector } from "./selector.mjs";

import {plan,verify,assertPage} from "./verify.mjs";
import {memoryCommand,startPath,traceStep,endPath} from "./experience.mjs";


/* --------------------------------------------------------------- 参数 / 状态 */
const argv = process.argv.slice(2);
function flag(name, fallback) {
  var i = argv.indexOf("--" + name);
  return i === -1 ? fallback : argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith("--") ? argv[i + 1] : true;
}

const profile = String(flag("profile", "default"));
const wantPort = Number(flag("port", 0)) || 0;
const attachRaw = flag("attach", "");
const cfg = {
  fullTrust,
  profile: profile,
  headless: !!flag("headless", false),
  channel: String(flag("channel", "msedge")),
  // --attach 不给值就当 9222（Edge 默认的调试端口）
  attach: attachRaw === true ? "9222" : String(attachRaw || ""),
  timeout: Number(flag("timeout", 15000)) || 15000,
};

const session = newSession(cfg);
const token = crypto.randomBytes(16).toString("hex");
const runDir = ensureDir(dirs.runtime(profile));
const daemonFile = path.join(runDir, "daemon.json");
const logFile = path.join(runDir, "daemon.log");

function log(line) {
  var msg = new Date().toISOString() + " " + line + "\n";
  try {
    fs.appendFileSync(logFile, msg);
  } catch {
    /* 日志写不了不该影响干活 */
  }
}

/* --------------------------------------------------------------- 命令串行化 */
let chain = Promise.resolve();
let queued = 0;
function serial(fn) {
  queued++;
  var p = chain.then(fn, fn).finally(()=>{queued--;});
  chain = p.then(
    function () {},
    function () {}
  );
  return p;
}

/* ------------------------------------------------------------------ 登录态 */
async function loginState(preferUrl) {
  await ensureContext(session);
  var rec = await ensurePage(session);
  var page = rec.page;
  var url = preferUrl || page.url();
  var rule = ruleFor(url);
  var out = {
    site: rule ? rule.name : "",
    host: (function () {
      try {
        return new URL(url).hostname;
      } catch {
        return "";
      }
    })(),
    url: url,
    rule: rule ? rule.id : "",
    loginUrl: rule ? rule.loginUrl : "",
    loggedIn: null,
    by: "",
    needsUser: false,
    message: "",
  };

  if (rule) {
    var all = await session.context.cookies().catch(function () {
      return [];
    });
    var mine = all.filter(function (c) {
      var d = String(c.domain || "").replace(/^\./, "");
      return rule.hosts.some(function (h) {
        return d === h || d.endsWith("." + h);
      });
    });
    var byCookie = judgeByCookies(rule, mine);
    if (byCookie !== null) {
      out.loggedIn = byCookie;
      out.by = "cookie:" + (byCookie ? "有 " + rule.cookies[0] : "没有 " + rule.cookies[0]);
    }
  }

  if (out.loggedIn === null) {
    if (isLoginUrl(url, rule)) {
      out.loggedIn = false;
      out.by = "url:在登录页";
    } else {
      var snap = await snapshot(page, { limit: 60, textLimit: 0 }).catch(function () {
        return null;
      });
      out.loggedIn = snap ? !looksLikeLoginWall(snap) : null;
      out.by = "page:页面上没有密码墙";
    }
  }

  if (out.loggedIn === false) {
    out.needsUser = true;
    out.message = rule
      ? "这个站（" + rule.name + "）现在是未登录状态。先 ph login open 打开登录页，你自己登录，然后 ph login done。"
      : "看起来还没登录。先 ph login open，你自己在那个窗口里登录，完了 ph login done。";
  }
  return out;
}

/* ------------------------------------------------------------------ 分发 */
const marked=new Set(["click","fill","type","hover","check","select","upload","download"]);
async function dispatch(cmd,a) {
  const before=session.activity.denials;
  const initialPage=session.active;
  const wasPaused=session.activity.paused;
  const page=marked.has(cmd)?session.pages.get(session.active)?.page:null;
  const cue=page?.wc?{cmd}:null;
  if(cue)page.cue=cue;
  let success=false;
  try {
    if(session.tracing){
      try{await traceStep(session,cmd,a);}catch{session.pathDraft=null;session.tracing=false;}
    }
    const result=await execute(cmd,a);
    if(session.activity.pendingConsent)await session.activity.pendingConsent;
    if (cmd!=="task" && before!==session.activity.denials && !result?.error) throw failWith("confirmation-declined","未获本人批准，已取消网页确认。请核对页面后再操作。");
    success=result?.ok!==false;
    return result;
  } catch(e) {
    if(before!==session.activity.denials) throw failWith("confirmation-declined","未获本人批准，已拒绝网页确认。");
    throw e;
  } finally {
    if(!wasPaused || cmd==="resume"){
      const target=["open","goto","use","tab"].includes(cmd)?session.active:["close-page","eval"].includes(cmd)?a?.page||initialPage:initialPage;
      session.activity.journal?.agent(cmd,target,success && !session.activity.paused,cue?.label);
    }
    if(cue && page.cue===cue){
      page.cue=null;
      if(cue.uid && !page.wc.isDestroyed()){
        const state=session.activity.effects===false?"":success && !session.activity.paused?"ok":"warn";
        // Send without waiting for animation or for the next document to load.
        const js="if(window.__phHit?.uid==="+JSON.stringify(cue.uid)+")window.__phHit.paint?.("+JSON.stringify(state)+");void 0";
        page.wc.executeJavaScript(js).catch(()=>{});
      }
    }
  }
}
// Investigate a second tab during a takeover without changing focus, selecting
// a replacement if it vanished, scrolling to the element or touching its values.
async function inspectTab(cmd,a){
  const rec=session.pages.get(a.page);
  if(!rec || rec.page.isClosed() || rec.page.isUsable?.()===false)
    throw failWith("no-such-page","目标标签不存在或已关闭。请用 pages 确认标签。");
  const page=rec.page;
  let result;
  if(cmd==="snap")result=await snapshot(page,snapOptions(a));
  else if(cmd==="find")result=await find(page,a.text,{limit:200,textLimit:0});
  else {
    if(!a.target)throw bad("请指定要核对的目标。");
    const sc=resolveTarget(page,a.target);
    result=await sc.page.evaluate(({cmd,sel,name})=>{
      const nodes=window.__phList(sel);
      if(cmd==="count")return {count:nodes.length};
      const node=nodes[0];
      if(!node)return null;
      if(cmd==="attr")return {name,value:node.getAttribute(name)};
      return {text:String(node.innerText||node.textContent||"").trim()};
    },{cmd,sel:sc.sel,name:a.name});
    if(!result)throw failWith("not-found","指定标签上没有对应的目标，请先读取该标签的 snap。");
  }
  return {...result,pageId:rec.id,active:session.active};
}
function snapOptions(a){
  return {limit:a.limit||150,textLimit:a.text===false?0:a.textLimit??300,maxTokens:a.budget||900};
}
async function execute(cmd, a) {
  a = a || {};
  const activity = session.activity;
  if (["verify","assert","memory","upload","download","events","resume","record","replay","kb","task","flow"].includes(cmd) && engineName() !== "electron") {
    throw bad("该功能需要 PageHand 自带的 Electron 引擎。");
  }
  if(a.page!==undefined && !["use","close-page","eval"].includes(cmd) && engineName()==="electron"){
    if(!["snap","find","text","attr","count"].includes(cmd))throw bad("此命令不能使用 --page。需要操作时先确认控制权，再用 use 切换标签。");
    return inspectTab(cmd,a);
  }
  activity.guard(cmd,a,session.active);
  switch (cmd) {
    case "verify":return verify(session,a,dispatch);
    case "assert":return assertPage(session,a);
    case "memory":return a.action==="use" && a.execute?verify(session,a,dispatch):memoryCommand(session,a);
    case "kb": case "task": return workbench(session,cmd,a,dispatch);
    case "flow":return flowCommand(activity,a);
    case "events": return activity.events(a.since,a.limit);
    case "resume": return activity.resume(a.since);
    case "record": {
      const page = a.action === "start" ? (await ensurePage(session)).page : null;
      if (page) {await ensureRecordable(page);if(session.active!==page.id) throw bad("活动标签已变化，请重新选择。");}
      return activity.record(a.action,a.name,page,a);
    }
    case "replay": return replay(session,a,dispatch);
    case "upload":
    case "download": {
      if (!a.target) throw bad("请指定文件控件或按钮。");
      const rec = await ensurePage(session);
      const info = await probeTarget(session,a.target,a);
      const risk = classify(info);
      if (risk) return denyDestructive(info,risk);
      if (isPasswordField(info)) return denyPassword(info);
      const initial=rec.page.requestIndex;
      const trigger = async () => {
        activity.assertFree();
        if (session.active !== rec.id) throw bad("当前标签已改变。");
        return doClick(session,a.target,a,info);
      };
      try {
        return await (cmd === "upload" ? upload : download)(rec.page,a,trigger);
      } catch(error) {
        const requests=rec.page.requestIndex-initial;
        const requested=requests>0;
        const local=cmd==="download"?"未保存新文件":!requested && !activity.progress?.selected?"未交付新文件":"请先检查网页的收件记录";
        const details={requested,requests,local};
        activity.setProgress({...activity.progress,...details,file:true});
        if (error.code==="EACCES" || error.code==="EPERM") error=failWith("file-permission","请检查文件和文件夹读写权限。");
        return {...await fail(error,cmd,a),...details};
      }
    }
    case "run": {
      try { validateSteps(a.steps); } catch (error) { throw bad(error.message); }
      const results = [];
      for (const step of a.steps) {
        const result = await (async () => {
          await activity.checkpoint();
          enterStep(activity,results.length);
          const args = step.cmd === "wait" ? {...step.args,interrupt:true} : step.args;
          return dispatch(step.cmd,args);
        })().catch(error => fail(error, step.cmd, step.args));
        if (result?.ok === false) return { ...result, failedStep: results.length + 1, command: step.cmd, results };
        results.push(result);
        activity.setProgress({...activity.progress,done:results.length,waiting:false,message:"已执行 "+results.length+" 步",
          ...(step.cmd==="download"?{path:result.path,file:true,requests:result.requests}:{}),
          ...(step.cmd==="upload"?{receipt:result.receipt,file:true,requests:result.receipt?.requests}:{})});
      }
      return { results };
    }
    case "ping":
      return { pong: true, version: VERSION, pid: process.pid };

    case "status": {
      var st = {
        version: VERSION,
        activity: activity.status(),
        pid: process.pid,
        profile: profile,
        home: home(),
        profileDir: dirs.profile(profile),
        headless: cfg.headless,
        channel: cfg.channel,
        engine: engineName(),
        fullTrust,
        mode: session.mode,
        attach: cfg.attach || "",
        browser: session.context ? "up" : "down",
        browserProcess: browserInfo(profile),
        pages: session.context ? await pageList(session) : [],
        active: session.active,
        startedAt: session.startedAt,
      };
      // edge：已经有浏览器进程时，连上去才能回答"现在在哪个页面"。
      // electron：宿主就是浏览器，status 不该顺手开一个新窗口（那会在你桌面上冒一个空白窗）。
      if (engineName() === "edge" && !session.context && (browserInfo(profile) || cfg.attach)) {
        await ensurePage(session).catch(function () {});
      }
      if (session.context) {
        var rec = await ensurePage(session);
        st.url = rec.page.url();
        if(rec.page.navigationIssue)st.navigation=rec.page.navigationIssue;
        st.title = await rec.page.title().catch(function () {
          return "";
        });
      }
      return st;
    }

    case "open":
    case "goto": {
      if (!a.url) throw bad("缺少 url");
      return doOpen(session, String(a.url), a);
    }
    case "back": {
      var r1 = await ensurePage(session);
      await r1.page.goBack({ timeout: a.timeout || 20000 });
      return { url: r1.page.url() };
    }
    case "forward": {
      var r2 = await ensurePage(session);
      await r2.page.goForward({ timeout: a.timeout || 20000 });
      return { url: r2.page.url() };
    }
    case "reload": {
      var r3 = await ensurePage(session);
      await r3.page.reload({ timeout: a.timeout || 30000 });
      return { url: r3.page.url() };
    }

    case "pages":
      await ensurePage(session); // 连上去才能看到浏览器里已经开着的标签页
      return { pages: await pageList(session), active: session.active };

    case "use": {
      if (!a.page) throw bad("缺少 page");
      var rec = session.pages.get(a.page);
      if (!rec) return { ok: false, error: "no-such-page", message: "没有这个页面 id，先 ph pages 看清单。" };
      session.active = rec.id;
      rec.page.activate?.();
      return { ok: true, active: rec.id, url: rec.page.url() };
    }

    case "tab": {
      var t = await ensurePage(session);
      await session.context.newPage();
      return { ok: true, pages: await pageList(session) };
    }

    case "close-page": {
      var target = a.page ? session.pages.get(a.page) : (await ensurePage(session));
      if (!target) return { ok: false, error: "no-such-page" };
      await target.page.close();
      return { ok: true, closed: target.id, pages: await pageList(session) };
    }

    case "snap": {
      var pg = await ensurePage(session);
      // 默认正文只给 300 字摘要；--text-limit 放大，--no-text 关掉
      return snapshot(pg.page,snapOptions(a));
    }

    case "find": {
      var pf = await ensurePage(session);
      return find(pf.page, a.text, { limit: 200, textLimit: 0 });
    }

    case "click": {
      if (!a.target) throw bad("缺少目标（@e7 或选择器）");
      var info = await probeTarget(session, a.target, a);
      if (info) {
        var hit = classify(info);
        if (hit && !a.force) return denyDestructive(info, hit);
      }
      const {page}=await ensurePage(session);
      const title=info?.name || a.target;
      const key=JSON.stringify([page.url(),title]);
      const write=/提交|保存|办理|审批|发布|下单|支付|发送|submit|approve|send|publish|purchase/i.test(title) || !!classify(info);
      if(write && !a.retry && page.manualWrite?.title===title.trim() && Date.now()-page.manualWrite.at<60000) {
        throw failWith("repeat-review","人刚在这个标签触发了同名操作，本次未再点击。先核对业务记录，确实需要再做时加 --retry。");
      }
      if(write && page.lastWrite?.key===key && Date.now()-page.lastWrite.at<60000 && !a.retry) {
        throw failWith("repeat-review","刚触发过相同操作，本次未再点击。请核对业务记录，确需重试时再加 --retry。");
      }
      const denied=activity.denials;
      const result=await doClick(session,a.target,a,info);
      if(write && denied===activity.denials)page.lastWrite={key,at:Date.now()};
      return result;
    }

    case "fill":
    case "type": {
      if (!a.target) throw bad("缺少目标（@e7 或选择器）");
      if (a.text === undefined) throw bad("缺少要填的内容");
      var info2 = await probeTarget(session, a.target, a);
      if (isPasswordField(info2) && !a.allowPassword) return denyPassword(info2);
      return cmd === "fill" ? doFill(session, a.target, a.text, a) : doType(session, a.target, a.text, a);
    }

    case "press":
      if (!a.key) throw bad("缺少 key，比如 Enter / Escape / PageDown");
      return doPress(session, String(a.key));

    case "hover":
      return doHover(session, a.target, a);
    case "select":
      return doSelect(session, a.target, a.value);
    case "check":
      return doCheck(session, a.target, a);
    case "scroll":
      return doScroll(session, a);
    case "text":
      return doText(session, a.target);
    case "attr":
      return doAttr(session, a.target, a.name);
    case "count":
      return doCount(session, a.target);
    case "eval":
      if (a.js === undefined) throw bad("缺少 js");
      return doEval(session, a.js, a);
    case "wait":
      return doWait(session, {...a,interrupt:!!activity.progress && !activity.progress.finished});
    case "shot":
      return doShot(session, a);
    case "diag": {
      var pd = await ensurePage(session);
      return diagnose(pd.page, { target: a.target || "", name: a.name || "" });
    }

    case "net": {
      var pn = await ensurePage(session);
      var buf = pn.buf.failed.slice();
      if (a.filter) buf = buf.filter(function (x) { return x.url.indexOf(a.filter) !== -1; });
      return { url: pn.page.url(), navigation: pn.page.navigationIssue || undefined, failed: buf.slice(-(a.limit || 30)) };
    }

    case "console": {
      var pc = await ensurePage(session);
      var logs = pc.buf.console.slice();
      if (a.errors) logs = logs.filter(function (x) { return x.type === "error" || x.type === "pageerror"; });
      return { url: pc.page.url(), logs: logs.slice(-(a.limit || 30)) };
    }

    case "login": {
      var action = a.action || "check";
      if (action === "check") return loginState(a.url);
      if (action === "open") {
        var pl = await ensurePage(session);
        var lrule = ruleFor(pl.page.url());
        var targetUrl = a.url || (lrule && lrule.loginUrl) || pl.page.url();
        var opened = await doOpen(session, targetUrl, { newTab: true, waitUntil: "domcontentloaded" });
        return {
          ok: true,
          opened: opened,
          needsUser: true,
          message:
            "登录页已经在窗口里打开了（" + targetUrl + "）。请你直接在那个窗口里登录——口令不经过我。" +
            "看到登录成功之后就执行 ph login done。",
        };
      }
      if (action === "done") {
        var now = await loginState(a.url);
        return now.loggedIn
          ? { ok: true, loggedIn: true, by: now.by, message: "已登录，会话留在这个 profile 里了，下次启动还在。" }
          : { ok: false, error: "still-not-logged-in", loggedIn: false, by: now.by, message: "还是没登进去。窗口还开着，继续登，完了再 ph login done。" };
      }
      throw bad("login 只支持 check / open / done");
    }

    case "sites":
      return {
        sites: SITES.map(function (s) {
          return { id: s.id, name: s.name, hosts: s.hosts, loginUrl: s.loginUrl, cookies: s.cookies.map(function (c) { return c ? "有/无" : ""; }) };
        }),
      };

    case "close-browser":
      return closeBrowser(profile);

    case "doctor": {
      return {
        node: process.version,
        home: home(),
        profileDir: dirs.profile(profile),
        profileExists: fs.existsSync(dirs.profile(profile)),
        writable: (function () {
          try {
            fs.accessSync(runDir, fs.constants.W_OK);
            return true;
          } catch {
            return false;
          }
        })(),
        browser: session.context ? "up" : "down",
        browserProcess: browserInfo(profile),
        engine: engineName(),
        fullTrust,
        engineInfo: engineDiagnostics(profile),
        mode: session.mode,
        channel: cfg.channel,
        config: cfg,
        version: VERSION,
      };
    }

    case "stop":
      return { stopping: true };

    default:
      throw bad("不认识的命令： " + cmd);
  }
}

function bad(msg) {
  var e = new Error(msg);
  e.code = "bad-request";
  return e;
}

/** 统一的失败处理：能诊断就诊断，登录墙优先归因于"没登录"而不是"选择器坏了" */
async function fail(error, cmd, args) {
  var msg = String((error && error.message) || error);
  var looksLikeNotFound = /找不到目标|看不见|Timeout|waiting for|locator\.|strict mode/i.test(msg);
  var base = {
    ok: false,
    error: (error && error.code) || "failed",
    cmd: cmd,
    message: truncate(msg, 600),
    target: args && args.target ? args.target : undefined,
  };

  if (error?.reason && error.code==="offline") base.reason=error.reason;
  if (!looksLikeNotFound || args?.page) return base;

  try {
    var rec = await ensurePage(session);
    var diag = await diagnose(rec.page, { target: args && args.target ? args.target : "" });
    base.diag = diag;
    if (diag.onLoginPage || diag.loginWall) {
      base.error = "need-login";
      base.needLogin = true;
      base.message = "这一步没做成，因为当前是登录墙，不是选择器的问题。";
      base.next = "ph login open → 用户自己登录 → ph login done → 重跑这一步";
      return base;
    }
    // 看得见的问题：目标在，只是不可见。别把它说成"找不到"，也别建议换个选择器
    // ——真正的修法是从可见清单里挑，或者确认无误后加 --force。
    if (base.error === "not-visible") {
      var inputs = diag.inputs || [];
      if (inputs.length) {
        base.next = "页面上能填的只有这几个： " + inputs.map(function (c) {
          return "@" + c.ref + "（" + (c.name || c.tag) + "）";
        }).join("、") + "；换成其中一个重跑，或 ph snap 看完整清单";
      } else {
        base.next = "ph snap 看现在可见的清单里有哪个输入框；确认这个隐藏控件就是你要的就加 --force";
      }
      return base;
    }
    if (diag.suggest) {
      base.message = "找不到目标： " + (args && args.target) + "。页面上最接近的是 " + diag.suggest.selector + "（" + diag.suggest.why + "）";
      base.next = "换这条命令重试： ph " + cmd + " " + diag.suggest.selector;
    } else {
      base.next = "ph snap 看现在的可交互清单，挑一个 ref 再点";
    }
  } catch {
    /* 诊断本身失败就别掩盖原始错误 */
  }
  return base;
}

async function flushContext(requireComplete=false){
  const rows=[...session.pages.values()];
  const flushed=await Promise.all(rows.map(r=>r.page.flushContext?.()));
  const pending=rows.filter((r,i)=>flushed[i]===false && session.pages.has(r.id)).map(r=>r.id);
  if(requireComplete && pending.length)
    throw failWith("context-pending","标签 "+pending.join("、")+" 尚未同步，未执行操作。请等待加载后重新核对。");
  return pending;
}
async function contextCommand(j,args,busy=false){
  try {
    if(!j)throw bad("时间线仅限 Electron。");
    const list=!args.action || args.action==="list";
    if(args.snap && (!list || args.page!==undefined))throw bad("--snap 仅用于 ph context 查看当前标签。");
    j.validate(args);
    const pending=j.enabled && !["on","off"].includes(args.action)?await flushContext(args.ifVersion!==undefined):[];
    j.guard(args.ifVersion);
    let snap,changed=false;
    if(args.snap && !j.blocked(busy,pending)){
      const {active,activity,pages}=session;
      const page=pages.get(active).page;
      const {navigationId}=page, {revision}=activity, {version}=j;
      try {
        snap=await snapshot(page,{limit:12,textLimit:0,maxTokens:360,labelsOnly:true});
      }catch{ /* A renderer may close or navigate during extraction. */ }
      changed=!snap || page!==pages.get(session.active)?.page || page.navigationId!==navigationId ||
        activity.revision!==revision || j.version!==version;
      // A guarded read must not advance the named reader when it becomes stale.
      j.guard(args.ifVersion);
    }
    const result=j.command(args);
    if(!list)return result;
    if(pending.length){
      result.pending=pending;
      result.warning||="部分标签还在加载或未及时响应，稍后请按 cursor 续读。";
    }
    return j.handoff(result,{busy,snap,changed});
  }catch(e){return fail(e,"context",{});}
}

// A double-click only raises an existing window. Never navigate an open tab, resume
// automation or consume the agent cursor. Initial creation is serialized with page operations.
async function showWindow() {
  if (engineName() !== "electron" || cfg.headless)
    return {ok:false,error:"not-visible",message:"此身份正由后台任务或其他引擎使用。请在任务结束并正常退出后再打开。"};
  const live=()=>session.win && !session.win.isDestroyed();
  const raise=()=>{
    const w=session.win;
    if (w.isMinimized()) w.restore();
    w.show();
    w.focus();
      return {visible:w.isVisible(),profile,active:session.active,fullTrust};
  };
  try {
    if (live()) return raise();
    return await serial(async()=>{
      if (live()) return raise();
      const {page}=await ensurePage(session);
      const start=assetURL("start.html").href;
      await page.goto(start,{waitUntil:"load"});
      const result=raise();
      if (page.url()===start && session.wc===page.wc) {
        session.win.webContents.focus();
        session.win.webContents.send("ph:address");
      }
      return result;
    });
  } catch(err) { return {ok:false,error:"show-failed",message:err.message}; }
}

function perform(cmd,args,revision) {
  if (closing) return Promise.resolve({ok:false,error:"closing",message:"PageHand 正在退出，请稍后再试。"});
  // Exiting Electron must not queue behind a long wait on a closed page.
  if (cmd==="stop" && engineName()==="electron") return Promise.resolve({stopping:true});
  if(cmd==="show") return showWindow();
  const journal=session.activity.journal;
  if(cmd==="context"){
    // Snapshot refs share the same page registry as ph snap. Never race an
    // action, or queue a read indefinitely behind a task paused by its owner.
    if(args.snap && !queued)return serial(()=>contextCommand(journal,args));
    return contextCommand(journal,args,queued>0);
  }
  if((args?.agent!==undefined || args?.ifVersion!==undefined) && !journal)return fail(bad("时间线仅限 Electron。"),cmd,{});
  if(cmd==="events" && engineName()==="electron")return Promise.resolve(session.activity.events(args?.since,args?.limit));
  if(cmd==="task" && args?.action==="pause" && session.activeJob){
    session.activity.human("batch-pause",session.active);
    return Promise.resolve({job:session.activeJob,message:"已请求暂停，请查看任务记录。"});
  }
  return serial(async()=>{
    const control=session.activity;
    const using=cmd==="memory" && args.action==="use" && args.execute;
    const electron=engineName()==="electron";
    try{
      if(journal){
        journal.validate({agent:args.agent,ifVersion:args.ifVersion});
        if(args.ifVersion!==undefined || cmd==="resume" || (control.paused && ["snap","pages","status"].includes(cmd)))await flushContext(args.ifVersion!==undefined);
        journal.guard(args.ifVersion);
      }
      if(cmd==="verify")args={...plan(args.data,args.url),evidence:!!args.evidence};
      if(using && electron)args={...args,...memoryCommand(session,args)};
    }catch(error){return fail(error,cmd,{});}
    const task=electron && (using || trackable(control,cmd,args));
    const batch=cmd==="task" && ["run","resume"].includes(args.action) && args.execute;
    const previous=control.progress?.id;
    if (revision!=null && (control.revision!==revision || control.paused)) return fail(failWith("stale-state","控制状态已变化，请重新核对页面。"),cmd,args);
    control.begin();
    try {
      const track=task && !control.paused;
      let result,learningError=false;
      if(electron){
        try{startPath(session,cmd,args);}catch{session.tracing=false;session.pathDraft=null;learningError=true;}
      }
      try {
        if((track || batch) && control.hold)await control.checkpoint();
        if(track){
          taskStart(control,using?"verify":cmd,args);
        }
        result=await dispatch(cmd,args);
      } catch(error){result=await fail(error,cmd,args);}
      if(track && control.progress?.halt && result?.ok!==false){
        result={...result,...(cmd==="verify" || using?{passed:false}:{}),ok:false,error:"human-intervention",message:"任务已中断，已发出的动作请在页面核对。"};
      }
      if(electron && !learningError){
        try{endPath(session,cmd,args,result);}catch{session.tracing=false;session.pathDraft=null;learningError=true;}
      }
      if(learningError && result && cmd!=="memory")result.learningWarning="本机经验暂不可用，请检查经验目录。";
      if(track)taskEnd(control,result);
      if(batch && !control.paused && previous===control.progress?.id && result?.ok===false){
        taskStart(control,"inspect-task",{goal:args.goal || "检查查询条件",step:"核对任务、参数和当前页面"});
        taskEnd(control,result);
      }
      if(control.paused && result && cmd!=="events") return {...result,activity:control.status()};
      return result;
    } finally {control.end();}
  });
}
session.uiWork=perform;
session.uiReplay=(args,revision)=>perform("replay",args,revision);

/* ------------------------------------------------------------------- 服务 */
const server = http.createServer(function (req, res) {
  if (req.method === "GET" && req.url.split("?")[0] === "/health") {
    return send(res, 200, { ok: true, version: VERSION, pid: process.pid, profile: profile });
  }
  if (req.method !== "POST" || req.url.split("?")[0] !== "/rpc") {
    return send(res, 404, { ok: false, error: "not-found", message: "只有 POST /rpc 和 GET /health" });
  }

  var remote = String(req.socket.remoteAddress || "");
  if (!/^(127\.0\.0\.1|::1|::ffff:127\.0\.0\.1)$/.test(remote)) {
    return send(res, 403, { ok: false, error: "loopback-only", message: "只接受本机回环地址" });
  }

  var given = String(req.headers["x-ph-token"] || (req.url.split("token=")[1] || "")).trim();
  if (given !== token) {
    return send(res, 401, { ok: false, error: "bad-token", message: "令牌不对，重启守护进程： ph restart" });
  }

  var chunks = [];
  var size = 0;
  req.on("data", function (c) {
    size += c.length;
    if (size > 8 * 1024 * 1024) {
      req.destroy();
      return;
    }
    chunks.push(c);
  });
  req.on("end", function () {
    var body;
    try {
      body = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    } catch {
      return send(res, 400, { ok: false, error: "bad-json" });
    }
    var cmd = String(body.cmd || "");
    var args = body.args || {};
    log("→ " + cmd);

    perform(cmd,args).then(function (result) {
      const journal=session.activity.journal;
      // Decorate external responses only. Never put history in shared tasks, reports or replay files.
      if(journal && result && typeof result==="object" && !Array.isArray(result) &&
        !["show","context","events","stop","ping","kb","task","record","memory","verify","doctor"].includes(cmd) &&
        result.error!=="bad-args"){
        const change=journal.preview(args.agent);
        result={...result,context:change};
      }
      var ok = !(result && result.ok === false);
      log("← " + cmd + (ok ? " ok" : " fail"));
      send(res, 200, ok ? { ok: true, data: result } : result);
      if (cmd === "stop") {
        setTimeout(shutdown, 60);
      }
    });
  });
});

function send(res, code, obj) {
  var buf = Buffer.from(JSON.stringify(obj), "utf8");
  res.writeHead(code, { "content-type": "application/json; charset=utf-8", "content-length": buf.length });
  res.end(buf);
}

server.listen(wantPort, "127.0.0.1", function () {
  var port = server.address().port;
  writeJson(daemonFile, {
    port: port,
    token: token,
    pid: process.pid,
    profile: profile,
    version: VERSION,
    installRoot: PKG_ROOT,
    engine: engineName(),
    fullTrust,
    headless: cfg.headless,
    channel: cfg.channel,
    attach: cfg.attach || "",
    home: home(),
    startedAt: new Date().toISOString(),
  });
  log("daemon up on 127.0.0.1:" + port + " profile=" + profile);
  // 让 CLI 知道端口：stdout 一行，父进程会读
  process.stdout.write(JSON.stringify({ ok: true, port: port, pid: process.pid }) + "\n");
});

let closing = false;
export function shutdown() {
  if (closing) return;
  closing = true;
  session.exiting = true;
  // Electron removes its own record in app.quit, after cookie persistence.
  if (engineName()!=="electron" && readJson(daemonFile,null)?.token===token) {
    try { fs.unlinkSync(daemonFile); } catch {}
  }
  closeSession(session)
    .catch(function () {})
    .then(function () {
      // electron：宿主就是浏览器，退之前会把会话 cookie 落盘；
      // edge：只断连接，浏览器和登录态都留着
      log("daemon down（engine=" + engineName() + "）");
      var done = false;
      var finish = function () {
        if (done) return;
        done = true;
        Promise.resolve(quitHost(profile)).catch(function () {});
      };
      server.close(finish);
      setTimeout(finish, 1200);
    });
}

process.on("SIGINT", function () { log("signal: SIGINT"); shutdown(); });
process.on("SIGTERM", function () { log("signal: SIGTERM"); shutdown(); });
process.on("SIGHUP", function () { log("signal: SIGHUP"); shutdown(); });
process.on("uncaughtException", function (e) {
  log("uncaught: " + (e && e.stack ? e.stack : e));
});
process.on("unhandledRejection", function (e) {
  log("unhandled: " + (e && e.message ? e.message : e));
});

/* 退出取证：进程"自发消失"（窗口自己没了）排查了一轮没定案，先把所有能走到
 * app.quit / 窗口关闭的路径都记下来，下次再消失日志里就有凶手签名。
 * 注意 ESM 下 electron 的命名导出不可靠，用默认导入再解构（README 踩坑条目）。 */
try {
  // ESM 下 electron 的命名导出不可靠，用默认导入再解构（README 踩坑条目）；
  // edge 引擎的 daemon 不是 Electron 进程，这里会拿不到 app，静默跳过。
  var ElectronPkg = (await import("electron")).default;
  var phApp = ElectronPkg && ElectronPkg.app;
  if (phApp && phApp.on && process.type === "browser") {
    phApp.on("before-quit", function () { log("electron: before-quit"); });
    phApp.on("will-quit", function () { log("electron: will-quit"); });
    phApp.on("quit", function () {
      // close-browser may exit through app.quit without calling shutdown().
      if (readJson(daemonFile,null)?.token === token) {
        try { fs.unlinkSync(daemonFile); } catch {}
      }
      log("electron: quit");
    });
    phApp.on("render-process-gone", function (e, wc, details) {
      log("electron: render-process-gone wc=" + (wc && wc.id) + " " + JSON.stringify(details));
    });
    phApp.on("child-process-gone", function (e, details) {
      log("electron: child-process-gone " + JSON.stringify(details));
    });
  }
} catch {
  /* 非 Electron 环境（edge 引擎的 daemon）没有 app，跳过 */
}
