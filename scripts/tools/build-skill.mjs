import fs from "node:fs";
import path from "node:path";
import {buildLauncher} from "./launcher/build.mjs";
import {modules} from "./prepare-electron.mjs";
import assert from "node:assert/strict";
import {PKG_ROOT as root,VERSION} from "../src/util.mjs";

export const source = path.dirname(root);
const read = f => JSON.parse(fs.readFileSync(f,"utf8"));
const copy = (from,to,include=()=>true) => fs.cpSync(from,to,{
  recursive:true, force:false, errorOnExist:true,
  filter:item=>{
    if (fs.lstatSync(item).isSymbolicLink()) throw Error("Unexpected link: " + item);
    return include(path.relative(from,item).replaceAll("\\","/"));
  }
});

function copyScripts(to) {
  fs.mkdirSync(to,{recursive:true});
  for(const dir of ["bin","src","host"]) {
    const from=path.join(root,dir);
    for(const item of fs.readdirSync(from)) {
      if (/^[\w.-]+\.(?:c?js|mjs|css|html)$/.test(item))
        copy(path.join(from,item),path.join(to,dir,item));
    }
  }
  const manifest=read(path.join(root,"package.json"));
  delete manifest.scripts; // test runner and packaging tools live only in the development tree
  fs.writeFileSync(path.join(to,"package.json"),JSON.stringify(manifest,null,2)+"\n");
  copy(path.join(root,"package-lock.json"),path.join(to,"package-lock.json"));
  copy(path.join(root,"network.json"),path.join(to,"network.json"));
}

function copyRuntime(to) {
  assert.equal(process.platform,"win32");
  assert.equal(process.arch,"x64");
  const runtime=path.join(to,"runtime");
  copy(process.execPath,path.join(runtime,"node.exe"));
  const license=path.join(path.dirname(process.execPath),"LICENSE");
  if(!fs.existsSync(license)) throw Error("找不到与 node.exe 配套的 LICENSE。请使用完整的 Node.js Windows x64 发行目录。");
  copy(license,path.join(runtime,"LICENSE-node.txt"));
  for(const name of ["electron","playwright-core"]) {
    const pkg=path.join(modules,name);
    // Playwright's own CLI skills are unrelated and may be picked up as separate skills.
    copy(pkg,path.join(to,"node_modules",name),p=>
      p!=="lib/tools/skills" && !/\.(cmd|bat)$/i.test(p) && !/(^|\/)node_modules$/.test(p));
  }
  assert.ok(fs.existsSync(path.join(to,"node_modules/electron/dist/electron.exe")));
}

export function buildSkill(dest,temp) {
  assert.equal(path.basename(dest),"pagehand");
  assert.ok(!fs.existsSync(dest),"Use a new empty staging location");
  for (const name of ["SKILL.md","LICENSE","SECURITY.md","guide.html",
    ...["browser","handoff","workflows","team","acceptance"].map(n=>"references/"+n+".md"),
    ...["params.example.json","team-list.csv","team-sample.json","verify.example.json",
        "pagehand.ico","start.html","demo.html","team.html","monitor.html","handoff.html"].map(n=>"assets/"+n)]) {
    copy(path.join(source,name),path.join(dest,name));
  }
  const scripts=path.join(dest,"scripts");
  copyScripts(scripts);
  copyRuntime(scripts);
  buildLauncher(dest,temp);
  checkSkill(dest);
}

export function checkSkill(dir) {
  const entries=fs.readdirSync(dir,{recursive:true}).map(x=>x.replaceAll("\\","/"));
  assert.deepEqual(entries.filter(p=>/(^|\/)SKILL\.md$/i.test(p)),["SKILL.md"]);
  assert.ok(!entries.some(p=>/\.(?:cmd|bat|log|tmp)$|(^|\/)(?:profiles|shots|\.tmp|\.git|\.env|daemon\.json)(\/|$)/i.test(p)));
  const files=entries.filter(p=>!p.startsWith("scripts/node_modules/") && !p.startsWith("scripts/runtime/"));
  for (const name of files.filter(p=>/\.(?:md|html|yaml)$/i.test(p))) {
    const body=fs.readFileSync(path.join(dir,name),"utf8");
    assert.ok(!/\b[\w-]+\.cmd\b/i.test(body),"Legacy launcher: "+name);
    for (const [,link] of body.matchAll(/\]\(([^)]+)\)/g)) {
      const local=link.split("#")[0];
      if (!local || /^[a-z]+:/i.test(local)) continue;
      const target=path.resolve(dir,path.dirname(name),local);
      assert.ok(target.startsWith(dir+path.sep)&&fs.existsSync(target),"Broken link: "+name+" -> "+link);
    }
  }
  const skill=fs.readFileSync(path.join(dir,"SKILL.md"),"utf8");
  assert.ok(/^name: pagehand\r?$/m.test(skill) && skill.includes(VERSION),"Check the skill name and version");
  assert.equal(read(path.join(dir,"scripts/package.json")).version,VERSION);
  assert.equal(read(path.join(dir,"scripts/package-lock.json")).version,VERSION);
  assert.equal(typeof read(path.join(dir,"scripts/network.json")).fullTrust,"boolean");
  for(const f of ["LICENSE","SECURITY.md","guide.html","scripts/host/toolbar.css",
    "PageHand.exe","scripts/runtime/node.exe","scripts/runtime/LICENSE-node.txt",
    ...["LICENSE","dist/electron.exe","dist/LICENSE","dist/LICENSES.chromium.html"].map(f=>"scripts/node_modules/electron/"+f),
    ...["index.js","LICENSE","NOTICE","ThirdPartyNotices.txt"].map(f=>"scripts/node_modules/playwright-core/"+f)])
    assert.ok(entries.includes(f),"Missing runtime file: "+f);
}
