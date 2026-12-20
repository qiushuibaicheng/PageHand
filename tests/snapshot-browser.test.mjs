/**
 * snapshot 的端到端行为测试：用真实 Electron 内核跑。
 *
 * 前提：scripts/ 目录已经 npm install 过（含 electron 与 playwright-core）。
 * 跑法：  node --test tests/snapshot-browser.test.mjs
 *
 * 覆盖两件事：
 *   1) Shadow DOM 里的控件能被 snap 看见，并且能被 click 命中；
 *   2) iframe 里的控件能被 snap 看见（带 f<N>: 前缀），并且能被 click 命中；
 *   3) 默认输出控制在 token 预算内，正文按需取。
 */
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron } from "playwright-core";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
const executablePath = createRequire(import.meta.url)("electron");

function page1() {
  return `<!doctype html><meta charset="utf-8">
<div id="host"></div>
<button id="outside">主文档按钮</button>
<script>
  var root = document.getElementById('host').attachShadow({ mode: 'open' });
  root.innerHTML = '<button id="inside">影子按钮</button><input id="shadow-input" placeholder="影子输入">';
</script>`;
}

function page2() {
  return `<!doctype html><meta charset="utf-8">
<button id="outer-btn">主文档按钮</button>
<iframe id="f1" srcdoc='<button id="inner-btn">iframe 里的按钮</button>'>
</iframe>`;
}

function page3() {
  return `<!doctype html><meta charset="utf-8">
<div id="list">${Array.from({ length: 60 }, (_, i) => `<a href="/item/${i}">商品 ${i}</a>`).join("")}</div>
<p>${"正文内容。".repeat(800)}</p>`;
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), "ph-compat-"));
let app;
test.before(async () => {
  const env = { ...process.env, PH_HOME:home };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({executablePath, env, timeout:30000,
    args: [fileURLToPath(new URL("snapshot-host.cjs",import.meta.url))]});
});
test.after(async () => {
  await app?.close();
  if (path.dirname(home) === path.resolve(os.tmpdir()) && path.basename(home).startsWith("ph-compat-")) {
    fs.rmSync(home, {recursive:true,force:true,maxRetries:8,retryDelay:120});
  }
});

async function withBrowser(fn) {
  const page = await app.firstWindow({timeout:10000});
  await page.goto("about:blank");
  await fn(page);
}

test("shadow DOM：snap 能看见开放影子树里的按钮", async () => {
  const { snapshot } = await import("../src/snapshot.mjs");
  await withBrowser(async (page) => {
    await page.setContent(page1());
    const snap = await snapshot(page, { limit: 120, textLimit: 0 });
    const names = (snap.elements || []).map((e) => e.name);
    assert.ok(names.includes("影子按钮"), "影子树里的按钮没出现：" + JSON.stringify(names));
    assert.ok(names.includes("主文档按钮"));
    assert.ok(snap.count >= 2);
  });
});

test("shadow DOM：影子树里的按钮能按 ref 点中", async () => {
  const { snapshot } = await import("../src/snapshot.mjs");
  await withBrowser(async (page) => {
    await page.setContent(page1());
    await page.evaluate(() => {
      window.__hit = false;
      document.getElementById("host").shadowRoot
        .getElementById("inside")
        .addEventListener("click", () => { window.__hit = true; });
    });
    const snap = await snapshot(page, { limit: 120, textLimit: 0 });
    const row = snap.elements.find((e) => e.name === "影子按钮");
    assert.ok(row, "没找到影子按钮");
    // 影子树里的元素不能用 document.querySelector 找，必须走注入的路径
    const ok = await page.evaluate((ref) => {
      const el = window.__phFind(ref);
      if (!el) return false;
      el.click();
      return true;
    }, row.ref);
    assert.equal(ok, true, "找不到影子树里的元素");
    assert.equal(await page.evaluate(() => window.__hit), true, "点击没落到影子树的按钮上");
  });
});

test("iframe：snap 能看见跨 frame 的控件并带上 f 前缀", async () => {
  const { snapshot } = await import("../src/snapshot.mjs");
  await withBrowser(async (page) => {
    await page.setContent(page2());
    await page.waitForTimeout(400);
    const snap = await snapshot(page, { limit: 120, textLimit: 0 });
    const names = (snap.elements || []).map((e) => e.name);
    assert.ok(names.includes("iframe 里的按钮"), "iframe 里的按钮没出现：" + JSON.stringify(names));
    const row = snap.elements.find((e) => e.name === "iframe 里的按钮");
    assert.match(row.ref, /^f\d+:/, "跨 frame 的 ref 应带 f<N>: 前缀，实际是 " + row.ref);
    assert.ok(snap.frames >= 1, "应报告探测到几个子 frame");
  });
});

test("token 预算：长列表被折叠，默认输出远小于全量", async () => {
  const { snapshot } = await import("../src/snapshot.mjs");
  await withBrowser(async (page) => {
    await page.setContent(page3());
    const snap = await snapshot(page, { limit: 150, textLimit: 1200 });
    const all = snap.elements || [];
    assert.ok(all.length > 0);
    const folded = all.filter((e) => e.folded);
    assert.ok(folded.length > 0, "60 个链接应该被折叠成一行，实际没折叠");
    assert.ok(snap.count <= 30, "折叠之后元素行数应明显变少，实际 " + snap.count);
    assert.ok(snap.tokens > 0 && snap.tokens < 1200, "token 估算偏高：" + snap.tokens);
  });
});

test("token 预算：--no-text 之后正文不出现", async () => {
  const { snapshot } = await import("../src/snapshot.mjs");
  await withBrowser(async (page) => {
    await page.setContent(page3());
    const snap = await snapshot(page, { limit: 150, textLimit: 0 });
    assert.equal(snap.text, "");
  });
});

test("动作层：@e7 在主文档、@f2:e7 落到子 frame 里", async () => {
  const { resolveTarget } = await import("../src/session.mjs");
  await withBrowser(async (page) => {
    await page.setContent(page2());
    await page.waitForTimeout(400);

    // 主文档目标：作用域就是主 frame
    const main = resolveTarget(page.mainFrame ? page.mainFrame() : page, "@e7");
    assert.equal(main.frame, "");
    assert.equal(main.sel, '[data-ph-ref="e7"]');
    assert.equal(main.page.url(), page.url());

    // 跨 frame 目标：作用域切到第 1 个子 frame（f1 是第一个，不是第二个）
    const sub = resolveTarget(page.mainFrame ? page.mainFrame() : page, "@f1:e7");
    assert.equal(sub.frame, "f1");
    assert.equal(sub.sel, '[data-ph-ref="e7"]');
    assert.notEqual(sub.page.url(), page.url(), "scoped 之后应落在子 frame 的 URL 上");
    assert.ok(String(sub.page.url()).includes("srcdoc"), "子 frame 的 URL 应是 srcdoc，实际 " + sub.page.url());
  });
});

test("动作层：frame 前缀越界时报 bad-frame，不静默点错地方", async () => {
  const { resolveTarget } = await import("../src/session.mjs");
  await withBrowser(async (page) => {
    await page.setContent(page2());
    await page.waitForTimeout(400);
    assert.throws(() => resolveTarget(page.mainFrame ? page.mainFrame() : page, "@f9:e7"), /frame/);
  });
});
