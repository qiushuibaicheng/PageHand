import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {pathToFileURL} from "node:url";
import {demoCommand,exercises} from "../src/demo.mjs";
import {routeOf} from "../src/knowledge.mjs";
import {assetURL} from "../src/assets.mjs";
import {portableDemo} from "../src/activity.mjs";
import {validateSteps} from "../src/run.mjs";

test("离线练习仅可打开包内页面，各用独立身份",()=>{
  const profiles=new Set();
  for (const item of exercises) {
    const {flags,pos,steps}=demoCommand({pos:["demo",item.name],flags:{headless:true}});
    assert.ok(flags.headless);
    assert.equal(flags.engine,"electron");
    assert.equal(flags.profile,item.profile);
    assert.ok(!profiles.has(flags.profile));
    profiles.add(flags.profile);
    if (pos[0]==="verify") {
      const target = new URL(JSON.parse(fs.readFileSync(pos[1],"utf8")).url,pathToFileURL(pos[1]));
      assert.equal(routeOf(target.href),"sample:team");
    } else if (pos[0]==="run") {
      validateSteps(steps);
      assert.equal(steps.length,9);
      assert.equal(steps[0].args.url,assetURL("monitor.html").href);
    } else {
      assert.equal(pos[0],"open");
      const u=new URL(pos[1]);
      assert.equal(u.protocol,"file:");
      assert.ok(fs.existsSync(u));
      if(item.name!=="handoff")assert.match(routeOf(u.href),/^sample:/);
    }
  }
  assert.equal(profiles.size,6);
});
test("练习拒绝覆盖身份或附加自定义导航",()=>{
  for (const flags of [{profile:"default"},{attach:9222},{url:"https://example.org/"},{execute:true}])
    assert.throws(()=>demoCommand({pos:["demo","verify"],flags}));
  for(const pos of [["demo","../team"],["demo","verify","other.json"],["demo","constructor"]])
    assert.throws(()=>demoCommand({pos,flags:{}}));
});
test("仅迁移旧版与新版内置练习的受限示范",()=>{
  const current=assetURL("demo.html").href;
  const old="file:///X:/skill/pagehand/assets/demo.html";
  const input={start:old,steps:[{page:old,action:"fill",target:"#ticket"}]};
  assert.equal(portableDemo(input,current).start,current);
  assert.equal(portableDemo(input,old),input);
  assert.throws(()=>routeOf("file:///X:/other/assets/team.html"));
});
