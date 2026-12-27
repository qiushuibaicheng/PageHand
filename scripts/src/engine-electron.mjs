/**
 * Electron 引擎：自带内核、完全隔离的 profile，**不监听任何调试端口**。
 *
 * 为什么是这个引擎（而不是 CDP 挂本机 Edge）：
 *   1. 不碰你日常那个 Edge。它有它自己的 profile，你没登录过、它也没登录过，
 *      第一次要你自己在窗口里输一次账号密码——之后就一直留着。
 *   2. 没有调试端口。CDP 方案要一个 --remote-debugging-port，Edge 已经在跑时
 *      这个端口要么被占、要么连到旧实例上，表现出来就是"时好时坏"。
 *   3. 登录态由我们自己管：cookie 存在 profile 目录里，退出前把会话 cookie
 *      （JSESSIONID 这类没有过期时间的）抄一份到磁盘，下次启动灌回去。
 *
 * 代价（诚实写在这里）：内核是 Electron 自带的 Chromium，不是 Edge。
 * 企业根证书走 Windows 证书库（一般没问题）；IE 兼容模式、Edge 专有扩展、
 * 真正的 DRM 内容这些能力没有。
 *
 * 引擎契约见 engine-edge.mjs 顶部。
 */
import fs from "node:fs";
import {stepTarget} from "./progress.mjs";
import path from "node:path";
import electronMain from "electron/main";
import { agentInput, observePage, withIntent } from "./observe.mjs";
import { TabWindow } from "./tab-window.mjs";
import { navigationFailure } from "./navigation.mjs";
import { bindCertificateReview } from "./intranet-certificate.mjs";
import { fullTrust } from "./network-mode.mjs";
const { app, session: esession } = electronMain;
import { dirs, ensureDir, readJson, writeJson, safeName } from "./util.mjs";

export const name = "electron";

/* --------------------------------------------------------------- 生命周期 */

export async function boot() {
  if (!app.isReady()) await app.whenReady();
  // 后台标签页/隐藏窗口不能把定时器和绘制掐掉，否则截图空白、页面"假死"
  app.commandLine.appendSwitch("disable-renderer-backgrounding");
  app.commandLine.appendSwitch("disable-background-timer-throttling");
}

export function partitionOf(profile) {
  return (fullTrust ? "persist:intranet-" : "persist:ph-") + safeName(profile);
}

/**
 * 窗口关闭取证：进程"自发消失"时如果没有任何日志，就分不清是"窗口被谁关了"
 * 还是"进程被外部杀了"。往 daemon.log 追加一行，与 daemon 的退出探针共用一个文件。
 */
export function windowForensics(profile, win, label) {
  var f = path.join(dirs.runtime(profile), "daemon.log");
  var note = function (line) {
    try {
      fs.appendFileSync(f, new Date().toISOString() + " window: " + label + " " + line + "\n");
    } catch {}
  };
  note("created");
  win.on("close", function (e) {
    note("close 事件 visible=" + win.isVisible() + " fullscreen=" + win.isFullScreen());
  });
  win.on("closed", function () {
    note("closed");
  });
}

export function stateDir(profile) {
  return ensureDir(path.join(dirs.profile(profile), "electron"));
}

function cookieFile(profile) {
  return path.join(stateDir(profile), fullTrust ? "intranet-cookies.json" : "session-cookies.json");
}

function backupCookieFile(profile) {
  var src = cookieFile(profile);
  try {
    if (!fs.existsSync(src)) return;
    var old = readJson(src, null);
    if (!old || !Array.isArray(old.cookies) || !old.cookies.length) return;
    fs.copyFileSync(src, src + ".bak");
  } catch {}
}

/* --------------------------------------------------------------- 会话与窗口 */

var hits = 0;

export async function alive(s) {
  return !!s.win && !s.win.isDestroyed();
}

export async function createContext(s) {
  var cfg = s.cfg;
  var part = partitionOf(cfg.profile);
  var ses = esession.fromPartition(part);

  // Electron 的 UA 里带 "Electron/x.y.z"，不少站点见到它就给降级页或直接拒绝登录。
  // 改成本机 Chromium 的普通 UA（这不是伪装——我们本来就是 Chromium）。
  if (!ses.__phUa) {
    var ua = String(ses.getUserAgent() || "").replace(/\sElectron\/[\d.]+/i, "");
    ses.setUserAgent(ua || app.userAgentFallback);
    ses.__phUa = true;
  }

  bindNet(ses);
  await restoreSessionCookies(cfg.profile, ses);
  startCookieKeeper(cfg.profile);
  const downloadEvent=(_event,item,source)=>{
    const page=source && watchedPages.get(source.id);
    if(!page?.id || page.s!==s || !s.activity.journal?.enabled)return;
    const id=page.id;
    s.activity.journal.add("page","download-start",id,"网页触发下载");
    item.once("done",(_e,state)=>{
      s.activity.journal.add("page","download-end",id,state==="completed"?"浏览器完成下载，请核对文件":"下载取消或中断");
    });
  };
  ses.on("will-download",downloadEvent);
  const shell = new TabWindow(s, part, (win, wc) => {
    const page = new ElPage(s, win, wc, null);
    const id = wc.id;
    watchedPages.set(id,page);
    page.traffic=[];
    page.requestIndex=0;
    wc.on("did-start-navigation",details=>{
      if (details.isMainFrame && !details.isSameDocument) {
        page.navigationId = (page.navigationId || 0) + 1;
        page.navigationError=null;
        if (page.navigationIssue) {
          page.navigationIssue=null;
          page.refreshNavigation?.();
        }
        statusOf.delete(id);
        page.lastStatus=0;
      }
    });
    wc.on("did-fail-load",(_,code,message,url,main)=>{
      if (main && code!==-3) page.reportNavigation(message || page.navigationError, url);
    });
    wc.once("destroyed", () => {
      clearInterval(page._netTimer);
      watchedPages.delete(id);
      statusOf.delete(id);
      failQueue.delete(id);
    });
    // Hidden child views need an initial compositor surface after a site-process
    // swap. Prime one pixel on navigation, never once per action.
    if (cfg.headless) wc.on("dom-ready", () => {
      page.surfaceReady = page._viewport({ x: 0, y: 0, width: 1, height: 1 }).then(() => null, e => e);
    });
    observePage(page);
    installDialogShim(wc);
    return page;
  });
  shell.siteSession=ses;
  if (!fullTrust) shell.certificates=bindCertificateReview(app,shell);
  shell.win.once("closed",()=>ses.off("will-download",downloadEvent));
  s.win = shell.win;
  s.mode = "own";
  s.browser = { connected: true };
  s.owned = { pid: process.pid, engine: "electron" };
  windowForensics(cfg.profile, shell.win, "tabs");
  shell.add();
  await shell.loaded;
  return {
    pages: () => shell.tabs.map(tab => tab.page),
    newPage: async () => shell.add(),
    on(event, fn) { if (event === "page") shell.onPage = fn; },
    setDefaultTimeout() {},
    setDefaultNavigationTimeout() {},
    async close() {},
    cookies: () => ses.cookies.get({}),
  };
}

export async function close(s) {
  s.win = null;
  s.wc = null;
}

export async function recover(s, old) {
  const fresh = await s.context.newPage();
  await old?.dispose();
  return fresh;
}

/**
 * 真的关掉：Electron 里"浏览器"就是这个进程，所以关浏览器 = 退出宿主。
 * 退出前把会话 cookie 抄到磁盘，下次启动还能接上。
 */
export async function closeBrowser(profile) {
  // Let the RPC reply leave before quitting, as with stop.
  setTimeout(() => quit(profile), 30);
  return { ok: true, data: { closed: true, engine: "electron", note: "宿主进程退出（等于关掉这个隔离浏览器）" } };
}

/**
 * 宿主退出。必须先落 cookie：Electron 的 app.quit() 不等异步，
 * 所以这里自己 await，再退；万一卡住有 2.5 秒兜底。
 */
