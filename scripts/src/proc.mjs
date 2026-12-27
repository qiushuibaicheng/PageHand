/**
 * 浏览器进程的事：找可执行文件、起之前先看有没有活着的、关的时候等它真退出。
 *
 * 单独一个模块，是为了让 CLI 能直接关浏览器（不必先拉起守护进程），
 * 也避免为这点事把 playwright-core 拖进命令行启动路径。
 */
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { spawn } from "node:child_process";
import { dirs, ensureDir, readJson, writeJson } from "./util.mjs";

const WIN_CANDIDATES = {
  msedge: [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ],
  chrome: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  ],
};

export function findBrowserExe(channel) {
  if (process.env.PH_BROWSER && fs.existsSync(process.env.PH_BROWSER)) return process.env.PH_BROWSER;
  var list = WIN_CANDIDATES[channel || "msedge"] || [];
  for (var i = 0; i < list.length; i++) {
    if (fs.existsSync(list[i])) return list[i];
  }
  return "";
}

export function browserFile(profile) {
  return path.join(dirs.runtime(profile), "browser.json");
}

export function browserInfo(profile) {
  var rec = readJson(browserFile(profile), null);
  if (!rec || !rec.pid) return null;
  rec.alive = pidAlive(rec.pid);
  return rec;
}

export function writeBrowserRecord(profile, rec) {
  writeJson(browserFile(profile), rec);
}

export function clearBrowserRecord(profile) {
  try {
    fs.rmSync(browserFile(profile), { force: true });
  } catch {}
}

export function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function sleep(ms) {
  return new Promise(function (r) {
    setTimeout(r, ms);
  });
}

export function freePort() {
  return new Promise(function (resolve, reject) {
    var srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", function () {
      var p = srv.address().port;
      srv.close(function () {
        resolve(p);
      });
    });
  });
}

export async function cdpAlive(port) {
  if (!port) return false;
  try {
    var res = await fetch("http://127.0.0.1:" + port + "/json/version", { signal: AbortSignal.timeout(900) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function waitCdp(port, ms) {
  var deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await cdpAlive(port)) return true;
    await sleep(200);
  }
  return false;
}

/**
 * 用 --user-data-dir 起一个独立浏览器。它活得比守护进程久，所以登录态不受守护进程重启影响。
 */
export async function launchBrowser(profile, opts) {
  var o = opts || {};
  var exe = findBrowserExe(o.channel);
  if (!exe) {
    throw new Error(
      "找不到 " + (o.channel || "msedge") + " 的可执行文件。可以 --channel chrome，或用环境变量 PH_BROWSER 指定浏览器路径。"
    );
  }
  var port = o.port || (await freePort());
  var userDataDir = ensureDir(dirs.profile(profile));
  var args = [
    "--user-data-dir=" + userDataDir,
    "--remote-debugging-port=" + port,
    "--no-first-run",
    "--no-default-browser-check",
    "--disable-features=Translate",
    "--window-size=1280,900",
    "--lang=zh-CN",
    "about:blank",
  ];
  if (o.headless) args.unshift("--headless=new");

  var child = spawn(exe, args, { detached: true, stdio: "ignore", windowsHide: true });
  child.unref();

  var ok = await waitCdp(port, o.waitMs || 25000);
  if (!ok) {
    // 起不来就把这个半成品收掉，别留孤儿占住 profile
    await killTree(child.pid);
    throw new Error(
      "浏览器起来了但调试端口没响应（端口 " + port + "）。常见原因：profile 目录被另一个浏览器实例占着（先 ph close-browser），或安全软件拦了调试端口。"
    );
  }

  var rec = {
    pid: child.pid,
    port: port,
    exe: exe,
    headless: !!o.headless,
    startedAt: new Date().toISOString(),
  };
  writeBrowserRecord(profile, rec);
  return rec;
}

/** 关掉进程树。Windows 上必须 /T，否则渲染进程会变孤儿继续占着 profile。 */
export async function killTree(pid) {
  if (!pid) return false;
  try {
    var killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    await new Promise(function (resolve) {
      killer.on("close", resolve);
      killer.on("error", resolve);
    });
    return true;
  } catch {
    try {
      process.kill(pid);
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * 真关浏览器：等进程真的没了才删记录。
 * 不等的话下一轮起浏览器会撞上 profile 锁，Chromium 会把新实例转给旧实例，
 * 然后新的调试端口永远起不来——表现就是"时好时坏"。
 */
export async function closeBrowser(profile, opts) {
  var rec = browserInfo(profile);
  if (!rec) return { closed: false, message: "没有记录到浏览器进程，可能本来就没起过" };
  if (!rec.alive) {
    clearBrowserRecord(profile);
    return { closed: false, pid: rec.pid, message: "进程已经不在了，清掉记录" };
  }

  await killTree(rec.pid);
  var deadline = Date.now() + ((opts && opts.waitMs) || 8000);
  while (Date.now() < deadline && pidAlive(rec.pid)) {
    await sleep(150);
  }
  var alive = pidAlive(rec.pid);
  if (!alive) clearBrowserRecord(profile);
  return {
    closed: !alive,
    pid: rec.pid,
    waitedMs: (opts && opts.waitMs) || 8000,
    message: alive
      ? "进程还在，可能是系统还没回收。过一会儿再试 ph close-browser。"
      : "浏览器已关闭（会话型 cookie 会随之失效，下次要重新登录）",
  };
}
