import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {PKG_ROOT} from "../src/util.mjs";

const json = file => JSON.parse(fs.readFileSync(file, "utf8"));
export const modules = path.join(PKG_ROOT, "node_modules");
export const electron = path.join(modules, "electron");
const lock = json(path.join(PKG_ROOT, "package-lock.json"));
const version = lock.packages["node_modules/electron"].version;

export function prepareElectron() {
  const [major, minor] = process.versions.node.split(".").map(Number);
  if (process.platform !== "win32" || process.arch !== "x64" || major < 22 || (major === 22 && minor < 12))
    throw Error("请在 Windows x64 上使用 64 位 Node.js 22.12+。推荐 Node.js 24 x64。");
  if (process.env.ELECTRON_OVERRIDE_DIST_PATH || process.env.ELECTRON_INSTALL_ARCH && process.env.ELECTRON_INSTALL_ARCH !== "x64" ||
      process.env.ELECTRON_INSTALL_PLATFORM && process.env.ELECTRON_INSTALL_PLATFORM !== "win32")
    throw Error("当前环境指定了其他 Electron 路径或架构。请在未覆盖 Electron 安装位置的终端构建。");
  for (const name of ["electron","playwright-core"]) {
    const manifest = path.join(modules, name, "package.json");
    if (!fs.existsSync(manifest) || json(manifest).version !== lock.packages["node_modules/"+name].version)
      throw Error("缺少锁定版本的 " + name + "。请在源码 scripts 目录运行 npm ci --include=dev --ignore-scripts。");
  }
  const text = file => fs.existsSync(path.join(electron, file)) ? fs.readFileSync(path.join(electron, file), "utf8").trim() : "";
  const ready = () => text("path.txt") === "electron.exe" &&
    text("dist/version").replace(/^v/, "") === version && fs.existsSync(path.join(electron, "dist", "electron.exe"));
  if (!ready()) {
    console.log("正在从缓存或配置的下载源准备 Electron " + version + " (win32-x64) …");
    execFileSync(process.execPath,[path.join(electron, "install.js")], {
      cwd:PKG_ROOT, windowsHide:true, stdio:"inherit",
      env:{...process.env, ELECTRON_INSTALL_PLATFORM:"win32", ELECTRON_INSTALL_ARCH:"x64"}
    });
    if (!ready()) throw Error("Electron 内核不完整。检查安装日志、下载源和目录写入权限。");
  }
  console.log("Electron " + version + " 已就绪。");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) prepareElectron();