export async function quit(profile) {
  if (app.__phQuitting) return;
  app.__phQuitting = true;
  app.__phExplicitQuit = true;
  const timer=setTimeout(()=>app.exit(0),2500);
  timer.unref();
  try {
    await saveSessionCookies(profile);
    app.__phSaved = true;
  } catch {}
  app.quit();
}

export function diagnostics(profile) {
  var f = cookieFile(profile);
  var backup = null;
  if (fs.existsSync(f)) {
    var d = readJson(f, {});
    backup = { path: f, count: d.count || 0, savedAt: d.savedAt || "" };
  }
  return {
    engine: "electron",
    electronVersion: process.versions.electron,
    chromeVersion: process.versions.chrome,
    kernel: process.execPath,
    partition: partitionOf(profile),
    userData: path.join(dirs.profile(profile), "electron"),
    sessionCookieBackup: backup,
  };
}

export function browserInfo(profile) {
  return { engine: "electron", profile: profile, pid: process.pid, alive: true, partition: partitionOf(profile) };
}

/* --------------------------------------------------------------- 登录态 */

/**
 * 会话型 cookie（没有 expirationDate 的那些：JSESSIONID、SESSION、内网 SSO 的票据）
 * 按 Chromium 的设计只在进程活着时有效——浏览器一退就没了。
 *
 * 所以退出前把它们的值抄到 profile 里，下次启动**在首次导航之前**灌回去，
 * 并给一个远期过期时间让它真正落进 cookie 库（不给过期时间的 set 只是内存 cookie，
 * 下一跳就没了，这点实测过，见 README 的"踩过的坑"）。
 *
 * 注意：这是把登录凭据以明文写在 <profile>/electron/ 下各模式独立的 cookie 文件。
 * 它和浏览器自己的 Cookies 库同级敏感，别提交、别外发。
 */
var keepers = new Set();
var lastSig = new Map();

/**
 * 每分钟把会话 cookie 摸一遍存下来。
 *
 * 只在退出时存是不够的：宿主被强杀（任务管理器、taskkill /F、蓝屏、断电）时根本
 * 没有"退出"这一步，登录态就白丢了。定时存最多丢一分钟内的新 cookie。
 * 内容没变就不写盘，避免每分钟都去改一次文件。
 */
export function startCookieKeeper(profile) {
  if (keepers.has(profile)) return;
  keepers.add(profile);
  var timer = setInterval(function () {
    saveSessionCookies(profile).catch(function () {});
  }, 60000);
  if (timer.unref) timer.unref();

  // 事件驱动兜底：登录链路经常是"最后一跳才种下会话 cookie"（比如腾讯云的
  // nodesess 在跳到 console 子域那一刻才出现），一分钟的心跳可能赶不上进程
  // 意外死亡。cookie 一变（防抖 2 秒）就立刻抄盘，登录完成的瞬间存档已经在磁盘上。
  var ses = esession.fromPartition(partitionOf(profile));
  var pending = null;
  ses.cookies.on("changed", function () {
    if (pending) return;
    pending = setTimeout(function () {
      pending = null;
      saveSessionCookies(profile).catch(function () {});
    }, 2000);
    if (pending.unref) pending.unref();
  });
}

export async function saveSessionCookies(profile, ses) {
  // start/status may have opened no site session. An empty, newly created
  // partition must not replace the previous login backup during shutdown.
  if (!ses && !keepers.has(profile)) return 0;
  var s = ses || esession.fromPartition(partitionOf(profile));
  var all = await s.cookies.get({});
  var fragile = all.filter(function (c) {
    return !c.expirationDate || c.expirationDate === 0;
  });
  if (!fragile.length) {
    // 删之前先留一份：登出/掉线时这里会把好存档抹掉，
    // 抹掉之后就只剩重新登录这一条路，至少让人能从 .bak 捞回来。
    backupCookieFile(profile);
    try {
      fs.rmSync(cookieFile(profile), { force: true });
    } catch {}
    lastSig.delete(profile);
    return 0;
  }
  // 值本身不进签名（避免把凭据拼到内存里的字符串上比来比去），
  // 用"名字+域+长度+末 4 位"足够判断有没有变化
  var sig = fragile
    .map(function (c) {
      return c.name + "@" + c.domain + ":" + String(c.value).length + ":" + String(c.value).slice(-4);
    })
    .join("|");
  if (lastSig.get(profile) === sig) return 0;
  lastSig.set(profile, sig);
  backupCookieFile(profile);
  writeJson(cookieFile(profile), {
    savedAt: new Date().toISOString(),
    count: fragile.length,
    cookies: fragile.map(function (c) {
      return {
        name: c.name,
        value: c.value,
        domain: c.domain,
        path: c.path,
        secure: !!c.secure,
        httpOnly: !!c.httpOnly,
        sameSite: c.sameSite,
      };
    }),
  });
  return fragile.length;
}

export async function restoreSessionCookies(profile, ses) {
  var data = readJson(cookieFile(profile), null);
  if (!data || !Array.isArray(data.cookies) || !data.cookies.length) return 0;
  var s = ses || esession.fromPartition(partitionOf(profile));
  var expires = Math.floor(Date.now() / 1000) + 30 * 86400;
  var ok = 0;
  for (var i = 0; i < data.cookies.length; i++) {
    var c = data.cookies[i];
    var host = String(c.domain || "").replace(/^\./, "");
    if (!host) continue;
    var detail = {
      url: (c.secure ? "https://" : "http://") + host + (c.path || "/"),
      name: c.name,
      value: c.value,
      path: c.path || "/",
      secure: !!c.secure,
      httpOnly: !!c.httpOnly,
      expirationDate: expires,
    };
    // 必须带上原始 domain：只给 url 的话 Electron 把它设成 host-only cookie
    // （只对 cloud.tencent.com 生效），console.cloud.tencent.com 这类子域拿不到，
    // 表现出来就是"cookie 存了、也恢复了，进控制台还是要登录"。
    if (c.domain) detail.domain = String(c.domain);
    if (c.sameSite && c.sameSite !== "unspecified") detail.sameSite = c.sameSite;
    try {
      await s.cookies.set(detail);
      ok++;
    } catch {
      /* 单条失败不影响其它：域名不匹配、SameSite=None 缺 Secure 之类 */
    }
  }
  if (s.cookies.flushStore) await s.cookies.flushStore().catch(function () {});
  return ok;
}

/* --------------------------------------------------------------- 原生弹窗 */

/**
 * alert / confirm / prompt 必须拦掉。
 *
 * 实测：页面里一调 alert()，Electron 既不画对话框也不返回值——渲染进程就停在那行
 * 上，之后所有注入（snap / click / eval）全部超时，整页变成"假死"。
 * 内网系统偏偏最爱用 alert('操作失败') 报错，等于随便点一下就废掉一个窗口。
 *
 * 拦法：用进程内 debugger 的 Page.addScriptToEvaluateOnNewDocument，脚本在
 * 文档开头、页面自己任何脚本之前执行（**不是** CDP 端口，宿主仍然不监听任何端口）。
 * 弹窗内容不丢弃：记进 window.__phDialogs，同时打一条 console.warn，
 * 于是 `ph console` 和 `ph diag` 都看得到它刚才弹了什么。
 */
const DIALOG_SHIM = `(function () {
  if (window.__phDialogs) return;
  var q = window.__phDialogs = [];
  function rec(kind, msg) {
    var text = String(msg === undefined ? "" : msg).slice(0, 300);
    q.push({ kind: kind, text: text, at: Date.now() });
    if (q.length > 50) q.shift();
    try { console.warn("[pagehand] " + kind + "：" + text); } catch (e) {}
  }
  window.alert = function (m) { rec("alert", m); };
  // Intercept even a synthetic file-input click made by a custom upload button.
  // CDP notification may reach the host after the input handler has returned.
  window.addEventListener("click", function (event) {
    if (!window.__phPlayback?.active) return;
    var el = event.composedPath()[0];
    var file = el?.localName === "input" && el.type === "file";
    if (file || el?.closest?.("a[download]")) {
      window.__phPlayback.requested = file ? "选择文件" : "下载";
      event.preventDefault();
    }
  }, true);
  // A demo must never grant consent implicitly on a later replay.
  function playback(kind) {
    if (!window.__phPlayback) return false;
    window.__phPlayback.requested = kind;
    return true;
  }
  window.confirm = function (m) {
    var msg=String(m || "");
    rec("confirm",msg);
    try { if (window.__phAskOnce?.(msg) === true) return true; } catch {}
    playback("confirm");
    return false;
  };
  window.prompt = function (m) { rec("prompt", m); playback("prompt"); return null; };
  window.print = function () { rec("print"); };
})();`;

