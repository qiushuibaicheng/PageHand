/**
 * Edge 引擎：起本机 Edge（带隔离的 --user-data-dir 与调试端口），守护进程通过 CDP 连上去。
 *
 * 优点：能 --attach 到你日常那个浏览器，直接继承全部已登录会话。
 * 缺点：要一个调试端口；Edge 已经在跑时容易连到旧实例或撞 profile 锁；
 *       杀进程与端口复用这类事容易"时好时坏"。
 * 所以它现在是**可选引擎**（--engine edge），默认走 Electron。
 *
 * 引擎契约（session.mjs 只依赖这五个）：
 *   name / boot(s) / alive(s) / createContext(s) / close(s)   + closeBrowser(profile) / browserInfo(profile)
 */
import { chromium } from "playwright-core";
import { dirs, ensureDir } from "./util.mjs";
import { browserInfo, cdpAlive, clearBrowserRecord, findBrowserExe, launchBrowser } from "./proc.mjs";

export const name = "edge";

export async function boot() {
  /* 不需要预热：浏览器是第一次用时才起的 */
}

export async function alive(s) {
  if (!s.context) return false;
  if (s.mode === "bundled") return true;
  return !!(s.browser && s.browser.isConnected());
}

export async function createContext(s) {
  var cfg = s.cfg;

  if (cfg.attach) {
    var url = /^https?:\/\//.test(cfg.attach) ? cfg.attach : "http://127.0.0.1:" + String(cfg.attach).replace(/\D/g, "");
    s.browser = await chromium.connectOverCDP(url, { timeout: 10000 });
    s.mode = "attach";
    var ctxs = s.browser.contexts();
    return ctxs[0] || (await s.browser.newContext());
  }

  if (findBrowserExe(cfg.channel || "msedge")) {
    // 之前起过的浏览器还活着就直接接上——登录态和窗口都还在
    var rec = browserInfo(cfg.profile);
    if (rec && rec.alive && (await cdpAlive(rec.port))) {
      try {
        s.browser = await chromium.connectOverCDP("http://127.0.0.1:" + rec.port, { timeout: 15000 });
        s.owned = rec;
        s.mode = "own";
        var own = s.browser.contexts();
        return own[0] || (await s.browser.newContext());
      } catch {
        // 端口在但不让接（多半是刚被杀还没死透），清记录重起
      }
    }
    if (rec) clearBrowserRecord(cfg.profile);

    var fresh = await launchBrowser(cfg.profile, { channel: cfg.channel, headless: cfg.headless });
    s.browser = await chromium.connectOverCDP("http://127.0.0.1:" + fresh.port, { timeout: 20000 });
    s.owned = fresh;
    s.mode = "own";
    var own2 = s.browser.contexts();
    return own2[0] || (await s.browser.newContext());
  }

  // 兜底：用 Playwright 自带内核（要 npx playwright install chromium，一般用不上）
  s.mode = "bundled";
  return chromium.launchPersistentContext(ensureDir(dirs.profile(cfg.profile)), {
    headless: !!cfg.headless,
    viewport: { width: 1280, height: 900 },
    locale: "zh-CN",
    acceptDownloads: true,
  });
}

export async function close(s) {
  if (s.mode === "bundled" && s.context) await s.context.close().catch(function () {});
  // own / attach：只丢引用，CDP 连接随进程退出自然断开，浏览器和登录态都留着
}

export function diagnostics(profile) {
  return {
    engine: "edge",
    exe: findBrowserExe("msedge") || null,
    record: browserInfo(profile),
  };
}

export function quit() {
  process.exit(0);
}

export { closeBrowser, browserInfo } from "./proc.mjs";
