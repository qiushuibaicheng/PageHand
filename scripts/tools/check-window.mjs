// Real desktop smoke test, launched by a developer. Uses its own profile storage and only local fixtures.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {pathToFileURL} from "node:url";
import {setTimeout as wait} from "node:timers/promises";
import {source,checkSkill} from "./build-skill.mjs";
const skill=path.resolve(process.argv[2] || path.join(source,"dist","pagehand"));
checkSkill(skill);
const node=path.join(skill,"scripts/runtime/node.exe"),exe=path.join(skill,"PageHand.exe"),cli=path.join(skill,"scripts/bin/ph.mjs");
const home=fs.mkdtempSync(path.join(os.tmpdir(),"pagehand-window-"));
const env={...process.env,PH_HOME:home,PATH:process.env.SystemRoot+"\\System32"};
delete env.PAGEHAND_FULL_TRUST;
delete env.NODE_PATH;
delete env.NODE_OPTIONS;
const options={env,cwd:home,windowsHide:true,timeout:40000,encoding:"utf8"};
const ph=(...args)=>JSON.parse(execFileSync(node,[cli,...args,"--compact"],options));
const launch=()=>execFileSync(exe,[],{...options,stdio:"ignore"});
const win=(pid,mode)=>{
  const code=[
    "Add-Type -Namespace Test -Name Window -MemberDefinition '"+[
      '[System.Runtime.InteropServices.DllImport("user32.dll")]public static extern bool ShowWindowAsync(System.IntPtr h,int n);',
      '[System.Runtime.InteropServices.DllImport("user32.dll")]public static extern bool IsIconic(System.IntPtr h);',
      '[System.Runtime.InteropServices.DllImport("user32.dll")]public static extern bool IsWindowVisible(System.IntPtr h);'
    ].join("")+"'",
    "$w=(Get-Process -Id "+Number(pid)+").MainWindowHandle",
    'if($w -eq [IntPtr]::Zero){throw "no visible window"}',
    ...(mode==="close"?['if(!(Get-Process -Id '+Number(pid)+').CloseMainWindow()){throw "Could not send WM_CLOSE"}']:[]),
    ...(mode==="minimize"?["[void][Test.Window]::ShowWindowAsync($w,6);Start-Sleep -Milliseconds 360"]:[]),
    '[pscustomobject]@{handle=$w.ToInt64();min=[Test.Window]::IsIconic($w);visible=[Test.Window]::IsWindowVisible($w)}|ConvertTo-Json -Compress'
  ].join(";");
  return JSON.parse(execFileSync(path.join(process.env.SystemRoot,"System32/WindowsPowerShell/v1.0/powershell.exe"),["-NoProfile","-NonInteractive","-Command",code],options));
};
try {
  launch();
  const a=ph("status");
  assert.equal(a.fullTrust,JSON.parse(fs.readFileSync(path.join(skill,"scripts/network.json"),"utf8")).fullTrust);
  assert.equal(a.profile,"default");
  assert.ok(!a.headless && a.pages.length===1 && a.pages[0].url.endsWith("/assets/start.html"));
  const w=win(a.pid);
  assert.ok(w.visible && !w.min);
  console.log("First launch: visible, local welcome, default profile");
  ph("open",pathToFileURL(path.join(skill,"assets","team.html")).href,"--new");
  ph("fill","#ticket","1002");
  const before=ph("status");
  assert.equal(before.pages.length,2);
  assert.ok(win(before.pid,"minimize").min);
  launch();
  await wait(350);
  const after=ph("status"), restored=win(after.pid);
  assert.equal(after.fullTrust,a.fullTrust);
  assert.equal(after.pid,before.pid);
  assert.deepEqual(after.pages.map(p=>[p.id,p.url]),before.pages.map(p=>[p.id,p.url]));
  assert.equal(after.active,before.active);
  assert.deepEqual(restored,w);
  assert.ok(JSON.stringify(ph("eval","document.querySelector('#ticket').value")).includes("1002"));
  console.log("Second launch: same HWND, restored, both tabs, active tab and unsaved field preserved");
  win(after.pid,"close");
  const alive=()=>{try{process.kill(after.pid,0);return true;}catch(e){if(e.code==="ESRCH")return false;throw e;}};
  for(let i=0;i<100&&alive();i++)await wait(50);
  assert.ok(!alive(),"WM_CLOSE left the Electron host running");
  assert.ok(!fs.existsSync(path.join(home,"runtime","default","daemon.json")));
  assert.equal(ph("status","--all").count,0);
  console.log("Window closed: host exited, no remaining instances");
} finally { ph("stop"); }