function installDialogShim(wc) {
  var dbg = wc.debugger;
  try {
    if (!dbg.isAttached()) dbg.attach("1.3");
    dbg.sendCommand("Page.enable").catch(function () {});
    dbg.sendCommand("Page.addScriptToEvaluateOnNewDocument", { source: DIALOG_SHIM }).catch(function () {});
  } catch {
    // 调试器附不上（DevTools 已经占着）：退一步，每次 dom-ready 再补一次。
    // 覆盖不到页面自己的第一段 inline 脚本，但后续交互不会再被冻住。
    wc.on("dom-ready", function () {
      if (!wc.isDestroyed()) wc.executeJavaScript(DIALOG_SHIM, true).catch(function () {});
    });
  }
  // 当前这份文档可能已经在了（新建窗口时的 about:blank），补一次
  wc.executeJavaScript(DIALOG_SHIM, true).catch(function () {});
}

/* --------------------------------------------------------------- 网络与事件 */

var bound = new WeakSet();
const watchedPages = new Map();
// Track only short lived timing/status metadata, never request bodies, cookies or URLs.
function trackRequest(d,phase) {
  const p=watchedPages.get(d.webContentsId);
  if (!p || !["mainFrame","xhr","fetch"].includes(d.resourceType)) return;
  if (phase==="start") {
    if (d.resourceType==="mainFrame") p.documentMethod=d.method;
    const item={id:d.id,seq:++p.requestIndex,kind:d.resourceType,method:d.method};
    p.traffic.push(item);
    if (p.traffic.length>120) p.traffic.shift();
  } else {
    const item=p.traffic.findLast(t=>t.id===d.id);
    if (item) {
      // Some error notifications lack a status. Keep a 401/403 already seen
      // on the response headers even when the body stream is interrupted.
      if (d.statusCode>0 && ![401,403].includes(item.status))item.status=d.statusCode;
      item.done=phase!=="headers";
      item.error=phase==="error"?d.error:undefined;
      if((item.error || item.status>=400) && p.s.audit?.tab===p){
        try{item.endpoint=new URL(d.url).pathname.slice(0,150);}catch{}
      }
    }
    if(phase==="error" && d.resourceType==="mainFrame" && d.error && !d.error.includes("ABORTED")) p.navigationError=d.error;
  }
}

function bindNet(ses) {
  if (bound.has(ses)) return;
  // The toolbar uses the default session. Only business tabs, their redirects,
  // workers and subrequests share this dedicated network context.
  if (fullTrust) ses.setCertificateVerifyProc((_request, done) => done(0));
  bound.add(ses);

  ses.webRequest.onBeforeRequest({ urls:["*://*/*"] }, (details,callback)=>{
    trackRequest(details,"start");
    callback({});
  });
  ses.webRequest.onHeadersReceived({ urls: ["*://*/*"] }, function (details, callback) {
    if (details.resourceType === "mainFrame" && details.webContentsId) {
      statusOf.set(details.webContentsId, details.statusCode);
      const page=watchedPages.get(details.webContentsId);
      if(page) {page.lastStatus=details.statusCode;page.navigationError=null;}
    }
    trackRequest(details,"headers");
    callback({});
  });

  ses.webRequest.onErrorOccurred({ urls: ["*://*/*"] }, function (details) {
    if (!details.webContentsId) return;
    trackRequest(details,"error");
    failOf(details.webContentsId, {
      url: String(details.url).slice(0, 200),
      method: details.method,
      reason: details.error || "failed",
    });
  });

  ses.webRequest.onCompleted({ urls: ["*://*/*"] }, function (details) {
    if (!details.webContentsId) return;
    trackRequest(details,"completed");
    if (details.statusCode >= 400) {
      failOf(details.webContentsId, {
        url: String(details.url).slice(0, 200),
        method: details.method,
        status: details.statusCode,
      });
    }
  });
}

var statusOf = new Map();
var failQueue = new Map();

function failOf(wcId, item) {
  var q = failQueue.get(wcId);
  if (!q) {
    q = [];
    failQueue.set(wcId, q);
  }
  if (q.length > 100) q.shift();
  q.push(item);
}

/* --------------------------------------------------------------- 页面适配器 */

/**
 * 一个"长得像 Playwright Page"的对象。为什么不直接用 Playwright：
 * 那要求一个 CDP 端口，而这条路的全部意义就是不要端口。
 * 动作语义与 Playwright 对齐，session.mjs 不需要知道区别。
 */
export class ElPage {
  constructor(s, win, wc, id) {
    this.s = s;
    this.win = win;
    this.wc = wc;
    this.id = id;
    this.name = "";
    this.listeners = { console: [], pageerror: [], requestfailed: [], response: [], close: [] };
    this.defaultTimeout = (s.cfg && s.cfg.timeout) || 15000;
    this.lastStatus = 0;
    // 两种"活着但没用"的状态：
    //   dead   —— 渲染进程没了（崩溃、被杀软掐死）
    //   failed —— 第一次导航就被 ERR_FAILED 挡住，窗口再也不会画（实测过一次）
    // 留着它们只会让后面每条命令都白白等 15 秒超时。
    this.dead = false;
    this.failed = false;
    this.keyboard = new ElKeyboard(this);
    this._wire();
  }

  _wire() {
    var self = this;
    var wcId = this.wc.id;

    // 新版 Electron 是 (event, details)，旧版是 (event, level, message, line, source)
    this.wc.on("console-message", function (event, a, b, c, d) {
      var level = event?.level ?? (typeof a === "object" && a ? a.level : a);
      var message = event?.message ?? (typeof a === "object" && a ? a.message : b);
      var mapped = level === 3 || level === "error" ? "error" : level === 2 || level === "warning" ? "warning" : "log";
      self.emit("console", { type: () => mapped, text: () => String(message) });
    });

    this.wc.on("render-process-gone", function (event, details) {
      self.dead = true;
      self.emit("pageerror", new Error("渲染进程崩溃：" + (details && details.reason)));
    });

    this.wc.on("preload-error", function (event, p, error) {
      self.emit("pageerror", error);
    });

    // 网络事件用全局队列 + 定时搬运，避免每次请求都做一次分配
    this._netTimer = setInterval(function () {
      var q = failQueue.get(wcId);
      if (q && q.length) {
        var batch = q.splice(0, q.length);
        for (var i = 0; i < batch.length; i++) self.emit("requestfailed", batch[i]);
      }
      var st = statusOf.get(wcId);
      if (st) self.lastStatus = st;
    }, 300);
    if (this._netTimer.unref) this._netTimer.unref();
  }

  on(event, fn) {
    if (this.listeners[event]) this.listeners[event].push(fn);
  }

  emit(event, payload) {
    var list = this.listeners[event] || [];
    for (var i = 0; i < list.length; i++) {
      try {
        list[i](payload);
      } catch {}
    }
  }

  setDefaultTimeout(ms) {
    this.defaultTimeout = ms;
  }

  url() {
    return this.wc.isDestroyed() ? "" : this.wc.getURL();
  }

  /**
   * 子 frame 列表（和 Playwright 的 Page.frames() 对齐：不含主文档自身）。
   *
   * Electron 没有现成的 frame 对象，只能从 webContents 里枚举。
   * 主进程侧用 webFrameMain，但要按"哪些子 frame 活着"逐个探；
   * 这里先给出一层：列出 webContents 直接子 frame 的元信息，
   * 真正的页面内操作由 frameTarget() 返回的可注入句柄完成。
   */
  frames() {
    if (!this.wc || this.wc.isDestroyed()) return [];
    var wfm = null;
    try {
      wfm = this.wc.mainFrame || null;
    } catch {}
    if (!wfm) return [];
    return this._subFrames(wfm);
  }

