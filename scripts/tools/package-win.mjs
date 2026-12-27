// Build from source into a new directory. No browser profile, installed Skill or global CLI is read.
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {VERSION} from "../src/util.mjs";
import {buildSkill,source} from "./build-skill.mjs";
import {prepareElectron} from "./prepare-electron.mjs";

const args=process.argv.slice(2);
if (args.length && (args.length!==2 || args[0]!=="--out" || !args[1].trim()))
  throw Error("用法：npm run package:win [-- --out 新目录]");
const out=path.resolve(args[1]||path.join(source,"dist"));
if (fs.existsSync(out))
  throw Error("为保留已有文件，未覆盖 "+out+"。请用 npm run package:win -- --out 新目录。");
prepareElectron();
const tar=path.join(process.env.SystemRoot,"System32","tar.exe");
if (!fs.existsSync(tar)) throw Error("未找到 Windows 自带的 tar.exe，请使用带此工具的 Windows x64 构建机。");
const name="PageHand-v"+VERSION+"-Windows-x64.zip";
fs.mkdirSync(path.dirname(out),{recursive:true});
const stage=fs.mkdtempSync(path.join(path.dirname(out),".pagehand-build-"));
try {
  const dir=path.join(stage,"pagehand");
  buildSkill(dir,stage);
  fs.unlinkSync(path.join(stage,"LauncherVersion.cs"));
  const zip=path.join(stage,name);
  execFileSync(tar,["-a","-cf",zip,"-C",stage,"pagehand"],{windowsHide:true});
  const entries=execFileSync(tar,["-tf",zip],{encoding:"utf8",windowsHide:true}).trim().split(/\r?\n/);
  assert.ok(entries.every(p=>p.startsWith("pagehand/")&&!p.includes("../")));
  assert.equal(entries.filter(p=>/\/SKILL\.md$/i.test(p)).length,1);
  assert.ok(!entries.some(p=>/\.(cmd|bat)$/i.test(p)));
  for(const name of ["PageHand.exe","scripts/runtime/node.exe","scripts/node_modules/electron/dist/electron.exe"])
    assert.ok(entries.includes("pagehand/"+name));
  fs.renameSync(stage,out);
  console.log("双击入口",path.join(out,"pagehand","PageHand.exe"));
  console.log("离线包",path.join(out,name));
} catch (e) {
  console.error("构建未完成。检查临时目录",stage);
  throw e;
}
