/**
 * CLI 侧的客户端：找守护进程、没有就拉起来、发一条命令、拿 JSON 回来。
 * Agent 不需要知道守护进程存在——直接 ph snap 就会自动起。
 */
import fs from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import { PKG_ROOT, dirs, ensureDir, home, readJson, safeName } from "./util.mjs";
import { pidAlive } from "./proc.mjs";
import { readFullTrust } from "./network-mode.mjs";

const DAEMON = path.join(PKG_ROOT, "src", "daemon.mjs");
const HOST = path.join(PKG_ROOT, "host", "main.mjs");
const require_ = createRequire(import.meta.url);

/** electron 包的 index.js 在 node 里就返回内核可执行文件路径 */
/**
 * 给宿主的环境变量。
 * 必须删掉 ELECTRON_RUN_AS_NODE：很多开发环境（IDE、Agent 宿主、CI）会把它设成 1，
 * 那个变量会让 electron.exe 退回"当成 node 跑"，于是 require('electron') 拿到的是
 * 一个可执行文件路径而不是 API 对象，启动起来毫无反应。踩过一次，记在这。
 */
function hostEnv() {
  var env = Object.assign({}, process.env, { PH_HOME: home() });
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_NO_ATTACH_CONSOLE;
  return env;
}

function electronExe() {
  try {
    var p = require_("electron");
    return typeof p === "string" && fs.existsSync(p) ? p : null;
  } catch {
    return null;
  }
}

export function daemonFile(profile) {
  return path.join(dirs.runtime(profile), "daemon.json");
}

/** 宿主的原始输出落盘位置（每次启动覆盖，只留最近一次） */
function hostLog(profile) {
  try {
    ensureDir(dirs.runtime(profile));
    var fd = fs.openSync(path.join(dirs.runtime(profile), "host.log"), "w");
    return fd;
  } catch {
    return "ignore";
  }
}

// A short-lived CLI only talks to the loopback daemon. Avoid loading fetch for every invocation.
function sendLocal(info, payload, timeout) {
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: "127.0.0.1", port: info.port, path: payload ? "/rpc" : "/health",
      method: payload ? "POST" : "GET", signal: AbortSignal.timeout(timeout),
      headers: payload ? { "content-type": "application/json", "x-ph-token": info.token } : {},
    }, res => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { body += chunk; });
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.end(payload);
  });
}

export async function health(info) {
  if (!info?.port) return false;
  try {
    const res = await sendLocal(info, null, 1500);
    const body = JSON.parse(res.body);
    return res.status === 200 && body?.ok ? body : false;
  } catch { return false; }
}

export async function readInfo(profile) {
  var info = readJson(daemonFile(profile), null);
  if (!info || !info.port) return null;
  var h = await health(info);
  return h ? info : null;
}

function compatible(info,o) {
  // Status and shutdown always work, including after an upgrade or config edit.
  if (!o.version) return info;
  if (info.version !== o.version) {
    throw new Error("当前 profile 的宿主是 v" + info.version + "。请保存页面后用 ph stop 正常退出旧宿主，或加 --profile new07 使用独立身份。");
  }
  const electron=info.engine==="electron";
  if ((o.engine && o.engine!==info.engine) || (electron && readFullTrust()!==info.fullTrust)) {
    const active=electron ? (info.fullTrust ? "内网全信任" : "严格模式") : "Edge";
    throw Object.assign(Error("当前身份正在运行"+active+"，与本次设置不同。请先保存页面，使用同一身份执行 ph stop 后再打开，或选择其他 --profile。"),{code:"mode-conflict"});
  }
  return info;
}