  /** 递归收集一个 webFrameMain 下的子 frame，拍平成 Playwright 那种列表 */
  _subFrames(root) {
    var out = [];
    var walk = function (node, depth) {
      if (!node || depth > 6) return;
      var kids = [];
      try {
        kids = node.framesInSubtree ? node.framesInSubtree : node.frames || [];
      } catch {
        kids = [];
      }
      for (var i = 0; i < kids.length; i++) {
        var k = kids[i];
        if (!k || k === node) continue;
        out.push(new ElFrame(this, k, "f" + (out.length + 1)));
        // framesInSubtree 已经把孙 frame 都给了，不需要再递归；只有 frames 才递归
        if (node.framesInSubtree === undefined) walk.call(this, k, depth + 1);
      }
    };
    walk.call(this, root, 0);
    return out;
  }

  async title() {
    return this.wc.isDestroyed() ? "" : this.wc.getTitle();
  }

  isClosed() {
    return !this.wc || this.wc.isDestroyed();
  }

  /** 还能不能干活：关掉的、渲染进程没了的、首页就加载失败的，一律算不能用 */
  isUsable() {
    return !this.isClosed() && !this.dead && !this.failed;
  }

  /** 丢掉这个标签页（救不回来的那种）。cookie 在 partition 里，不受影响。 */
  async dispose() {
    try {
      if (!this.isClosed()) this.wc.close();
    } catch {}
    this.dead = true;
  }

  /* -------------------------------------------------- 注入 */

  async evaluate(fn, arg) {
    var code;
    if (typeof fn === "function") {
      code = "(" + fn.toString() + ")(" + JSON.stringify(arg === undefined ? null : arg) + ")";
    } else if (arg === undefined) {
      code = wrapSource(String(fn));
    } else {
      code = "(" + String(fn) + ")(" + JSON.stringify(arg) + ")";
    }
    if (!this.wc || this.wc.isDestroyed()) throw new Error("页面已经关闭");
    // 注入调用必须有上限：页面在导航中、渲染进程卡住时，这个 Promise 可能永不 resolve，
    // 而命令是串行的——一个卡住会把整个 CLI 堵死（实测过一次，90 秒无响应）。
    var prelude = "window.__phList=window.__phList||(" + LISTER_FN + ");";
    return withTimeout(this.wc.executeJavaScript(prelude + code, true), this.evalTimeout || 15000, "页面内脚本");
  }

  locator(sel) {
    return new ElLocator(this, sel);
  }

  /** 页面弹过什么（已被 DIALOG_SHIM 收下，取最近的几条） */
  async dialogs() {
    try {
      return await this.evaluate(function () {
        return (window.__phDialogs || []).slice(-8);
      });
    } catch {
      return [];
    }
  }

  getByText(text, opts) {
    var self = this;
    var exact = !!(opts && opts.exact);
    var matcher = {
      first: function () {
        return {
          waitFor: async function (o) {
            var deadline = Date.now() + ((o && o.timeout) || self.defaultTimeout);
            while (Date.now() < deadline) {
              if(o?.interrupt && self.s.activity.hold)deadline+=await self.s.activity.checkpoint();
              if (o?.interrupt) self.s.activity.assertFree();
              var found = await self.evaluate(textProbe, { text: String(text), exact: exact });
              if (found) return;
              await sleep(32);
            }
            throw new Error("等了 " + ((o && o.timeout) || self.defaultTimeout) + "ms 还没出现包含「" + text + "」的元素");
          },
        };
      },
    };
    return matcher;
  }

  async waitForSelector(sel, opts) {
    var o = opts || {};
    var deadline = Date.now() + (o.timeout || this.defaultTimeout);
    while (Date.now() < deadline) {
      if(o.interrupt && this.s.activity.hold)deadline+=await this.s.activity.checkpoint();
      if (o.interrupt) this.s.activity.assertFree();
      var n = await this.evaluate(countProbe, { sel: sel });
      if (n > 0) {
        if (o.state === "attached") return;
        if (await this.evaluate(visibleProbe, { sel: sel })) return;
      }
      await sleep(32);
    }
    throw new Error("等了 " + (o.timeout || this.defaultTimeout) + "ms 还没出现选择器 " + sel);
  }

  async waitForURL(re, opts) {
    var deadline = Date.now() + ((opts && opts.timeout) || this.defaultTimeout);
    while (Date.now() < deadline) {
      if(opts?.interrupt && this.s.activity.hold)deadline+=await this.s.activity.checkpoint();
      if (opts?.interrupt) this.s.activity.assertFree();
      if (re.test(this.url())) return;
      await sleep(32);
    }
    throw new Error("等了 " + ((opts && opts.timeout) || this.defaultTimeout) + "ms 地址还没变成 " + re);
  }

  async waitForLoadState(state, opts) {
    // Electron 没有 networkidle 这个概念，等 load 之后再静默 600ms 足够用
    var timeout = (opts && opts.timeout) || this.defaultTimeout;
    if (this.wc.isLoading()) await once(this.wc, "did-stop-loading", timeout);
    await sleep(600);
  }

  reportNavigation(error, url) {
    const {reason, hint} = navigationFailure(error);
    this.navigationError = reason;
    const u = URL.parse(url || "");
    const web = u && ["https:", "http:"].includes(u.protocol);
    const issue = this.navigationIssue = {reason, hint};
    if (web) {
      issue.protocol = u.protocol.slice(0,-1).toUpperCase();
      issue.port = u.port || (u.protocol === "https:" ? "443" : "80");
      // Record the proxy decision only. Do not persist PAC results, proxy
      // addresses, credentials or a second copy of a failed URL.
      this.wc.session.resolveProxy(u.href).then(value=>{
        if (this.navigationIssue !== issue || this.wc.isDestroyed()) return;
        issue.proxy = value === "DIRECT" ? "direct" : value.includes("DIRECT") ? "mixed" : value ? "proxy" : "unknown";
        this.refreshNavigation?.();
      }).catch(()=>{});
    }
    this.refreshNavigation?.();
  }

