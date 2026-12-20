/**
 * 构建并安装 pagehand Skill。
 *
 * 标准 Agent Skills 布局（agentskills.io）：
 *   pagehand/
 *     SKILL.md          必填：frontmatter + 指令
 *     scripts/          自带 CLI 源码（相对 import，无绝对路径）
 *       bin/ src/ host/ package.json package-lock.json
 *     references/       （预留）
 *
 * 本脚本做三件事：
 *   1. 把项目里的 CLI 源码同步进 skill/pagehand/scripts/（可移植的源）
 *   2. 只更新 ~/.workbuddy/skills/pagehand 中的发行文件，保留用户自建文件
 *   3. 本机 node_modules 用软链复用项目的，省一次 npm ci
 *
 * 单独复制到新机器后，在其 scripts/ 里执行 npm ci。
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PKG_ROOT } from "../src/util.mjs";
import { prepareSkill } from "./prepare-skill.mjs";

const dest = path.join(os.homedir(), ".workbuddy", "skills", "pagehand");

// 与离线包共用白名单。不要整目录复制本地文件或递归删除现有安装。
prepareSkill();
prepareSkill(dest);

// 3. 本机内核复用：软链 scripts/node_modules → 项目的 node_modules。
//    软链是安装产物、不在 skill 源里，所以拷到别的机器不会带坏路径；
//    Electron 45 首次运行可自动下载二进制文件。
const localModules = path.join(dest, "scripts", "node_modules");
const projectModules = path.join(PKG_ROOT, "node_modules");
const installed = ["electron", "playwright-core"].every(name =>
  fs.existsSync(path.join(projectModules, name, "package.json"))
);
if (fs.lstatSync(localModules, { throwIfNoEntry:false })) {
  console.log("保留已有依赖。请核对版本与 scripts/package-lock.json 一致。");
} else if (installed) {
  try {
    fs.symlinkSync(projectModules, localModules, "junction");
    console.log("复用依赖 " + projectModules);
  } catch (e) {
    console.log("软链失败（" + e.message + "），请在 " + path.dirname(localModules) + " 里执行 npm ci");
  }
} else {
  console.log("尚未安装依赖，请在 " + path.dirname(localModules) + " 里执行 npm ci");
}

console.log("装好了： " + dest);
console.log("ph 入口： " + path.join(dest, "scripts", "bin", "ph.mjs"));
console.log("在 WorkBuddy / Claude Code 里新开会话即可使用（Skill 名 pagehand）。");
