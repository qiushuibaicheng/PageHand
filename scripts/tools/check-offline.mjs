// Developer smoke test. Use an extracted copy away from development node_modules.
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {checkSkill,source} from "./build-skill.mjs";
import {VERSION} from "../src/util.mjs";
const skill=path.resolve(process.argv[2] || path.join(source,"dist","pagehand"));
checkSkill(skill);
const node=path.join(skill,"scripts/runtime/node.exe"), cli=path.join(skill,"scripts/bin/ph.mjs");
const home=fs.mkdtempSync(path.join(os.tmpdir(),"pagehand-release-"));
const env={...process.env,PH_HOME:home,PATH:process.env.SystemRoot+"\\System32"};
delete env.PAGEHAND_FULL_TRUST;
const expectedTrust=JSON.parse(fs.readFileSync(path.join(skill,"scripts/network.json"),"utf8")).fullTrust;
for(const key of ["NODE_PATH","NODE_OPTIONS","ELECTRON_RUN_AS_NODE","ELECTRON_OVERRIDE_DIST_PATH"]) delete env[key];
function ph(...args) {
  const output=execFileSync(node,[cli,...args,"--compact"],{cwd:home,windowsHide:true,timeout:45000,env,encoding:"utf8"});
  return JSON.parse(output);
}
const {exercises}=ph("demo");
assert.equal(exercises.length,6);
assert.ok(!fs.existsSync(path.join(home,"runtime")));
for (const {name,profile} of exercises) {
  const call=(...args)=>ph(...args,"--profile",profile,"--headless");
  try {
    const r=ph("demo",name,"--headless");
    const status=call("doctor");
    assert.equal(status.version,VERSION);
    assert.equal(status.engine,"electron");
    assert.equal(status.fullTrust,expectedTrust);
    assert.equal(path.resolve(status.engineInfo.kernel),path.join(skill,"scripts/node_modules/electron/dist/electron.exe"));
    assert.equal(status.home,home);
    if(name==="verify") {
      assert.equal(r.passed,true);
      assert.equal(r.results.length,5);
      assert.equal(r.learned.reusable,true);
    } else if (name==="monitor") {
      assert.equal(r.results.length,9);
      assert.ok(r.results.at(-1).text.length);
    } else {
      const page={record:"demo",team:"team",member:"team",handoff:"handoff"}[name];
      assert.ok(r.url.endsWith("/assets/"+page+".html"),JSON.stringify(r));
      const snap=call("snap","--limit","15");
      assert.match(JSON.stringify(snap),/工单/);
      if (name==="member") call("kb","import",path.join(skill,"assets/team-sample.json"));
      if (name==="handoff") call("context");
    }
    console.log(name,profile,"ok");
  } finally {
    call("stop");
  }
}
console.log("PASS",VERSION,skill);