  async goto(url, opts) {
    var o = opts || {};
    var timeout = o.timeout || 30000;
    var waitUntil = o.waitUntil || "domcontentloaded";
    var self = this;

    // 建窗口时那个"先落一个文档"的导航还没落地就先等它，不然下面监听 dom-ready
    // 会监听到它的，open 就带着 about:blank 回来了（实测过）。
    if (this.blankReady) {
      await this.blankReady.catch(function () {});
      this.blankReady = null;
    }

    statusOf.delete(this.wc.id);
    this.navigationError=null;
    const wc = this.wc, revision = this.s.activity.revision;
    const initial = this.navigationId || 0;
    let timer, ready;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(navigationFailure("ERR_TIMED_OUT")), timeout);
    });
    try {
      const pending = [deadline];
      if (waitUntil === "domcontentloaded") {
        pending.push(new Promise(resolve => {
          ready = () => { if (this.navigationId > initial) resolve(); };
          wc.on("dom-ready", ready);
        }));
      }
      // loadURL rejects on failure. Chromium error pages can also emit
      // dom-ready, so check the main-frame error before accepting either.
      pending.push(wc.loadURL(url));
      await Promise.race(pending);
      if (this.navigationError) throw navigationFailure(this.navigationError);
    } catch (e) {
      const failure = e.reason ? e : navigationFailure(e);
      if (!fullTrust && /^ERR_CERT_(AUTHORITY|COMMON_NAME)_INVALID$/.test(failure.reason)) {
        failure.message += this.s.cfg.headless ? " 后台不会放行证书异常，请在可见窗口核对。" :
          " 内网 IP 如出现证书核对页，请本人对照管理员提供的指纹。";
      }
      const superseded = wc.isDestroyed() || this.navigationId > initial + 1 || this.s.activity.revision !== revision;
      if (!superseded && failure.reason !== "ERR_ABORTED") {
        if (failure.reason === "ERR_TIMED_OUT" && wc.isLoadingMainFrame()) wc.stop();
        if (!this.navigationIssue) this.reportNavigation(failure.reason, url);
        if (!this.url()) this.failed = true;
      }
      throw failure;
    } finally {
      clearTimeout(timer);
      if (ready) wc.off("dom-ready", ready);
    }
    this.failed = false;
    this.lastStatus = statusOf.get(this.wc.id) || 0;
    return {
      status: function () {
        return self.lastStatus || (url.startsWith("file:") ? 200 : null);
      },
    };
  }

  async goBack() {
    var h = this.wc.navigationHistory;
    if (h && h.canGoBack()) h.goBack();
    if (this.wc.isLoadingMainFrame()) await once(this.wc, "did-stop-loading", 20000);
  }

  async goForward() {
    var h = this.wc.navigationHistory;
    if (h && h.canGoForward()) h.goForward();
    if (this.wc.isLoadingMainFrame()) await once(this.wc, "did-stop-loading", 20000);
  }

  async reload() {
    this.wc.reload();
    await once(this.wc, "did-stop-loading", 30000).catch(function () {});
  }

  async close() {
    if (this.isClosed()) return;
    const closed = once(this.wc, "destroyed", 5000);
    this.wc.close();
    await closed;
  }

  async screenshot(opts) {
    var o = opts || {};
    var png;
    if (o.fullPage) {
      png = await this._fullShot();
    } else {
      var img = await this._viewport();
      png = img.toPNG();
    }
    if (o.path) {
      ensureDir(path.dirname(o.path));
      fs.writeFileSync(o.path, png);
    }
    return png;
  }

  async _viewport(rect) {
    // A hidden WebContentsView may have no composited frame on the first request.
    for (let attempt = 0; ; attempt++) {
      try { return await this.wc.capturePage(rect); }
      catch (error) {
        if (attempt >= 3 || !/UnknownVizError/.test(error.message)) throw error;
        await sleep(25 * (attempt + 1));
      }
    }
  }

  async _fullShot() {
    // capturePage 只截视口。整页要靠进程内 debugger 的 captureBeyondViewport
    // （走 webContents.debugger，不监听任何端口）。
    try {
      var dbg = this.wc.debugger;
      if (!dbg.isAttached()) dbg.attach("1.3");
      var res = await dbg.sendCommand("Page.captureScreenshot", {
        format: "png",
        captureBeyondViewport: true,
      });
      return Buffer.from(res.data, "base64");
    } catch {
      var img = await this._viewport();
      return img.toPNG();
    }
  }

}

/**
 * 一个"长得像 Playwright Frame"的对象，用来在子 frame 里注入脚本、找元素。
 *
 * Electron 的 webFrameMain 只给元信息（url、processId），注入要按 frame 的
 * routingId 发到对应渲染进程；这里走 webContents.executeJavaScriptInFrame
 * 的等价路径：用 frame.executeJavaScript（Electron 28+ 提供在 webFrameMain 上）。
 * 老版本没有就用"用 frame 的 id 在页面内定位 iframe 元素"的退路。
 */
class ElFrame {
  constructor(page, wfm, frameId) {
    this.page = page;
    this.wfm = wfm;
    this.frameId = frameId;
  }

  name() {
    try {
      return this.wfm.name || "";
    } catch {
      return "";
    }
  }

  url() {
    try {
      return this.wfm.url || "";
    } catch {
      return "";
    }
  }

  /** 这个 frame 还能用吗（跨域被销毁、导航中等情况会抛） */
  isDetached() {
    try {
      return !this.wfm || this.wfm.detached === true;
    } catch {
      return true;
    }
  }

  parentFrame() {
    try {
      var p = this.wfm.parent;
      return p ? { url: function () { return p.url || ""; } } : null;
    } catch {
      return null;
    }
  }

  /** 在 frame 里执行一段函数（序列化后注入），语义对齐 Playwright Frame.evaluate */
  async evaluate(fn, arg) {
    var code;
    if (typeof fn === "function") {
      code = "(" + fn.toString() + ")(" + JSON.stringify(arg === undefined ? null : arg) + ")";
    } else {
      code = String(fn);
    }
    if (typeof this.wfm.executeJavaScript === "function") {
      return withTimeout(this.wfm.executeJavaScript(code, true), this.page.evalTimeout || 15000, "子 frame 脚本");
    }
    // 退路：没有 webFrameMain.executeJavaScript 的内核版本，明确报错而不是静默返回空
    throw new Error("这个 Electron 版本不支持在子 frame 里注入脚本（需要 webFrameMain.executeJavaScript），请升级 Electron。");
  }

  /** frame 里的元素定位器：只能靠 CSS，语义和 ElLocator 一致 */
  locator(sel) {
    return new ElFrameLocator(this, sel);
  }

  frames() {
    return this.page._subFrames(this.wfm);
  }

  mainFrame() {
    return this;
  }

  page$() {
    return this.page;
  }
}

class ElFrameLocator {
  constructor(frame, sel) {
    this.frame = frame;
    this.sel = sel;
  }

  async count() {
    var n = await this.frame
      .evaluate(function (sel) {
        try {
          return document.querySelectorAll(sel).length;
        } catch (e) {
          return -1;
        }
      }, this.sel)
      .catch(function () {
        return -1;
      });
    return n < 0 ? 0 : n;
  }

  nth(i) {
    return new ElFrameElement(this.frame, this.sel, i);
  }

  first() {
    return this.nth(0);
  }
}

class ElFrameElement {
  constructor(frame, sel, index) {
    this.frame = frame;
    this.sel = sel;
    this.index = index || 0;
    this.uid = "fh" + ++hits;
  }

  async scrollIntoViewIfNeeded() {
    await this.frame
      .evaluate(function (a) {
        var el = document.querySelectorAll(a.sel)[a.index];
        if (el) el.scrollIntoView({ block: "center", inline: "center" });
      }, { sel: this.sel, index: this.index })
      .catch(function () {});
  }

  /** frame 内的点击：先用 DOM 事件点，拿不到坐标就再试 */
  async click() {
    var ok = await this.frame.evaluate(function (a) {
      var el = document.querySelectorAll(a.sel)[a.index];
      if (!el) return { ok: false, why: "not-found" };
      var r = el.getBoundingClientRect();
      if (!r || r.width <= 0 || r.height <= 0) return { ok: false, why: "not-visible" };
      el.click();
      return { ok: true, text: String(el.innerText || "").slice(0, 40) };
    }, { sel: this.sel, index: this.index });
    if (!ok || !ok.ok) throw new Error("iframe 里点不中这个元素：" + this.sel + (ok && ok.why ? "（" + ok.why + "）" : ""));
    return ok;
  }

  async fill(text) {
    var r = await this.frame.evaluate(function (a) {
      var el = document.querySelectorAll(a.sel)[a.index];
      if (!el) return { ok: false, why: "not-found" };
      var proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      var desc = Object.getOwnPropertyDescriptor(proto, "value");
      if (desc && desc.set) desc.set.call(el, a.text);
      else el.value = a.text;
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, value: el.value };
    }, { sel: this.sel, index: this.index, text: String(text) });
    if (!r || !r.ok) throw new Error("iframe 里填不进这个元素：" + this.sel);
    return r.value;
  }

  async pressSequentially(text) {
    await this.fill(text);
  }

  async press() {
    throw new Error("iframe 里的按键暂不支持；请在主文档里用 ph press，或在 frame 内点具体按钮。");
  }

  async check() {
    await this.click();
  }

  async uncheck() {
    await this.click();
  }

  async selectOption(value) {
    var r = await this.frame.evaluate(function (a) {
      var el = document.querySelectorAll(a.sel)[a.index];
      if (!el || !el.options) return { ok: false };
      el.value = a.value;
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return { ok: true, label: el.value };
    }, { sel: this.sel, index: this.index, value: String(value) });
    if (!r || !r.ok) throw new Error("iframe 的下拉里没有这个选项：" + value);
    return r.label;
  }

  async innerText() {
    return this.frame
      .evaluate(function (a) {
        var el = document.querySelectorAll(a.sel)[a.index];
        return el ? String(el.innerText || "").trim() : "";
      }, { sel: this.sel, index: this.index })
      .then(function (t) {
        return t == null ? "" : t;
      });
  }

  async getAttribute(name) {
    return this.frame.evaluate(function (a) {
      var el = document.querySelectorAll(a.sel)[a.index];
      return el ? el.getAttribute(a.name) : null;
    }, { sel: this.sel, index: this.index, name: String(name) });
  }

  async evaluate(fn, arg) {
    return this.frame.evaluate(
      function (a) {
        var el = document.querySelectorAll(a.sel)[a.index];
        if (!el) return null;
        var f = eval("(" + a.src + ")");
        return f(el, a.arg);
      },
      { sel: this.sel, index: this.index, src: fn.toString(), arg: arg === undefined ? null : arg }
    );
  }
}

