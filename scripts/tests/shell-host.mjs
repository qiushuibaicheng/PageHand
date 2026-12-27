import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import electron from "electron/main";
import { newSession, ensurePage, doOpen, doClick, doFill, getPage, pageList } from "../src/browser.mjs";
import { snapshot } from "../src/snapshot.mjs";

const { app, BrowserWindow } = electron;
app.setPath("userData", process.env.PH_HOME);
app.disableHardwareAcceleration();
app.on("window-all-closed", () => {});
async function until(fn, message) {
  const end = Date.now() + 4000;
  do {
    if (await fn()) return;
    await new Promise(r => setTimeout(r, 20));
  } while (Date.now() < end);
  throw new Error(message);
}

async function run() {
  const server = http.createServer((req,res) => {
    res.setHeader("content-type","text/html; charset=utf-8");
    res.end('<title>设备台账</title><button id="go" onclick="window.open(\'/popup\')">查看详情</button><span id="host"></span>' +
      '<iframe srcdoc="<button onclick=&quot;this.textContent=123&quot;>子页按钮</button>"></iframe>' +
      '<script>document.querySelector("#host").attachShadow({mode:"open"}).innerHTML=\'<input aria-label="影子输入"><button onclick="this.textContent=456">影子按钮</button>\'</script>');
  });
  await new Promise(r => server.listen(0,"127.0.0.1",r));
  const origin = "127.0.0.1:" + server.address().port;
  const s = newSession({profile:"lab", headless:true});
  const fixture = new URL("fixture.html",import.meta.url).href;
  const first = await doOpen(s,fixture);
  const win = s.win;
  const ui = code => win.webContents.executeJavaScript(code);
  const state = () => ui("[document.querySelector('.tab[aria-selected=true]')?.dataset.id,document.querySelector('#url').value,document.querySelectorAll('.tab').length]");
  await until(async () => (await state())[1] === fixture, "首个地址未同步");
  await ui("document.querySelector('#new').click()");
  await until(async () => (await state())[2] === 2, "新建标签页失败");
  const second = s.active;
  assert.notEqual(first.pageId, second);
  await ui("document.querySelector('#url').value='" + origin + "/records'; document.querySelector('form').requestSubmit()");
  const page = (await ensurePage(s)).page;
  await until(async () => (await state())[1] === "http://" + origin + "/records" && !page.wc.isLoading(), "无协议的地址未能打开");
  assert.equal(await page.evaluate(() => typeof window.pagehand),"undefined");
  await page.evaluate(() => {history.pushState({}, "", "#filter");});
  await until(async () => (await state())[1].endsWith("#filter"),"页面内部路由没有更新地址栏");
  await ui("document.querySelector('#back').click()");
  await until(async () => (await state())[1].endsWith("/records"),"后退失败");
  await ui("document.querySelector('#forward').click()");
  await until(async () => (await state())[1].endsWith("#filter"),"前进失败");
  assert.equal(s.activity.paused,true);
  await ui("document.querySelector('#resume').click()");
  await until(()=>!s.activity.paused,"恢复自动化失败");
  const snap = await snapshot(page,{limit:20});
  const ref = name => "@" + snap.elements.find(t => t.name === name).ref;
  assert.match(ref("子页按钮"),/^@f1:e/);
  await doClick(s,ref("子页按钮"),{});
  assert.equal(await page.evaluate(() => document.querySelector("iframe").contentDocument.body.innerText),"123");
  await doFill(s, ref("影子输入"), "AB-74", {});
  await doClick(s,ref("影子按钮"),{});
  assert.deepEqual(await page.evaluate(() => {
    const root=document.getElementById("host").shadowRoot;
    return [root.querySelector("input").value,root.querySelector("button").textContent];
  }), ["AB-74","456"]);
  await doClick(s,"#go",{});
  await until(async () => (await state())[2] === 3 && (await state())[1].endsWith("/popup"),"弹窗没有进入新标签");
  assert.equal(BrowserWindow.getAllWindows().length,1);
  assert.equal((await pageList(s)).length,3);
  const popup = (await ensurePage(s)).page;
  assert.equal(await popup.evaluate(() => !!window.opener),true);
  await popup.evaluate(() => { setTimeout(() => window.close(),0); });
  await until(async () => (await state())[2] === 2 && s.active === second, "弹窗关闭后活动页未恢复");
  await ui("document.querySelector('.tab').click()");
  await until(() => s.active === first.pageId,"点击标签后 AI 页面未切换");
  await getPage(s,second);
  await until(async () => (await state())[0] === second,"AI 切页后标签未切换");
  assert.equal(win.contentView.children.filter(v=>v.getVisible()).length,1);
  if (process.env.PH_TEST_PREVIEW) {
    const img = await win.webContents.capturePage({ x:0, y:0, width:win.getContentSize()[0], height:86 });
    fs.writeFileSync(process.env.PH_TEST_PREVIEW,img.toPNG());
  }
  await ui("document.querySelector('.tab button').click()");
  await until(async () => (await state())[2] === 1,"关闭后台页失败");
  assert.equal(s.active,second);
  assert.equal(BrowserWindow.getAllWindows().length,1);
  server.close();
  win.destroy();
}
app.whenReady().then(run).then(() => {
  console.log("shell passed");
  app.exit(0);
}).catch(e => { console.error(e.stack); app.exit(1); });
