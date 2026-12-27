/**
 * 会话层：页表、动作、诊断、截图。
 *
 * 这一层**不认识任何具体浏览器**——它只知道"有个引擎能给我一个 context"。
 * 于是同一个 ph 可以跑在两种引擎上：
 *   - electron（默认）：自带内核、完全隔离的 profile，不走 CDP
 *   - edge：起本机 Edge + 调试端口（想直接复用日常浏览器登录态时才用）
 *
 * 引擎契约见 engine.mjs，实现在 engine-electron.mjs / engine-edge.mjs。
 */
import path from "node:path";
import { Journal } from "./context.mjs";
import { Activity } from "./activity.mjs";
import { dirs, ensureDir } from "./util.mjs";
import { toSelector } from "./selector.mjs";
import { address } from "./navigation.mjs";
import { parseTarget, frameIndex, frameSelector } from "./snapshot.mjs";

/* 由 browser.mjs 在启动时注入，避免这一层 import 到任何引擎 */
let ENGINE = null;
export function useEngine(engine) {
  ENGINE = engine;
}

export function engineName() {
  return ENGINE ? ENGINE.name : "none";
}

export function newSession(cfg) {
  const s = {
    cfg: cfg || {},
    activity: new Activity(cfg?.profile),
    engine: ENGINE,
    mode: null, // own | attach | bundled
    context: null,
    browser: null,
    pages: new Map(),
    seq: 0,
    active: null,
    ready: null,
    owned: null,
    startedAt: Date.now(),
  };
  if(ENGINE?.name==="electron")s.activity.journal=new Journal(s);
  return s;
}

function resetSession(s) {
  s.context = null;
  s.browser = null;
  s.pages.clear();
  s.active = null;
  s.ready = null;
}

export async function ensureContext(s) {
  if(s.exiting)throw Object.assign(Error("PageHand 正在退出。"),{code:"closing"});
  if (s.context) {
    // 浏览器可能被外部关掉了（用户关窗口、close-browser）。连接死了就重建，
    // 否则后面每条命令都拿着一条死连接失败，看起来像"时好时坏"。
    if (await s.engine.alive(s)) return s.context;
    resetSession(s);
  }
  if (s.ready) return s.ready;

  s.ready = (async function () {
    var cfg = s.cfg;
    var timeout = cfg.timeout || 15000;

    await s.engine.boot(s);
    var ctx = await s.engine.createContext(s);
    s.context = ctx;

    ctx.setDefaultTimeout(timeout);
    ctx.setDefaultNavigationTimeout(Math.max(timeout, 30000));
    ctx.on("page", function (page) {
      attachPage(s, page);
    });
    var existing = ctx.pages();
    for (var i = 0; i < existing.length; i++) attachPage(s, existing[i]);
    return ctx;
  })();

  try {
    return await s.ready;
  } catch (error) {
    s.ready = null;
    s.context = null;
    s.browser = null;
    throw wrapLaunchError(error, s.cfg);
  }
}

function wrapLaunchError(error, cfg) {
  var msg = String(error && error.message ? error.message : error);
  if (/Target page, context or browser has been closed/i.test(msg)) {
    return new Error("浏览器连接断了（窗口被关掉或浏览器退出）。重跑一次命令会自动开一个新的。");
  }
  if (/ECONNREFUSED|connect over CDP/i.test(msg)) {
    return new Error("连不上浏览器调试端口，浏览器可能已经被关了。ph restart 会重新接一个。原始信息：" + msg.split("\n")[0]);
  }
  return error instanceof Error ? error : new Error(msg);
}

