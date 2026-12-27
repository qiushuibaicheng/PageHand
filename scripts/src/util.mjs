import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";

/** 项目根（代码在哪） */
export const PKG_ROOT = path.resolve(fileURLToPath(new URL("..", import.meta.url)));

export const VERSION = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, "package.json"), "utf8")).version;

/**
 * 运行数据根（profile / 截图 / 日志在哪）。
 * 默认放在用户主目录下的 pagehand/，一眼能找到、能自己改；PH_HOME 可覆盖。
 */
export function home() {
  return process.env.PH_HOME || path.join(os.homedir(), "pagehand");
}

export const dirs = {
  home,
  profile: (name) => path.join(home(), "profiles", safeName(name)),
  runtime: (name) => path.join(home(), "runtime", safeName(name)),
  shots: () => path.join(home(), "shots"),
};

export function safeName(v) {
  var s = String(v || "default").trim() || "default";
  return s.replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 40);
}

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value) {
  ensureDir(path.dirname(file));
  var tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export function truncate(s, n) {
  s = String(s == null ? "" : s);
  return s.length > n ? s.slice(0, n) + "…" : s;
}

export function oneLine(s) {
  return String(s == null ? "" : s).replace(/\s+/g, " ").trim();
}

/** 只留主机名，去掉端口与账号信息，绝不回显 cookie 值 */
export function hostOf(url) {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * 窗口全部关闭时，宿主到底该不该退出。
 *
 * daemon 与 Electron 浏览器同进程，常驻是刻意设计（登录态和 HTTP 端点都在
 * 这个进程里）。渲染进程崩溃（OOM、杀软插手）会连带销毁窗口，此时若直接
 * app.quit()，一次崩溃就带走整个服务，还把崩溃瞬间刚建的新窗一起陪葬——
 * 表现就是"程序自动消失"和"冷启动首条 open 失败"。
 *
 * 所以：只有用户/CLI 显式要求退出才退。窗口意外全关时保持 daemon 活着，
 * 下一条命令会走 ensureContext 的自愈路径重建窗口。
 *
 * @param {{explicit?: boolean}} intent 退出意图
 * @returns {boolean}
 */
export function shouldQuitHost(intent) {
  return !!(intent && intent.explicit);
}