/* --------------------------------------------------------------- 键盘 */

class ElKeyboard {
  constructor(page) {
    this.page = page;
  }

  async press(key) {
    var wc = this.page.wc;
    var spec = keySpec(key);
    if (!spec) throw new Error("这个键没实现：" + key + "（可用：Enter / Tab / Escape / Backspace / Delete / ArrowUp/Down/Left/Right / PageUp/Down / Home / End / 单个字符）");
    await withIntent(this.page,{kind:"key",key:spec.keyCode},async()=>{
      agentInput(this.page, { type: "keyDown", keyCode: spec.keyCode, modifiers: spec.modifiers });
      if (spec.text) agentInput(this.page, { type: "char", keyCode: spec.text });
      agentInput(this.page, { type: "keyUp", keyCode: spec.keyCode, modifiers: spec.modifiers });
      await wc.executeJavaScript("void 0").catch(() => {});
    });
  }
}

function keySpec(key) {
  var k = String(key || "");
  var mods = [];
  while (k.indexOf("Control+") === 0 || k.indexOf("Ctrl+") === 0) {
    mods.push("control");
    k = k.replace(/^(Control|Ctrl)\+/, "");
  }
  while (k.indexOf("Shift+") === 0) {
    mods.push("shift");
    k = k.replace(/^Shift\+/, "");
  }
  var table = {
    Enter: { keyCode: "Return", text: "\r" },
    Tab: { keyCode: "Tab" },
    Escape: { keyCode: "Escape" },
    Backspace: { keyCode: "Backspace" },
    Delete: { keyCode: "Delete" },
    ArrowUp: { keyCode: "Up" },
    ArrowDown: { keyCode: "Down" },
    ArrowLeft: { keyCode: "Left" },
    ArrowRight: { keyCode: "Right" },
    PageUp: { keyCode: "Prior" },
    PageDown: { keyCode: "Next" },
    Home: { keyCode: "Home" },
    End: { keyCode: "End" },
    Space: { keyCode: "Space", text: " " },
  };
  if (table[k]) return { keyCode: table[k].keyCode, text: table[k].text, modifiers: mods };
  if (k.length === 1) return { keyCode: k.toUpperCase(), text: k, modifiers: mods };
  return null;
}

/* --------------------------------------------------------------- 元素 */

/** 存在但看不见：错误里写清盒子尺寸，Agent 才知道自己打偏了 */
function notVisibleError(sel, m) {
  var box = m && m.rect ? Math.round(m.rect.width) + "×" + Math.round(m.rect.height) : "0×0";
  var e = new Error(
    "目标存在但看不见（" + box + "，被隐藏或被遮挡）：" + sel +
      "。这种控件点不到、填了也没效果——页面上通常还有另一个真正可见的同类控件，先 ph snap 从清单里挑。确知没错就加 --force。"
  );
  e.code = "not-visible";
  e.selector = sel;
  return e;
}

class ElLocator {
  constructor(page, sel) {
    this.page = page;
    this.sel = sel;
  }

  async count() {
    var n = await this.page.evaluate(countProbe, { sel: this.sel }).catch(function () {
      return -1;
    });
    return n < 0 ? 0 : n;
  }

  nth(i) {
    return new ElElement(this.page, this.sel, i);
  }

  first() {
    return this.nth(0);
  }
}

class ElElement {
  constructor(page, sel, index) {
    this.page = page;
    this.sel = sel;
    this.index = index || 0;
    this.uid = "h" + ++hits;
  }

  /** 在页面里定位这个元素，打上标记，返回它的盒子（视口坐标） */
  async _mark(expectClick=false) {
    const a=this.page.s.activity;
    const cue=this.page.cue;
    var r = await this.page.evaluate(markProbe, { sel: this.sel, index: this.index, uid: this.uid, expectClick, action:cue?.cmd, effects:a.effects!==false && !!cue });
    if(cue && r?.ok && this.page.cue===cue){
      cue.uid=this.uid;
      cue.label=r.contextHint;
      if(r.hint)stepTarget(a,r.hint);
    }
    if (!r || !r.ok) {
      if (r && r.count === 0) {
        var e = new Error("找不到目标： " + this.sel);
        e.code = "not-found";
        e.selector = this.sel;
        throw e;
      }
      var e2 = new Error("第 " + this.index + " 个 " + this.sel + " 不存在（一共 " + ((r && r.count) || 0) + " 个）");
      e2.code = "not-found";
      e2.selector = this.sel;
      throw e2;
    }
    return r;
  }

  async scrollIntoViewIfNeeded() {
    await this._mark().catch(function () {});
  }

  async click(opts) {
    const wc = this.page.wc;
    const issue = await this.page.surfaceReady;
    if (issue) throw issue;
    let size=this.page.sizeRevision;
    let m = await this._mark(true);
    if(size!==this.page.sizeRevision){
      size=this.page.sizeRevision;
      m=await this._mark(true);
      if(size!==this.page.sizeRevision)throw new Error("页面布局正在变化，请在窗口稳定后再检查目标。");
    }
    if (!m.visible) throw notVisibleError(this.sel, m);
    if (m.blocked) {
      const error = new Error("目标被遮挡，请关闭浮层或滚动后重新读取页面：" + this.sel);
      error.code = "blocked";
      throw error;
    }
    wc.focus();
    const point = { x: Math.round(m.x), y: Math.round(m.y) };
    // The script queue can overtake native input. Observe trusted click dispatch
    // without waiting for a compositor frame or re-sending the click.
    await withIntent(this.page,{kind:"mouse",...point},async()=>{
      if(size!==this.page.sizeRevision)throw Object.assign(new Error("点击前页面发生滚动或布局变化，已取消点击，请重新核对目标。"),{code:"stale-layout"});
      agentInput(this.page, { ...point, type: "mouseMove" });
      agentInput(this.page, { ...point, type: "mouseDown", button: "left", clickCount: 1 });
      agentInput(this.page, { ...point, type: "mouseUp", button: "left", clickCount: 1 });
      const end=Date.now()+200;
      const pending="window.__phHit?.uid === "+JSON.stringify(this.uid)+" && window.__phHit.awaitingClick === true";
      while(!wc.isDestroyed()){
        const waiting=await withTimeout(wc.executeJavaScript(pending),Math.max(65000,opts?.timeout || 0),"点击后等待页面响应").catch(error=>{
          if (!wc.isDestroyed() && !wc.isLoadingMainFrame()) throw error;
          return false;
        });
        if(!waiting || Date.now()>=end || wc.isLoadingMainFrame())break;
        await new Promise(resolve=>setTimeout(resolve,5));
      }
    });
    return m;
  }

  async hover() {
    var m = await this._mark();
    // 移到元素中心，别落在边上
    agentInput(this.page, { type: "mouseMove", x: Math.round(m.x), y: Math.round(m.y) });
    await this.page.wc.executeJavaScript("void 0").catch(() => {});
  }