function attachPage(s, page) {
  if (!page) return null;
  for (var it = s.pages.values(), n = it.next(); !n.done; n = it.next()) {
    if (n.value.page === page) return n.value.id;
  }
  var id = "p" + ++s.seq;
  if (s.engine.name === "electron") page.id = id;
  var rec = { id: id, page: page, openedAt: Date.now(), buf: { console: [], failed: [] } };
  s.pages.set(id, rec);
  s.active = id;
  s.activity?.journal?.add("page","tab-open",id,"打开标签 "+id);

  page.setDefaultTimeout(s.cfg.timeout || 15000);
  page.on("console", function (m) {
    if (rec.buf.console.length > 200) rec.buf.console.shift();
    if(s.audit?.tab===page && m.type()==="error" && s.audit.errors.length<12)
      s.audit.errors.push(String(m.text()).slice(0,220));
    rec.buf.console.push({ type: m.type(), text: String(m.text()).slice(0, 300) });
  });
  page.on("pageerror", function (e) {
    if (rec.buf.console.length > 200) rec.buf.console.shift();
    if(s.audit?.tab===page && s.audit.errors.length<12)s.audit.errors.push(String(e?.message || e).slice(0,220));
    rec.buf.console.push({ type: "pageerror", text: String((e && e.message) || e).slice(0, 300) });
  });
  page.on("requestfailed", function (r) {
    if (rec.buf.failed.length > 100) rec.buf.failed.shift();
    if(typeof r.url==="string"){
      rec.buf.failed.push({url:r.url,method:r.method,status:r.status,reason:r.reason});
      return;
    }
    rec.buf.failed.push({
      url: String(r.url()).slice(0, 200),
      method: r.method(),
      reason: (r.failure() && r.failure().errorText) || "failed",
    });
  });
  page.on("response", function (r) {
    if (r.status() < 400) return;
    if (rec.buf.failed.length > 100) rec.buf.failed.shift();
    rec.buf.failed.push({ url: String(r.url()).slice(0, 200), method: r.request().method(), status: r.status() });
  });
  page.on("close", function () {
    s.pages.delete(id);
    s.activity?.journal?.add("page","tab-close",id,"关闭标签 "+id);
    if (s.active === id) {
      var next = null;
      for (var v of s.pages.values()) {
        if (!v.page.isClosed()) {
          next = v.id;
          break;
        }
      }
      s.active = next;
    }
  });
  return id;
}

/**
 * 浏览器自己的页面（edge://、chrome://、扩展页、同步弹窗……）不能当工作页：
 * 导航会直接 ERR_ABORTED，而且 --attach 到用户浏览器时这种页往往是最前面的那个。
 */
export function isInternalPage(url) {
  var u = String(url || "");
  return /^(chrome|edge|devtools|chrome-extension|extension|view-source):/i.test(u) || /^about:(?!blank)/i.test(u);
}

/** 当前页；没有就开一个空白页 */
/** 能拿来做事的页：没关、没崩、首页没加载残废、也不是内部页 */
function usable(rec) {
  if (!rec || !rec.page || rec.page.isClosed()) return false;
  if (typeof rec.page.isUsable === "function" && !rec.page.isUsable()) return false;
  return !isInternalPage(rec.page.url());
}

/** 僵尸页直接扔掉（销毁窗口 + 从页表摘掉），别拿它继续跑命令 */
async function dropPage(s, rec) {
  if (!rec) return;
  s.pages.delete(rec.id);
  if (s.active === rec.id) s.active = null;
  if (typeof rec.page.dispose === "function") await rec.page.dispose().catch(function () {});
}

export async function ensurePage(s) {
  await ensureContext(s);
  var rec = s.active ? s.pages.get(s.active) : null;
  if (usable(rec)) return rec;
  if (rec && !rec.page.isClosed()) await dropPage(s, rec);
  for (var v of s.pages.values()) {
    if (usable(v)) {
      s.active = v.id;
      v.page.activate?.();
      return v;
    }
  }
  var page = await s.context.newPage();
  attachPage(s, page);
  return s.pages.get(s.active);
}

export async function getPage(s, idOrName) {
  await ensureContext(s);
  if (!idOrName) return ensurePage(s);
  var rec = s.pages.get(idOrName);
  if (usable(rec)) {
    s.active = rec.id;
    rec.page.activate?.();
    return rec;
  }
  for (var v of s.pages.values()) {
    if (v.name && v.name === idOrName && usable(v)) {
      s.active = v.id;
      v.page.activate?.();
      return v;
    }
  }
  // 点名的那个页已经死了（崩了/残废）：换一个干净的，别让命令挂在僵尸上
  if (rec && !rec.page.isClosed() && typeof rec.page.isUsable === "function" && !rec.page.isUsable()) {
    await dropPage(s, rec);
  }
  return ensurePage(s);
}

export async function pageList(s) {
  var out = [];
  for (var v of s.pages.values()) {
    // 崩掉/残废的页对调用方来说等于"已经关了"：列出来也别让人以为还能用
    var closed = v.page.isClosed() || (typeof v.page.isUsable === "function" && !v.page.isUsable());
    out.push({
      id: v.id,
      name: v.name || "",
      url: closed ? "" : v.page.url(),
      title: closed ? "" : await v.page.title().catch(function () {
        return "";
      }),
      active: v.id === s.active,
      closed: closed,
    });
  }
  return out;
}

