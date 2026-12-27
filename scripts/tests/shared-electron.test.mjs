import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { _electron } from "playwright-core";

const local = file => fileURLToPath(new URL(file, import.meta.url));
const search = `<title>查询工单</title>
  <input id="ticket" aria-label="工单号">
  <button id="lookup" onclick="document.querySelector('#count').textContent++">查询</button>
  <span id="count">0</span>`;
const details = `<title>派单详情</title>
  <label>负责人<select id="owner" aria-label="负责人" size="2">
    <option selected>虚构甲员</option><option>虚构乙员</option>
  </select></label>
  <label>优先级<select id="priority" aria-label="优先级" size="2">
    <option selected>低</option><option>高</option>
  </select></label>
  <p><input id="note" aria-label="备注"><input id="password" aria-label="密码" type="password"></p>
  <button id="save">保存</button><output id="feedback" role="status"></output>
  <script>
    window.saves = 0;
    document.querySelector('#save').onclick = () => {
      window.saves++;
      document.querySelector('#feedback').textContent = "保存成功 · PRIVATE-RECEIPT";
    };
  </script>`;
const privateValues = /虚构甲员|虚构乙员|PRIVATE-(?:NOTE|PASS|URL|TICKET|RECEIPT)/;

async function until(read, message) {
  const end = Date.now() + 6000;
  do {
    if (await read()) return;
    await wait(40);
  } while (Date.now() < end);
  assert.fail(message);
}

async function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ph-shared-"));
  const profile = "shared";
  const env = {...process.env, PH_HOME:home};
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  t.after(async () => {
    await app?.close();
    if (path.dirname(home) === path.resolve(os.tmpdir()) && path.basename(home).startsWith("ph-shared-")) {
      fs.rmSync(home,{recursive:true,force:true,maxRetries:12,retryDelay:120});
    }
  });
  function fixture(name, html) {
    const file = path.join(home, name + ".html");
    fs.writeFileSync(file, '<!doctype html><meta charset="utf-8">' + html);
    return pathToFileURL(file).href + "?token=PRIVATE-URL";
  }
  app = await _electron.launch({
    executablePath:createRequire(import.meta.url)("electron"), env,
    args:[local("../host/main.mjs"),"--profile",profile,"--headless"], timeout:15000
  });
  await until(() => fs.existsSync(path.join(home,"runtime",profile,"daemon.json")), "测试宿主未启动");

  async function call(code, ...args) {
    const result = await promisify(execFile)(process.execPath, [
      local("../bin/ph.mjs"),...args,"--profile",profile,"--headless","--compact"
    ],{env,cwd:home,windowsHide:true,timeout:15000}).catch(e => e);
    assert.equal(result.code || 0,code,args[0]+" "+result.stdout+" "+result.stderr);
    return JSON.parse(result.stdout);
  }
  const ph = (...args) => call(0,...args);
  const context = async (since,limit=100) => {
    const data = await ph("context","--since",String(since),"--limit",String(limit));
    assert.doesNotMatch(JSON.stringify(data),privateValues);
    return data;
  };
  // Only the fixture and the tab strip receive native input. No OS mouse, real
  // profile, live site or direct calls to PageHand's event journal are involved.
  const web = code => app.evaluate(({BrowserWindow},code) =>
    BrowserWindow.getAllWindows()[0].contentView.children.find(v => v.getVisible())
      .webContents.executeJavaScript(code),code);
  const click = (selector,toolbar=false) => app.evaluate(async ({BrowserWindow},{selector,toolbar}) => {
    const win = BrowserWindow.getAllWindows()[0];
    const wc = toolbar ? win.webContents : win.contentView.children.find(v => v.getVisible()).webContents;
    const point = await wc.executeJavaScript(`(() => {
      const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
      if (!r.width || !r.height) throw Error("目标不可见");
      return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};
    })()`);
    for (const type of ["mouseMove","mouseDown","mouseUp"]) {
      wc.sendInputEvent({...point,type,button:"left",clickCount:1});
    }
    await wc.executeJavaScript("void 0");
  },{selector,toolbar});
  const switchTab = async (id,title) => {
    await click(`.tab[data-id="${id}"]`,true);
    await until(async () => await web("document.title") === title,"未切换到"+title);
  };
  const type = async (selector,text) => {
    await click(selector);
    await app.evaluate(({BrowserWindow},text) =>
      BrowserWindow.getAllWindows()[0].contentView.children.find(v => v.getVisible()).webContents.insertText(text),text);
  };
  const input = events => app.evaluate(({BrowserWindow},events) => {
    const wc = BrowserWindow.getAllWindows()[0].contentView.children.find(v => v.getVisible()).webContents;
    for (const event of events) wc.sendInputEvent(event);
  },events);
  return {home,profile,fixture,ph,call,context,web,click,switchTab,type,input};
}