export async function ensureDaemon(profile, opts) {
  var o = opts || {};
  var info = await readInfo(profile);
  if (info) return compatible(info,o);

  // 残留的 daemon.json（进程已经死了）先清掉，别让后面的读端口读到鬼
  try {
    fs.rmSync(daemonFile(profile), { force: true });
  } catch {}

  // 引擎：显式指定 > 上一次这个 profile 用的 > 默认 electron
  var prev = readJson(daemonFile(profile), null);
  var engine = String(o.engine || (prev && prev.engine) || "electron");
  if (o.attach && !o.engine) engine = "edge";

  var args = ["--profile", profile];
  if (o.headless) args.push("--headless");
  if (o.channel) args.push("--channel", String(o.channel));
  if (o.attach) args.push("--attach", String(o.attach));

  var exe = process.execPath;
  var child;
  if (engine === "electron") {
    const trust=readFullTrust();
    exe = electronExe();
    if (!exe) {
      throw new Error(
        "找不到 Electron 内核（node_modules/electron）。先在项目里跑一次 npm i；" +
          "或者临时改用本机 Edge：ph <命令> --engine edge"
      );
    }
    child = spawn(exe, [HOST].concat(args), {
      detached: true,
      // Electron 自己的 stdout/stderr 必须留住：它崩在渲染/GPU/网络服务时，
      // 只有那里写着原因。留在 <runtime>/<profile>/host.log（每次启动覆盖），
      // 出问题时能直接看，而不是盯着一个 ERR_FAILED 猜。
      stdio: ["ignore", hostLog(profile), hostLog(profile)],
      windowsHide: false, // 窗口要让你看得见
      env: {...hostEnv(), PAGEHAND_FULL_TRUST:trust?"1":"0"},
    });
  } else {
    child = spawn(exe, [DAEMON].concat(args), {
      detached: true,
      stdio: ["ignore", hostLog(profile), hostLog(profile)],
      windowsHide: true,
      env: hostEnv(),
    });
  }
  child.unref();

  // Electron 首次起来要拉内核 + 建窗口，比 node 守护进程慢
  var deadline = Date.now() + (o.waitMs || (engine === "electron" ? 40000 : 20000));
  while (Date.now() < deadline) {
    await sleep(60);
    var now = await readInfo(profile);
    if (now) return compatible(now,o);
  }
  throw new Error(
    "宿主没起来（engine=" + engine + "）。看日志： " + path.join(dirs.runtime(profile), "daemon.log") +
      "（常见原因：Electron 内核没装好、端口被占、profile 目录被另一个实例锁着、被杀软拦）"
  );
}

export async function rpc(profile, cmd, args, opts) {
  var o = opts || {};
  var info = o.existing || await ensureDaemon(profile, o);
  var res;
  try {
    res = await sendLocal(info, JSON.stringify({ cmd, args: args || {} }), o.timeoutMs || 240000);
  } catch (error) {
    return {
      ok: false,
      error: "daemon-unreachable",
      message: "连不上守护进程（" + String(error && error.message) + "）。试试 ph restart。",
    };
  }
  var body;
  try {
    body = JSON.parse(res.body);
  } catch {
    return { ok: false, error: "bad-response", message: "守护进程返回的不是 JSON" };
  }
  if (res.status === 401) return { ok: false, error: "bad-token", message: "令牌过期，ph restart 一下" };
  return body;
}

export async function stopDaemon(profile, existing, command="stop") {
  // Stop must never launch a fresh host or signal an unrelated, reused pid.
  const info = existing || await readInfo(profile);
  if (!info) return { ok:true, data:{stopped:false,message:"宿主已经退出"} };
  const out = await rpc(profile,command,{}, {existing:info, timeoutMs:5000});
  if (out?.ok === false) return out;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const current = readJson(daemonFile(profile),null);
    if (current?.token !== info.token && !pidAlive(info.pid))
      return command==="close-browser" ? out : {ok:true,data:{stopped:true}};
    await sleep(50);
  }
  return {ok:false,error:"stop-timeout",message:"宿主尚未退出，请检查是否存在未关闭的系统对话框。"};
}

// Only enumerate this copy's Electron hosts. Never launch a host to check it,
// enumerate arbitrary system processes, or return daemon tokens to the CLI.
export async function installedHosts(stop=false) {
  const dir=path.join(home(),"runtime");
  const folders=fs.existsSync(dir)?fs.readdirSync(dir,{withFileTypes:true}):[];
  const matches=await Promise.all(folders.filter(f=>f.isDirectory()).map(async folder=>{
    const info=readJson(path.join(dir,folder.name,"daemon.json"),null);
    if (info?.engine!=="electron" || info.installRoot!==PKG_ROOT ||
        safeName(info.profile)!==folder.name || !Number.isInteger(info.port)) return;
    const {profile,pid,version,headless}=info;
    const online=await health(info);
    if (!online || online.pid!==pid || online.profile!==profile) return;
    const item={profile,pid,version,headless};
    if(stop){
      const result=await stopDaemon(profile,info);
      item.stopped=result.ok && result.data?.stopped===true;
      if(!item.stopped)item.error=result.error;
    }
    return item;
  }));
  const instances=matches.filter(Boolean);
  const data={count:instances.length,instances};
  if(stop && instances.some(i=>!i.stopped))
    return {ok:false,error:"stop-incomplete",message:"部分身份未能退出，请检查对应窗口或任务。",...data};
  return {ok:true,data};
}

export function sleep(ms) {
  return new Promise(function (r) {
    setTimeout(r, ms);
  });
}