/** 读元素的可读信息（护栏用），读不到返回 null，绝不抛 */
export async function probeTarget(s, target, opts) {
  var rec = await ensurePage(s);
  var page = rec.page;
  var scope = page;
  var sel = toSelector(target);
  try {
    // 护栏必须能读到"真正要点的那个元素"，跨 frame 的目标要进 frame 里读
    var sc = resolveTarget(page, target);
    scope = sc.page;
    sel = sc.sel;
  } catch {
    /* frame 前缀解析不了就退回顶层，让护栏至少能读到顶层元素 */
  }
  try {
    var loc = scope.locator(sel);
    var n = await loc.count();
    if (!n) return null;
    var idx = (opts && opts.index) || 0;
    var el = loc.nth(Math.min(idx, n - 1));
    return await el.evaluate(function (node) {
      var tag = node.tagName.toLowerCase();
      var type = tag === "input" ? String(node.type || "").toLowerCase() : "";
      var name =
        node.getAttribute("aria-label") ||
        node.getAttribute("placeholder") ||
        node.getAttribute("title") ||
        (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim().slice(0, 60) ||
        (typeof node.value === "string" ? node.value.slice(0, 60) : "");
      return {
        tag: tag,
        type: type,
        role: node.getAttribute("role") || "",
        name: name,
        disabled: !!node.disabled,
        href: tag === "a" ? String(node.getAttribute("href") || "").slice(0, 120) : "",
      };
    });
  } catch {
    return null;
  }
}

function requireLocator(page, target) {
  var sc = resolveTarget(page, target);
  return { sel: sc.sel, loc: sc.page.locator(sc.sel) };
}

/**
 * 按目标串拿到"真正要操作的那个页面上下文"。
 *
 * "@f2:e7" 表示第 2 个子 frame 里的 e7——snap 给跨 frame 的 ref 加了这种前缀，
 * 所以点它时必须落到同一个 frame 里，否则会在顶层文档里找一个不存在的 [data-ph-ref]。
 * 多层前缀（f2:f1）按层递归切。
 *
 * 返回 { page, sel, frame }：page 是 Frame（有 locator/evaluate），
 * sel 是去掉 frame 前缀后的选择器，frame 是前缀串（主文档为空）。
 *
 * 注意层级语义：page 既可能是 Page，也可能是 mainFrame（两者都有 frames()）。
 * 这里按"作用域下的子 frame"算，下标 1 就是第一个子 frame，不做 ±1 偏移。
 */
/**
 * 拿到某个 scope（Page 或 Frame）下的子 frame 列表。
 * Playwright 的 Page.frames() 含 mainFrame；Frame 没有 frames()，
 * 但 Frame.page() 能反查所属 Page。统一成"不含 scope 自身的子 frame 列表"，
 * 这样下标 1 = 第一个子 frame，不做 ±1 偏移。
 */
function childFrames(scope) {
  return childFrameList(scope);
}

/**
 * 纯逻辑版子 frame 列表：Page.frames() 可能含 mainFrame，
 * 这里统一剔掉"作用域自身"，只留真正的子 frame。snapshot 层也用它。
 */
export function childFrameList(scope) {
  if (!scope || typeof scope.frames !== "function") return [];
  var all;
  try {
    all = scope.frames();
  } catch {
    return [];
  }
  if (!Array.isArray(all)) return [];
  var self = null;
  try {
    self = typeof scope.mainFrame === "function" ? scope.mainFrame() : scope;
  } catch {
    self = null;
  }
  return all.filter(function (f) {
    return f !== self;
  });
}

export function resolveTarget(page, target) {
  var p = parseTarget(target);
  // 前缀是相对主文档编号的：入口一律归一化到 Page 那一层，
  // 否则传进来的是 mainFrame 时，它自己会被当成"第一个子 frame"。
  var scope = typeof page.mainFrame === "function" ? page : typeof page.page === "function" ? page.page() : page;
  var prefix = p.frame;
  var guard = 0;
  while (prefix && guard++ < 6) {
    var idx = frameIndex(prefix);
    var frames = childFrames(scope);
    var next = idx >= 0 ? frames[idx] : null;
    if (!next) {
      throw new Error(
        "目标 " + target + " 里的 frame 前缀 " + prefix + " 找不到对应的子 frame（这个页面一共 " +
          frames.length + " 个子 frame）。frame 序号以最新一次 snap 的 frameList 为准。"
      );
    }
    scope = next;
    var rest = prefix.indexOf(":");
    prefix = rest >= 0 ? prefix.slice(rest + 1) : "";
  }
  return { page: scope, sel: frameSelector(target), frame: p.frame };
}

/** 包一层：把 resolveTarget 的失败变成带错误码的可读错误 */
function scoped(page, target) {
  try {
    return resolveTarget(page, target);
  } catch (error) {
    var e = new Error(error.message);
    e.code = "bad-frame";
    throw e;
  }
}

/** 元素不存在时的统一错误：带 evidence，上层会补 diag */
export function notFoundError(sel) {
  var e = new Error("找不到目标： " + sel);
  e.code = "not-found";
  e.selector = sel;
  return e;
}

export async function doOpen(s, url, opts) {
  url = address(url);
  var rec = await ensurePage(s);
  var o = opts || {};
  var page = rec.page;
  if (o.newTab || isInternalPage(page.url())) {
    // 内部页（edge://、同步弹窗）导航会 ERR_ABORTED，另开一页
    page = await s.context.newPage();
    var id = attachPage(s, page);
    rec = s.pages.get(id);
  }
  var res = null;
  var attempt = 0;
  var MAX_RECOVER = 3; // 崩溃可能连击（实测强杀 renderer 后 wc=2/3/4 连续崩），给有限次机会
  while (true) {
    try {
      res = await page.goto(url, {
        waitUntil: o.waitUntil || "domcontentloaded",
        timeout: o.timeout || 30000,
      });
      break;
    } catch (error) {
      var msg = String((error && error.message) || error);
      var transient = /ERR_FAILED|ERR_CONNECTION|ERR_NETWORK|ERR_TIMED_OUT|ERR_EMPTY_RESPONSE|ERR_SOCKET|ERR_PROXY|ERR_HTTP2|ERR_SSL/i.test(msg);
      // 只重试"页面根本没落到任何地址"的那种失败：窗口是残废的，重试才有意义。
      // 已经落到过地址(site 自己的错误页)就不重试，那是在掩盖真实的站点问题。
      var deadWindow = !page.url();
      if (attempt < MAX_RECOVER && transient && deadWindow && s.engine && typeof s.engine.recover === "function") {
        attempt++;
        var fresh = await s.engine.recover(s, page);
        if (fresh) {
          page = fresh;
          var id2 = attachPage(s, page);
          rec = s.pages.get(id2);
          // 退避一下：渲染进程崩溃后内核需要片刻才能稳定，连着重试会撞上还在崩溃的新进程。
          if (attempt < MAX_RECOVER) await new Promise(function (r) { setTimeout(r, 250 * attempt); });
          continue;
        }
      }
      throw error;
    }
  }
  if (o.name) rec.name = o.name;
  var out = {
    pageId: rec.id,
    url: page.url(),
    title: await page.title().catch(function () {
      return "";
    }),
    status: res ? res.status() : null,
  };
  if (attempt) out.recovered = true;
  return out;
}

export async function doClick(s, target, opts, info) {
  var rec = await ensurePage(s);
  var page = rec.page;
  var before = s.active;
  var sc = scoped(page, target);
  var r = { sel: sc.sel, loc: sc.page.locator(sc.sel) };
  var n = await r.loc.count();
  if (!n) throw notFoundError(target);
  var idx = (opts && opts.index) || 0;
  if (idx >= n) throw notFoundError(target + " [第 " + idx + " 个，但只有 " + n + " 个]");
  var el = r.loc.nth(idx);
  if (s.engine.name !== "electron" || sc.frame) await el.scrollIntoViewIfNeeded({ timeout: 4000 }).catch(function () {});
  if (info === undefined) info = await probeTarget(s, target, opts);
  await el.click({ timeout: (opts && opts.timeout) || 15000, force: !!(opts && opts.force) });
  if (s.engine.name !== "electron") await sleep(120);
  var out = {
    clicked: (info && info.name) || target,
    url: page.url(),
    title: await page.title().catch(function () {
      return "";
    }),
  };
  if (sc.frame) out.frame = sc.frame;
  if (s.active !== before) out.newTab = true;
  return out;
}

export async function doFill(s, target, text, opts) {
  var rec = await ensurePage(s);
  var page = rec.page;
  var sc = scoped(page, target);
  var r = { sel: sc.sel, loc: sc.page.locator(sc.sel) };
  var n = await r.loc.count();
  if (!n) throw notFoundError(target);
  var el = r.loc.nth((opts && opts.index) || 0);
  if (s.engine.name !== "electron" || sc.frame) await el.scrollIntoViewIfNeeded({ timeout: 4000 }).catch(function () {});
  var force = !!(opts && opts.force);
  if (opts && opts.clear === false) await el.pressSequentially(String(text), { force: force });
  else await el.fill(String(text), { force: force });
  if (opts && opts.submit) await el.press("Enter");
  var out = { filled: sc.sel, chars: String(text).length };
  if (sc.frame) out.frame = sc.frame;
  return out;
}

export async function doType(s, target, text, opts) {
  var rec = await ensurePage(s);
  var page = rec.page;
  var sc = scoped(page, target);
  var r = { sel: sc.sel, loc: sc.page.locator(sc.sel) };
  var n = await r.loc.count();
  if (!n) throw notFoundError(target);
  var el = r.loc.nth((opts && opts.index) || 0);
  if (s.engine.name !== "electron" || sc.frame) await el.scrollIntoViewIfNeeded({ timeout: 4000 }).catch(function () {});
  if (s.engine.name !== "electron" || sc.frame) await el.click({ timeout: 5000 }).catch(function () {});
  await el.pressSequentially(String(text), { delay: (opts && opts.delay) || 24, force: !!(opts && opts.force) });
  var out = { typed: sc.sel, chars: String(text).length };
  if (sc.frame) out.frame = sc.frame;
  return out;
}

export async function doPress(s, key) {
  var rec = await ensurePage(s);
  await rec.page.keyboard.press(key);
  return { pressed: key };
}

export async function doHover(s, target, opts) {
  var rec = await ensurePage(s);
  var sc = scoped(rec.page, target);
  var r = { sel: sc.sel, loc: sc.page.locator(sc.sel) };
  var n = await r.loc.count();
  if (!n) throw notFoundError(target);
  await r.loc.nth((opts && opts.index) || 0).hover({ timeout: 8000 });
  return { hovered: sc.sel, frame: sc.frame || undefined };
}

export async function doSelect(s, target, value) {
  var rec = await ensurePage(s);
  var sc = scoped(rec.page, target);
  var r = { sel: sc.sel, loc: sc.page.locator(sc.sel) };
  var n = await r.loc.count();
  if (!n) throw notFoundError(target);
  var picked = await r.loc.first().selectOption(value);
  return { selected: picked, frame: sc.frame || undefined };
}

export async function doCheck(s, target, opts) {
  var rec = await ensurePage(s);
  var sc = scoped(rec.page, target);
  var r = { sel: sc.sel, loc: sc.page.locator(sc.sel) };
  var n = await r.loc.count();
  if (!n) throw notFoundError(target);
  var el = r.loc.nth((opts && opts.index) || 0);
  var want = opts && opts.off ? false : true;
  if (want) await el.check({ timeout: 8000 });
  else await el.uncheck({ timeout: 8000 });
  return { checked: want, frame: sc.frame || undefined };
}

export async function doScroll(s, opts) {
  var rec = await ensurePage(s);
  var page = rec.page;
  if (opts && opts.to) {
    var scTo = scoped(page, opts.to);
    await scTo.page.locator(scTo.sel).first().scrollIntoViewIfNeeded({ timeout: 6000 });
    return { scrolledTo: opts.to };
  }
  await page.evaluate(function (dy) {
    window.scrollBy(0, dy);
  }, (opts && opts.by) || 800);
  return { scrolledBy: (opts && opts.by) || 800 };
}

export async function doEval(s, expr, opts) {
  // 支持 --page：弹窗 OAuth 场景要精确读主窗的票据，不能只读 active 页。
  if (s.engine.name==="electron" && opts?.page!==undefined && !usable(s.pages.get(opts.page)))
    throw Object.assign(new Error("指定的标签不可用，已取消脚本。请重新核对 pages。"),{code:"no-such-page"});
  var rec = await getPage(s, opts && opts.page);
  var page = rec.page;
  var src = String(expr || "");
  var value;
  try {
    value = await page.evaluate(src);
  } catch (error) {
    if (/SyntaxError|Unexpected token|Illegal return/i.test(String(error && error.message))) {
      value = await page.evaluate("(async () => {" + src + "})()");
    } else {
      throw error;
    }
  }
  return { value: value === undefined ? null : value };
}

export async function doWait(s, opts) {
  var rec = await ensurePage(s);
  var page = rec.page;
  var timeout = (opts && opts.timeout) || 15000;
  const interrupt = opts?.interrupt;
  if (opts && opts.selector) {
    await page.waitForSelector(toSelector(opts.selector), { timeout: timeout, state: "visible", interrupt });
    return { waited: "selector", selector: opts.selector };
  }
  if (opts && opts.text) {
    await page.getByText(opts.text, { exact: false }).first().waitFor({ timeout: timeout, state: "visible", interrupt });
    return { waited: "text", text: opts.text };
  }
  if (opts && opts.url) {
    await page.waitForURL(new RegExp(escapeRe(opts.url)), { timeout: timeout, interrupt });
    return { waited: "url", url: page.url() };
  }
  await page.waitForLoadState("networkidle", { timeout: Math.max(timeout, 20000) }).catch(function () {});
  return { waited: "idle", url: page.url() };
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export async function doText(s, target) {
  var rec = await ensurePage(s);
  var sc = scoped(rec.page, target);
  var r = { sel: sc.sel, loc: sc.page.locator(sc.sel) };
  var n = await r.loc.count();
  if (!n) throw notFoundError(target);
  var text = await r.loc.first().innerText();
  return { text: String(text || "").trim(), frame: sc.frame || undefined };
}

export async function doAttr(s, target, name) {
  var rec = await ensurePage(s);
  var sc = scoped(rec.page, target);
  var r = { sel: sc.sel, loc: sc.page.locator(sc.sel) };
  var n = await r.loc.count();
  if (!n) throw notFoundError(target);
  return { name: name, value: await r.loc.first().getAttribute(name), frame: sc.frame || undefined };
}

export async function doCount(s, target) {
  var rec = await ensurePage(s);
  var sc = scoped(rec.page, target);
  var r = { sel: sc.sel, loc: sc.page.locator(sc.sel) };
  return { selector: sc.sel, count: await r.loc.count(), frame: sc.frame || undefined };
}

export async function doShot(s, opts) {
  var rec = await ensurePage(s);
  var page = rec.page;
  var dir = ensureDir(dirs.shots());
  var name = (opts && opts.out) || "shot-" + stamp() + ".png";
  var file = path.isAbsolute(name) ? name : path.join(dir, name);
  await page.screenshot({ path: file, fullPage: !!(opts && opts.full) });
  return {
    path: file,
    url: page.url(),
    title: await page.title().catch(function () {
      return "";
    }),
  };
}

function stamp() {
  var d = new Date();
  var p = function (n, w) {
    return String(n).padStart(w || 2, "0");
  };
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + "-" + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

export function sleep(ms) {
  return new Promise(function (r) {
    setTimeout(r, ms);
  });
}

/**
 * 断开连接，**不关浏览器**。这是保住登录态的关键：
 * 守护进程重启、升级、崩掉，都不影响浏览器里的会话。
 */
export async function closeSession(s) {
  await s.engine.close(s);
  resetSession(s);
}

/**
 * 让宿主进程退出。Electron 里"宿主"就是浏览器，所以退之前必须先把会话 cookie
 * 抄到磁盘；Edge 里守护进程和浏览器是分开的，直接退就行。
 */
export function quitHost(profile) {
  return ENGINE.quit ? ENGINE.quit(profile) : process.exit(0);
}

/* 这两个是"真的关掉浏览器"，引擎各自实现（Edge 杀进程 / Electron 关窗口退出） */
export function closeBrowser(profile) {
  return ENGINE.closeBrowser(profile);
}

export function browserInfo(profile) {
  return ENGINE.browserInfo(profile);
}

/** 引擎自述：内核在哪、cookie 备份在不在。给 doctor 用。 */
export function engineDiagnostics(profile) {
  return ENGINE.diagnostics ? ENGINE.diagnostics(profile) : { engine: ENGINE.name };
}