  /**
   * fill = 直接用原生 setter 改 value，再派发 input/change。
   *
   * 为什么不用"点一下 + insertText"：insertText 走的是输入法/UI 线程，窗口不可见
   * （--headless）时会一直挂着不返回，把串行队列堵死。而原生 setter 这条路：
   *   - 绕过 React/Vue 对 value 的劫持（必须用原型上的 setter，不能 el.value = x）
   *   - input + change 都派发，受控组件也能收到
   * 代价是 isTrusted=false。绝大多数表单不看这个字段；真遇到校验严格的，用 type。
   */
  async fill(text, opts) {
    var m = await this._mark();
    // 写着看不见的控件 = 白写：页面上常有一个 0×0 的老控件和真正可见的那个同名同 id
    // （百度首页就是这样：可见的是 AI 输入框，#kw 是个隐藏的旧 input）。
    // 不报错的话，Agent 会以为自己填好了，然后一直查不到结果。
    if (!m.visible && !(opts && opts.force)) throw notVisibleError(this.sel, m);
    this.page.s.activity.assertFree();
    var r = await this.page.evaluate(setValueProbe, { uid: this.uid, text: String(text) });
    if (!r || !r.ok) throw new Error("这个元素填不进去（不是输入框？）：" + this.sel);
    return r.value;
  }

  /**
   * type = 逐字打，给联想框/搜索建议用。优先真键盘事件（insertText），
   * 但每敲一下都有上限，超时就退回设值——宁可少几个联想请求，不能把队列卡死。
   */
  async pressSequentially(text, opts) {
    var m = await this._mark();
    if (!m.visible && !(opts && opts.force)) throw notVisibleError(this.sel, m);
    // insertText 走 UI 线程：窗口不可见（--headless）时会卡住不返回，
    // 而它又是同步 API，JS 层的超时救不了。所以隐藏窗口直接设值。
    if (this.page.s && this.page.s.cfg && this.page.s.cfg.headless) {
      await this.page.evaluate(setValueProbe, { uid: this.uid, text: String(text) });
      return;
    }
    await this.click();
    var delay = (opts && opts.delay) || 24;
    var chars = Array.from(String(text));
    for (var i = 0; i < chars.length; i++) {
      if(this.page.s.activity.hold)await this.page.s.activity.checkpoint();
      this.page.s.activity.assertFree();
      await withIntent(this.page,{kind:"text"},()=>this.page.wc.insertText(chars[i]));
      await sleep(delay);
    }
    await this.page.evaluate(notifyProbe, { uid: this.uid, type: "change" }).catch(function () {});
  }

  async press(key) {
    await this._mark();
    await this.page.keyboard.press(key);
  }

  async check() {
    await this._mark();
    var on = await this.page.evaluate(propProbe, { uid: this.uid, prop: "checked" });
    if (!on) await this.click();
  }

  async uncheck() {
    await this._mark();
    var on = await this.page.evaluate(propProbe, { uid: this.uid, prop: "checked" });
    if (on) await this.click();
  }

  async selectOption(value) {
    await this._mark();
    this.page.s.activity.assertFree();
    var picked = await this.page.evaluate(selectOptionProbe, { uid: this.uid, value: String(value) });
    if (!picked || !picked.ok) throw new Error("下拉里没有这个选项：" + value);
    return picked.label;
  }

  async innerText() {
    await this._mark();
    return this.page.evaluate(textOfProbe, { uid: this.uid });
  }

  async getAttribute(name) {
    await this._mark();
    return this.page.evaluate(attrProbe, { uid: this.uid, name: String(name) });
  }

  async evaluate(fn, arg) {
    // 必须先打标记，applyProbe 用当前页面内的临时句柄找回元素。
    // 不 mark 就直接传 uid，页面里根本找不到它（护栏会因此拿不到按钮名字，放行危险动作）。
    await this._mark();
    return this.page.evaluate(applyProbe, { uid: this.uid, src: fn.toString(), arg: arg === undefined ? null : arg });
  }

  async waitFor(opts) {
    var o = opts || {};
    var deadline = Date.now() + (o.timeout || this.page.defaultTimeout);
    while (Date.now() < deadline) {
      var n = await this.page.evaluate(countProbe, { sel: this.sel });
      if (n > 0) {
        if (o.state === "attached") return;
        if (await this.page.evaluate(visibleProbe, { sel: this.sel })) return;
      }
      await sleep(32);
    }
    throw new Error("等了 " + (o.timeout || this.page.defaultTimeout) + "ms 还没出现：" + this.sel);
  }
}

/* --------------------------------------------------------------- 页面内探针
 * 下面这些函数会被 toString() 后注入页面执行，**不能引用外部变量**。
 */

function countProbe(a) {
  try {
    return window.__phList(a.sel).length;
  } catch (e) {
    return -1;
  }
}

function visibleProbe(a) {
  try {
    var el = window.__phList(a.sel)[0];
    if (!el) return false;
    var s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  } catch (e) {
    return false;
  }
}

