import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseCommand } from "../src/run.mjs";

test("run 在动作前校验整组参数，每步单独处理开关", () => {
  const a = parseCommand(["--profile","lab","run","fill","@e1","42","--submit","::","click","@e3","::","wait","#done","--timeout","850","--compact"]);
  assert.deepEqual(a.flags, {profile:"lab", compact:true});
  assert.deepEqual(a.steps.map(s => s.args), [
    {target:"@e1",text:"42",submit:true},{target:"@e3"},{selector:"#done",timeout:850}
  ]);
  for (const bad of [["stop"],["click"],["fill","#a"],["run","tab"],[],["open","https://test.invalid","--profile","other"]]) {
    assert.throws(() => parseCommand(["run","tab","--profile","lab","::",...bad]));
  }
});

test("同一窗口的标签页、地址栏、页面弹窗与 AI 当前页同步", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ph-tabs-"));
  const env = {...process.env, PH_HOME:home};
  delete env.ELECTRON_RUN_AS_NODE;
  try {
    const result = spawnSync(createRequire(import.meta.url)("electron"), [
      fileURLToPath(new URL("shell-host.mjs",import.meta.url))
    ], { env, timeout:20000, windowsHide:true, encoding:"utf8" });
    assert.equal(result.status,0, result.stderr || String(result.error));
    assert.match(result.stdout,/shell passed/);
  } finally {
    if (path.dirname(home) === path.resolve(os.tmpdir()) && path.basename(home).startsWith("ph-tabs-")) {
      fs.rmSync(home,{recursive:true,force:true,maxRetries:8,retryDelay:150});
    }
  }
});
