import {assetURL} from "../src/assets.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { _electron } from "playwright-core";
import { createRequire } from "node:module";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const file=p=>fileURLToPath(new URL(p,import.meta.url));

test("Electron 时间线与 CLI 同步，支持按来源查看、暂停、取消及确认清空", {timeout:60000}, async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"ph-shared-ui-"));
  const profile="shared-ui",env={...process.env,PH_HOME:home};
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  t.after(async()=>{
    await app?.close().catch(()=>{});
    if(path.dirname(home)===path.resolve(os.tmpdir()) && path.basename(home).startsWith("ph-shared-ui-"))
      fs.rmSync(home,{recursive:true,force:true,maxRetries:12,retryDelay:120});
  });
  app=await _electron.launch({
    executablePath:createRequire(import.meta.url)("electron"),env,
    args:[file("../host/main.mjs"),"--profile",profile,"--headless"],timeout:15000
  });
  const ready=path.join(home,"runtime",profile,"daemon.json");
  for(let i=0;i<200 && !fs.existsSync(ready);i++)await wait(40);
  assert.ok(fs.existsSync(ready),"测试宿主未就绪");
  async function ph(...args){
    const result=await promisify(execFile)(process.execPath,[
      file("../bin/ph.mjs"),...args,"--profile",profile,"--headless","--compact"
    ],{env,cwd:home,windowsHide:true,timeout:15000});
    return JSON.parse(result.stdout);
  }
  const {pageId}=await ph("open",assetURL("demo.html").href);
  const ui=app.windows().find(w=>w.url().endsWith("/host/shell.html"));
  assert.ok(ui,"没有找到浏览器工作台");
  ui.setDefaultTimeout(8000);
  const errors=[];
  ui.on("pageerror",e=>errors.push(e.message));
  const click=id=>ui.click("#"+id);
  const textIs=(id,text)=>ui.waitForFunction(([id,text])=>document.getElementById(id)?.textContent===text,[id,text],{polling:50});
  const rows=ui.locator("#context-items .context-item");
  await textIs("context-status","开");
  await ph("fill","#ticket","PRIVATE-TICKET");

  // Native input reaches the offline tab only. The toolbar must pick up this
  // click without an active CLI process, recording session or journal injection.
  await app.evaluate(async({BrowserWindow})=>{
    const wc=BrowserWindow.getAllWindows()[0].contentView.children.find(v=>v.getVisible()).webContents;
    const point=await wc.executeJavaScript(`(()=>{
      const r=document.querySelector('#search').getBoundingClientRect();
      return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)};
    })()`);
    for(const type of ["mouseMove","mouseDown","mouseUp"])
      wc.sendInputEvent({...point,type,button:"left",clickCount:1});
    await wc.executeJavaScript("void 0");
  });
  await ui.waitForSelector("#resume");
  await click("more");
  await click("context-open");
  await rows.first().waitFor();
  const first=await ph("context");
  assert.ok(first.items.some(x=>x.source==="human" && x.action==="click" && x.page===pageId));
  assert.ok(first.items.some(x=>x.source==="agent" && x.action==="fill" && x.page===pageId));
  assert.equal(await rows.count(),first.items.length);
  assert.ok((await rows.first().textContent()).includes(first.items.at(-1).summary));
  assert.doesNotMatch(await ui.innerText("#context-items"),/PRIVATE-TICKET/);
  assert.ok((await ui.innerText("#context-items")).includes("标签 "+pageId));
  for(const source of ["human","agent","page"]){
    await click("context-"+source);
    const expected=first.items.filter(x=>x.source===source).reverse();
    assert.ok(expected.length>0,"没有记录 "+source);
    assert.deepEqual(await rows.locator("div:last-child").allTextContents(),expected.map(x=>x.summary));
  }
  await click("context-all");
  await click("context-toggle");
  await textIs("context-status","关");
  await textIs("context-toggle","开启记录");
  assert.equal((await ph("context")).enabled,false);
  await click("context-toggle");
  await textIs("context-status","开");
  await textIs("context-toggle","暂停记录");
  assert.equal((await ph("context")).enabled,true);

  await ph("context","off");
  await textIs("context-status","关");
  await textIs("context-refresh","有变化，刷新");
  await click("context-refresh");
  await textIs("context-refresh","刷新");
  await click("context-system");
  const beforeClear=await ph("context");
  assert.equal(await rows.count(),beforeClear.items.filter(x=>x.source==="system").length);
  await click("context-clear");
  await click("context-cancel");
  assert.deepEqual((await ph("context")).items,beforeClear.items);
  await click("context-clear");
  await click("context-confirm");
  await textIs("kb-flash","已清空时间线。");
  const cleared=await ph("context");
  assert.deepEqual(cleared.items,[]);
  assert.equal(cleared.enabled,false);
  assert.equal(cleared.paused,true,"清空历史不应解除人工接管");

  await click("kb-close");
  await click("more");
  await click("knowledge");
  await click("kb-context");
  await textIs("context-toggle","开启记录");
  assert.equal(await rows.count(),0);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(520,640));
  await ui.waitForFunction(()=>innerWidth<=520);
  const fits=ids=>ui.evaluate(ids=>ids.every(id=>{
    const r=document.getElementById(id).getBoundingClientRect();
    return r.width>0 && r.left>=0 && r.right<=innerWidth;
  }),ids);
  assert.ok(await fits(["more","record","kb-close","context-toggle"]),"窄窗口不能遮挡工具栏和时间线开关");
  await click("kb-close");
  await click("more");
  await ui.waitForSelector("#options");
  assert.ok(await fits(["library","context-open","knowledge","dismiss"]),"窄窗口不能遮挡更多菜单中的入口");
  assert.deepEqual(errors,[]);
});