test("Electron 共享上下文：人到另一标签改派并保存，回到原页后新 CLI 仍可接续", {timeout:60000}, async t => {
  const {home,profile,fixture,ph,call,context,web,click,switchTab,type} = await setup(t);
  const a = (await ph("open",fixture("search",search))).pageId;
  const b = (await ph("open",fixture("details",details),"--new")).pageId;
  assert.notEqual(a,b);
  await ph("use",a);
  await ph("run","fill","#ticket","PRIVATE-TICKET","::","click","#lookup");
  assert.equal(await web("document.querySelector('#count').textContent"),"1");
  const before = await ph("events");
  assert.equal(before.paused,false);
  const baseline = await context(0);
  assert.equal(baseline.enabled,true);
  assert.ok(baseline.items.some(i => i.source === "agent" && i.action === "fill" && i.page === a));
  assert.ok(baseline.items.some(i => i.source === "agent" && i.action === "click" && i.page === a));
  assert.ok(!baseline.items.some(i => i.source === "human"),"Agent 自己的操作被误判为人工接管");

  // No CLI client, recording or polling between these two reads. The browser
  // outlives each CLI process, and the visible page ends exactly where it began.
  await switchTab(b,"派单详情");
  await click("#owner option:last-child");
  await click("#priority option:last-child");
  await type("#note","PRIVATE-NOTE");
  await type("#password","PRIVATE-PASS");
  await click("#save");
  await until(async () => await web("document.querySelector('#feedback').textContent") === "保存成功 · PRIVATE-RECEIPT","未保存");
  assert.deepEqual(await web("['owner','priority','note','password'].map(id => document.getElementById(id).value)"),
    ["虚构乙员","高","PRIVATE-NOTE","PRIVATE-PASS"]);
  await switchTab(a,"查询工单");
  const pages = await ph("pages");
  assert.equal(pages.active,a);
  assert.ok(pages.context.items.some(i => i.source === "human" && i.page === b),
    "即使不主动查询，下一条 CLI 回复也应提醒 Agent 另一个标签发生了变化");
  assert.doesNotMatch(JSON.stringify(pages.context),privateValues);

  const handover = await ph("context","--snap","--since",String(baseline.version));
  assert.equal(handover.handoff.state,"paused");
  assert.equal(handover.snapshot.pageId,a);
  assert.ok(handover.snapshot.elements.some(e => e.name==="查询" && e.ref));
  assert.deepEqual(handover.pages.map(p => p.id),[a,b]);
  assert.ok(handover.reviewPages.includes(b));
  assert.deepEqual(handover.handoff.resume,{since:handover.revision,ifVersion:handover.version});
  assert.doesNotMatch(JSON.stringify(handover),privateValues);

  const delta = await context(baseline.version);
  assert.equal(delta.active,a);
  assert.equal(delta.gap,false);
  assert.equal(delta.hasMore,false);
  assert.equal(delta.cursor,delta.version);
  let revision = baseline.version;
  for (const item of delta.items) {
    assert.ok(item.version > revision,"增量应按发生顺序返回，且不能重复起点");
    assert.ok(item.summary);
    revision = item.version;
  }
  assert.deepEqual(delta.items.filter(i => i.source === "human" && i.action === "tab-select").map(i => i.page),
    [b,a],"人工切换应记录目标页，不能只保留最后的活动页");
  const onB = delta.items.filter(i => i.page === b);
  const human = onB.filter(i => i.source === "human");
  assert.ok(human.some(i => i.action === "select" && i.summary.includes("负责人")),JSON.stringify(onB));
  const priority = human.find(i => i.action === "select" && i.summary.includes("优先级"));
  assert.ok(priority,JSON.stringify(onB));
  assert.match(priority.before || priority.summary,/低/);
  assert.match(priority.after || priority.summary,/高/);
  const save = human.find(i => i.action === "click" && i.summary.includes("保存"));
  assert.ok(save,JSON.stringify(onB));
  assert.ok(onB.some(i => i.source === "page" && i.action === "feedback" && i.version > save.version &&
    i.summary.includes("保存成功") && i.summary.includes("核对")),
    "保存后的页面反馈没有归入对应的标签页");
  const history = fs.readFileSync(path.join(home,"profiles",profile,"context","history.json"),"utf8");
  assert.match(history,/负责人/);
  assert.doesNotMatch(history,privateValues,"受保护的输入、网址或页面回执不应出现在持久化记录里");

  // A second reader can start at the same checkpoint. Pagination must not skip
  // the first changes when many events arrive before the agent reconnects.
  const first = await context(baseline.version,2);
  assert.equal(first.hasMore,true);
  assert.equal(first.cursor,first.items.at(-1).version);
  assert.deepEqual(first.items,delta.items.slice(0,2));
  const rest = await context(first.cursor);
  assert.deepEqual(rest.items.slice(0,delta.items.length-2),delta.items.slice(2));
  const preview=await ph("snap","--page",b);
  assert.equal(preview.active,a);
  assert.equal(preview.pageId,b);
  assert.equal(preview.title,"派单详情");
  assert.equal((await ph("text","#feedback","--page",b)).text,"保存成功 · PRIVATE-RECEIPT");
  assert.equal((await ph("attr","#owner","id","--page",b)).value,"owner");
  assert.equal((await ph("count","#owner","--page",b)).count,1);
  assert.ok((await ph("find","保存","--page",b)).total);
  assert.equal((await call(1,"snap","--page","p404")).error,"no-such-page");
  assert.equal((await call(5,"eval","document.title","--page",b)).error,"human-intervention");
  assert.equal((await ph("pages")).active,a);
  assert.equal((await context(delta.version)).items.length,0);
  const events = await ph("events");
  assert.doesNotMatch(JSON.stringify(events),privateValues);
  assert.equal(events.paused,true);
  assert.equal((await call(5,"click","#lookup")).error,"human-intervention");
  assert.equal(await web("document.querySelector('#count').textContent"),"1");
  assert.equal((await call(1,"resume","--since",String(before.revision))).error,"stale-state");
  assert.equal((await call(1,"resume","--since",String(events.revision),"--if-version",String(handover.version))).error,"stale-context");
  const refreshed = await ph("context","--snap","--since",String(handover.version));
  assert.ok(refreshed.reviewPages.includes(b),"拒绝过期的交还请求后，仍要核对先前处理过的标签");
  const {since,ifVersion} = refreshed.handoff.resume;
  await ph("resume","--since",String(since),"--if-version",String(ifVersion));
  assert.equal(await web("document.querySelector('#count').textContent"),"1","交还自动操作不能重放查询");
  assert.equal((await call(1,"click","#lookup","--if-version",String(baseline.version))).error,"stale-context");
  assert.equal(await web("document.querySelector('#count').textContent"),"1");
  await ph("click","#lookup");
  assert.equal(await web("document.querySelector('#count').textContent"),"2");
  const resumed = await context(rest.cursor);
  assert.ok(!resumed.items.some(i => i.source === "human"),"恢复后 CLI 点击被误判为人工操作");
  assert.ok(resumed.items.some(i => i.source === "agent" && i.action === "click" && i.page === a));
  assert.equal((await ph("events")).paused,false);
  await ph("use",b);
  assert.equal((await call(1,"eval","window.saves++","--page","p404")).error,"no-such-page");
  assert.equal((await call(1,"click","#save")).error,"repeat-review");
  assert.equal(await web("window.saves"),1,"切回详情后重复触发了人工刚做过的保存");
});

