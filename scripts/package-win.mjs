// Build from an explicit allowlist. Never copy browser state, logs, or user-installed skills.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { PKG_ROOT as root } from "../src/util.mjs";
import { prepareSkill } from "./prepare-skill.mjs";
import assert from "node:assert/strict";

assert.equal(process.platform, "win32");
assert.equal(process.arch, "x64");
const version = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")).version;
const name = "PageHand-v" + version + "-Windows-x64.zip";
const archive = path.join(root, name);
const temp = path.join(root, ".tmp");
fs.mkdirSync(temp,{recursive:true});
const stage = fs.mkdtempSync(path.join(temp,"build-"));
const portable = path.join(stage,"pagehand");
const modules = path.join(root,"node_modules");
const copy = (from, to) => fs.cpSync(from, to, {
  recursive:true, filter:item => {
    if (fs.lstatSync(item).isSymbolicLink()) throw new Error("Unexpected link: " + item);
    return true;
  }
});

// Electron 45 downloads its binary on first use; npm ci alone only installs the JS package.
if (!fs.existsSync(path.join(modules,"electron","dist","electron.exe"))) {
  execFileSync(process.execPath, [path.join(modules,"electron","install.js")], {
    windowsHide:true, stdio:"inherit"
  });
}
prepareSkill();
prepareSkill(portable, { crlf:true });
assert.ok(fs.existsSync(path.join(portable, "LICENSE")));
copy(process.execPath,path.join(portable,"tools/node.exe"));
copy(path.join(path.dirname(process.execPath),"LICENSE"),path.join(portable,"tools/LICENSE-node.txt"));
for (const pkg of ["electron","playwright-core"]) {
  copy(path.join(modules,pkg),path.join(portable,"scripts/node_modules",pkg));
}
assert.ok(fs.existsSync(path.join(portable,"scripts/node_modules/electron/dist/electron.exe")));
const tar = path.join(process.env.SystemRoot,"System32/tar.exe");
const zip = path.join(stage,name);
execFileSync(tar,["-a","-cf",zip,"-C",stage,"pagehand"],{windowsHide:true});
const entries = execFileSync(tar,["-tf",zip],{encoding:"utf8",windowsHide:true}).trim().split(/\r?\n/);
assert.ok(entries.every(p=>p.startsWith("pagehand/")&&!p.includes("../")));
assert.ok(!entries.some(p=>/^pagehand\/(?:scripts\/)?(?:\.tmp|profiles|runtime|shots)\//i.test(p)));
fs.copyFileSync(zip,archive);
console.log(JSON.stringify({archive,files:entries.length,bytes:fs.statSync(archive).size}));