function markProbe(a) {
  var list;
  try {
    list = window.__phList(a.sel);
  } catch (e) {
    return { ok: false, count: -1, error: "bad-selector" };
  }
  if (!list.length) return { ok: false, count: 0 };
  if (a.index >= list.length) return { ok: false, count: list.length };
  // Keep a single live handle instead of querying the whole document twice.
  // The handle also works for an element inside an open shadow root.
  var el = list[a.index];
  if(window.__phHit?.awaitingClick && typeof window.__phHit.onClick==="function")
    window.removeEventListener("click",window.__phHit.onClick,true);
  if(window.__phHit?.motion?.id==="ph-feedback-busy" && typeof window.__phHit.paint==="function")window.__phHit.paint("");
  const handle=window.__phHit = { uid: a.uid, node: el };
  if(a.expectClick){
    handle.awaitingClick=true;
    handle.onClick=event=>{
      if(!event.isTrusted)return;
      handle.awaitingClick=false;
      window.removeEventListener("click",handle.onClick,true);
    };
    window.addEventListener("click",handle.onClick,true);
  }
  var box = el.getBoundingClientRect();
  if (box.top < 0 || box.bottom > innerHeight || box.left < 0 || box.right > innerWidth) {
    try { el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" }); } catch {}
  }
  var r = el.getBoundingClientRect();
  var st = getComputedStyle(el);
  var vis = st.display !== "none" && st.visibility !== "hidden" && r.width > 0 && r.height > 0;
  var x = r.left + r.width / 2;
  var y = r.top + r.height / 2;
  // 点中心，但别点在滚动条/边界外
  x = Math.max(1, Math.min(x, (window.innerWidth || 1280) - 2));
  y = Math.max(1, Math.min(y, (window.innerHeight || 900) - 2));
  var hit = document.elementFromPoint(Math.round(x), Math.round(y));
  while (hit && hit.shadowRoot && !el.contains(hit)) {
    var inner = hit.shadowRoot.elementFromPoint(Math.round(x), Math.round(y));
    if (!inner || inner === hit) break;
    hit = inner;
  }
  const blocked=!hit || !el.contains(hit);
  let hint="";
  if(a.action && !/password|passcode|passwd|one-time|otp|credit|cc-|token|验证码|口令|密码|密钥|短信|cvv|pin\b/i.test([el.type,el.autocomplete,el.name,el.id,el.getAttribute("aria-label")].join(" "))){
    const clickable=el.matches("button,[role=button],a[href]");
    const label=el.getAttribute("aria-label") || el.getAttribute("title") ||
      (clickable?el.innerText:el.getAttribute("placeholder") || el.labels?.[0]?.innerText);
    if(label && label.length<=42 && !el.isContentEditable && !el.closest("tbody"))hint=label.trim().replace(/\s+/g," ");
  }
  // Web Animations never add nodes, listeners for input, class names or inline
  // styles. This keeps page layout, selectors, recording and hit testing intact.
  if(a.effects && vis && typeof el.animate==="function"){
    handle.paint=state=>{
      try{
        handle.motion?.cancel();
        if(!el.isConnected || !state)return;
        const color=state==="ok"?"#07976d":state==="warn"?"#dc770c":"#1e76ed";
        const edge={outline:"3px solid "+color,outlineOffset:"3px"};
        const pulse=state==="ok" && a.expectClick && !matchMedia("(prefers-reduced-motion: reduce)").matches;
        const frames=pulse?[{...edge,boxShadow:"0 0 0 2px #07976d59"},{...edge,boxShadow:"0 0 0 15px #07976d00",offset:0.7},{...edge,boxShadow:"0 0 0 15px #07976d00"}]:[edge,edge];
        handle.motion=el.animate(frames,{duration:state==="busy"?30000:state==="warn"?1300:590,easing:"ease-out"});
        handle.motion.id="ph-feedback-"+state;
      }catch{}
    };
    handle.paint(blocked?"warn":"busy");
  }
  return {
    ok: true,hint,
    contextHint: hint && !el.closest('[data-ph-context="private"],[data-ph-context="off"],[contenteditable]') &&
      !el.matches("select,textarea,[type=file],[type=email],[type=tel],[type=url]") &&
      !el.querySelector("input,textarea,select,[contenteditable]") && !el.labels?.[0]?.querySelector("select,textarea")
        ? hint : undefined,
    blocked,
    x: x,
    y: y,
    visible: vis,
    rect: { top: r.top, left: r.left, width: r.width, height: r.height },
    tag: el.tagName ? el.tagName.toLowerCase() : "",
    text: String(el.innerText || "").replace(/\s+/g, " ").trim().slice(0, 60),
  };
}

function selectAllProbe(a) {
  var el = window.__phHit?.uid === a.uid && window.__phHit.node.isConnected ? window.__phHit.node : null;
  if (!el) return false;
  try {
    el.focus();
  } catch (e) {}
  try {
    if (typeof el.select === "function") {
      el.select();
      return true;
    }
  } catch (e) {}
  try {
    var range = document.createRange();
    range.selectNodeContents(el);
    var sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    return true;
  } catch (e) {
    return false;
  }
}

function setValueProbe(a) {
  var el = window.__phHit?.uid === a.uid && window.__phHit.node.isConnected ? window.__phHit.node : null;
  if (!el) return { ok: false, reason: "gone" };
  try {
    el.focus();
  } catch (e) {}
  var text = a.text;
  if (el.isContentEditable) {
    el.textContent = text;
  } else {
    var proto =
      el.tagName === "TEXTAREA"
        ? HTMLTextAreaElement.prototype
        : el.tagName === "SELECT"
          ? HTMLSelectElement.prototype
          : HTMLInputElement.prototype;
    var desc = Object.getOwnPropertyDescriptor(proto, "value");
    if (desc && desc.set) desc.set.call(el, text);
    else el.value = text;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true, value: el.value === undefined ? text : el.value };
}

function notifyProbe(a) {
  var el = window.__phHit?.uid === a.uid && window.__phHit.node.isConnected ? window.__phHit.node : null;
  if (!el) return false;
  el.dispatchEvent(new Event(a.type, { bubbles: true }));
  return true;
}

function propProbe(a) {
  var el = window.__phHit?.uid === a.uid && window.__phHit.node.isConnected ? window.__phHit.node : null;
  return el ? !!el[a.prop] : null;
}

function textOfProbe(a) {
  var el = window.__phHit?.uid === a.uid && window.__phHit.node.isConnected ? window.__phHit.node : null;
  if (!el) return "";
  var t = el.innerText || el.textContent || "";
  return String(t).replace(/[ \t]+/g, " ").trim();
}

function attrProbe(a) {
  var el = window.__phHit?.uid === a.uid && window.__phHit.node.isConnected ? window.__phHit.node : null;
  return el ? el.getAttribute(a.name) : null;
}

function applyProbe(a) {
  var el = window.__phHit?.uid === a.uid && window.__phHit.node.isConnected ? window.__phHit.node : null;
  if (!el) return null;
  var fn = eval("(" + a.src + ")");
  return fn(el, a.arg);
}

function selectOptionProbe(a) {
  var el = window.__phHit?.uid === a.uid && window.__phHit.node.isConnected ? window.__phHit.node : null;
  if (!el || !el.options) return { ok: false };
  var want = a.value;
  var opt = null;
  for (var i = 0; i < el.options.length; i++) {
    var o = el.options[i];
    if (o.value === want || o.label === want || o.text === want) {
      opt = o;
      break;
    }
  }
  if (!opt) return { ok: false };
  el.value = opt.value;
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { ok: true, label: opt.label || opt.text || opt.value };
}

function textProbe(a) {
  var body = document.body;
  if (!body) return false;
  var t = String(body.innerText || "");
  if(a.exact) return t.includes(a.text);
  const normalize=s=>String(s).replace(/\s+/g," ").trim().toLowerCase();
  const wanted=normalize(a.text);
  return !!wanted && normalize(t).includes(wanted);
}

/* --------------------------------------------------------------- 小工具 */

/**
 * 选择器解析器，注入到页面上的 window.__phList。
 *
 * 除了标准 CSS，还认 `text=删除全部` 这种写法（Playwright 的习惯，Agent 会自然用）。
 * 匹配到文字时只留最内层元素：否则点"删除全部"会命中包住按钮的整条 bar，
 * 点在空白处，动作看起来"没反应"。
 */
const LISTER_FN = `function (sel) {
  sel = String(sel || "");
  var ref = /^\\[data-ph-ref="(e[0-9]+)"\\]$/.exec(sel);
  if (ref && typeof window.__phFind === "function") {
    var node = window.__phFind(ref[1]);
    return node ? [node] : [];
  }
  if (sel.indexOf("text=") === 0) {
    var want = sel.slice(5).replace(/^["']|["']$/g, "");
    var nodes = document.querySelectorAll(
      "a,button,input,select,textarea,label,li,td,th,span,strong,em,div,h1,h2,h3,h4,p,[role=button],[role=link],[role=menuitem]"
    );
    var hit = [];
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      var t = (el.innerText || el.textContent || "") + " " + (typeof el.value === "string" ? el.value : "");
      if (t.indexOf(want) === -1) continue;
      var r = el.getBoundingClientRect();
      if (r.width <= 0 || r.height <= 0) continue;
      hit.push(el);
    }
    return hit.filter(function (el) {
      return !hit.some(function (other) {
        return other !== el && el.contains(other);
      });
    });
  }
  return Array.prototype.slice.call(document.querySelectorAll(sel));
}`;

/**
 * executeJavaScript 不会像 Playwright 那样"返回最后一个表达式的值"，
 * 必须显式 return。这里按源码形状分两条路：
 *   表达式（document.cookie 这种）→ return (expr)
 *   语句块（有 return / 以分号结尾 / 多行）→ 当函数体，副作用照做
 */
function wrapSource(src) {
  var body = String(src).trim();
  // 先在 Node 侧做语法探测：能包成 `return (body)` 的，说明它本身就是表达式，
  // 这样 `document.cookie`、`(function(){return 9})()` 都能拿到值。
  // 探测失败（含语句、if、return…）才当函数体跑，和 Playwright 的行为一致。
  try {
    new Function("return (" + body + ");");
    return "(function(){ return (" + body + "); })()";
  } catch {
    return "(async () => {" + body + "})()";
  }
}

function withTimeout(promise, ms, label) {
  return new Promise(function (resolve, reject) {
    var done = false;
    var timer = setTimeout(function () {
      if (done) return;
      done = true;
      reject(new Error((label || "操作") + "超过 " + ms + "ms 没返回（页面可能卡住或正在导航）"));
    }, ms);
    if (timer.unref) timer.unref();
    Promise.resolve(promise).then(
      function (v) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve(v);
      },
      function (e) {
        if (done) return;
        done = true;
        clearTimeout(timer);
        reject(e);
      }
    );
  });
}

export function sleep(ms) {
  return new Promise(function (r) {
    setTimeout(r, ms);
  });
}

function once(emitter, event, timeout) {
  return new Promise(function (resolve, reject) {
    var done = false;
    function fire() {
      if (done) return;
      done = true;
      cleanup();
      resolve();
    }
    var timer = null;
    function cleanup() {
      try {
        emitter.removeListener(event, fire);
      } catch {}
      if (timer) clearTimeout(timer);
    }
    emitter.once(event, fire);
    if (timeout) {
      timer = setTimeout(function () {
        if (done) return;
        done = true;
        cleanup();
        reject(new Error("等 " + event + " 超时（" + timeout + "ms）"));
      }, timeout);
    }
  });
}