test("Electron 归因：Agent 触发表单默认行为不算人工，人工滚轮只记录，人工 Enter 可接管", {timeout:60000}, async t => {
  const {fixture,ph,context,web,input} = await setup(t);
  const page = (await ph("open",fixture("actions",`
    <title>派单筛选</title><style>body{min-height:3000px}</style>
    <form id="actions"><input id="term" aria-label="搜索">
      <button id="apply" type="submit"><span>筛选</span></button>
    </form>
    <button id="external" type="submit" form="actions"><span>外置筛选</span></button>
    <label><input type="checkbox" id="urgent">只看加急</label>
    <label>状态<select id="state"><option>未处理</option><option>已处理</option></select></label>
    <script>
      window.submits = 0;
      document.querySelector("form").onsubmit = e => { e.preventDefault(); window.submits++; };
      window.wheels = 0;
      addEventListener("wheel", () => window.wheels++, {passive:true});
    </script>`))).pageId;
  const start = await context(0);
  let cursor = start.version;
  async function agent(...args) {
    await ph(...args);
    const delta = await context(cursor);
    cursor = delta.cursor;
    const human = delta.items.filter(i => i.source === "human");
    assert.deepEqual(human,[],args.join(" ")+" 被错判为人工操作 "+JSON.stringify(human));
    assert.equal(delta.paused,false);
    assert.equal(delta.revision,start.revision);
    assert.equal(delta.items.filter(i => i.source === "agent" && i.action === args[0] && i.page === page).length,1);
  }
  await agent("fill","#term","待处理");
  await agent("press","Enter");
  assert.equal(await web("window.submits"),1,"输入框 Enter 未触发表单默认提交");
  await agent("click","#apply");
  assert.equal(await web("window.submits"),2,"点击提交按钮未触发表单");
  // Dialog footers often live outside the form. Chromium reports the nested
  // span as the click target, and the button as the form's submitter.
  await agent("click","#external");
  assert.equal(await web("window.submits"),3,"表单外的关联按钮未触发表单");
  await agent("check","#urgent");
  assert.equal(await web("document.querySelector('#urgent').checked"),true);
  await agent("press","Space");
  assert.equal(await web("document.querySelector('#urgent').checked"),false,"Space 未切换复选框");
  await agent("select","#state","已处理");
  assert.equal(await web("document.querySelector('#state').value"),"已处理");

  const baseline = await context(start.version);
  await input([{type:"mouseMove",x:100,y:180}]);
  assert.equal((await context(baseline.version)).items.length,0,"仅移动鼠标不应产生上下文");
  await input([{type:"mouseWheel",x:100,y:180,deltaX:0,deltaY:-100,canScroll:true}]);
  await until(() => web("window.wheels > 0 && scrollY > 0"),"人工滚轮未送达页面");
  const scroll = await context(baseline.version);
  assert.ok(scroll.items.some(i => i.source === "human" && i.page === page && i.action === "wheel"));
  assert.equal(scroll.paused,false);
  assert.equal(scroll.revision,start.revision);
  await ph("fill","#term","已处理");
  await input([{type:"keyDown",keyCode:"Return"},{type:"char",keyCode:"\r"},{type:"keyUp",keyCode:"Return"}]);
  await until(() => web("window.submits === 4"),"模拟人工 Enter 未送达表单");
  const manual = await context(scroll.version);
  assert.equal(manual.paused,true);
  assert.ok(manual.items.some(i => i.source === "human" && i.action === "submit" && i.page === page));
});
