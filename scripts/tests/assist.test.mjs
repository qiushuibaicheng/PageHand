import {assetURL} from "../src/assets.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { _electron } from "playwright-core";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const content = '<!doctype html><meta charset=utf-8><title>内网查询</title>' +
  '<input id="kw" aria-label="工单"><button id="find" onclick="out.textContent=kw.value">查询</button>' +
  '<button id="extra" onclick="out.textContent=\'错误执行\'">无关按钮</button><output id="out"></output>' +
  '<p><input id="secret" type="password"><button id="del">删除全部</button></p>' +
  '<input id="pick" type="file" multiple hidden onchange="out.textContent=Array.from(this.files,f=>f.name).join(\',\')">' +
  '<button id="choose" onclick="pick.click()">选择附件</button><input id="one" type="file" hidden>' +
  '<a id="save" download href="/report">导出报表</a><button id="nothing">无操作</button>';
const file = p => fileURLToPath(new URL(p,import.meta.url));
const pause = t => new Promise(resolve=>setTimeout(resolve,t));
async function waitFor(fn) {
  const end = Date.now()+6000;
  do { if (await fn()) return; await pause(30); } while (Date.now() < end);
  throw Error("等待状态变化超时");
}

test("新版 CLI 和浏览器协作", {timeout:60000}, async t=>{
  const home = fs.mkdtempSync(path.join(os.tmpdir(),"ph-assist-"));
  const server = http.createServer((req,res)=>{
    res.setHeader("Connection","close");
    if (req.url==="/report") {
      res.writeHead(200,{"Content-Disposition":'attachment; filename="report.csv"',"Content-Type":"application/octet-stream"});
      res.end("id,total\n17,38\n");
    } else {
      res.setHeader("Content-Type","text/html; charset=utf-8");
      res.end(content);
    }
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  const url = "http://127.0.0.1:"+server.address().port+"/search";
  const env = {...process.env, PH_HOME:home};
  delete env.ELECTRON_RUN_AS_NODE;
  let app;
  t.after(async()=>{
    await app?.close().catch(()=>{});
    server.close();
    if (path.dirname(home)===path.resolve(os.tmpdir()) && path.basename(home).startsWith("ph-assist-")) {
      fs.rmSync(home,{recursive:true,force:true,maxRetries:12,retryDelay:120});
    }
  });
  app = await _electron.launch({executablePath:createRequire(import.meta.url)("electron"),env,
    args:[file("../host/main.mjs"),"--profile","assist","--headless"],timeout:12000});
  await waitFor(()=>fs.existsSync(path.join(home,"runtime","assist","daemon.json")));
  async function call(expected,...args) {
    const result = await promisify(execFile)(process.execPath,[file("../bin/ph.mjs"),...args,"--profile","assist","--headless","--compact"],
      {env,windowsHide:true,timeout:15000,cwd:home}).catch(e=>e);
    assert.equal(result.code || 0,expected, args[0]+" "+result.stdout+" "+result.stderr);
    return JSON.parse(result.stdout);
  }
  const ph = (...args) => call(0,...args);
  const human = sel=>app.evaluate(async ({BrowserWindow},sel)=>{
    const w=BrowserWindow.getAllWindows()[0];
    const wc=w.contentView.children.find(v=>v.getVisible()).webContents;
    const point=await wc.executeJavaScript("(()=>{ const r=document.querySelector("+JSON.stringify(sel)+").getBoundingClientRect(); return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}; })()");
    for(const type of ["mouseMove","mouseDown","mouseUp"]) wc.sendInputEvent({...point,type,button:"left",clickCount:1});
    await wc.executeJavaScript("void 0");
  },sel);
  const type = text=>app.evaluate(async ({BrowserWindow},text)=>{
    const wc=BrowserWindow.getAllWindows()[0].contentView.children.find(v=>v.getVisible()).webContents;
    await wc.insertText(text);
  },text);
  await ph("open",url+"?private=never-save-this");

  await t.test("自动化事件不触发人工暂停，人点击会打断正在等待的 run",async()=>{
    await ph("run","fill","#kw","old","::","click","#find","::","press","Tab");
    assert.equal((await ph("events")).paused,false);
    const pending=call(5,"run","fill","#kw","ready","::","wait","--text","never-found","--timeout","5500","::","click","#extra");
    await waitFor(()=>app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.executeJavaScript("document.querySelector('#kw').value==='ready'")));
    await human("#find");
    const result=await pending;
    assert.equal(result.failedStep,2);
    assert.equal(result.error,"human-intervention");
    assert.equal(result.results.length,1);
    assert.equal((await ph("text","#out")).text,"ready");
    const events=await ph("events");
    assert.equal(events.lastHuman.action,"click");
    assert.equal(events.events.filter(e=>e.source==="human").length,1);
    await call(5,"click","#extra");
    await call(1,"resume","--since","0");
    await ph("resume","--since",String(events.revision));
  });

  const params=path.join(home,"参数.json");
  fs.writeFileSync(params,JSON.stringify({value1:"T-245"}));
  await t.test("录制人工输入和点击，换参数回放，录制文件没有实际输入和网址参数",async()=>{
    await ph("record","start","工单查询");
    await human("#kw");
    await type("SECRET-DEMO");
    await human("#find");
    await waitFor(async()=> (await ph("record","status")).steps>=2);
    const saved=await ph("record","stop");
    const raw=fs.readFileSync(saved.file,"utf8");
    assert.doesNotMatch(raw,/SECRET-DEMO|never-save-this/);
    const preview=await ph("replay","工单查询");
    assert.deepEqual(preview.steps.map(e=>e.action),["fill","click"]);
    assert.deepEqual(preview.params,["value1"]);
    assert.equal(preview.preview,true);
    await call(5,"replay","工单查询","--params",params,"--execute");
    await ph("resume");
    await call(1,"replay","工单查询","--execute");
    const replay=await ph("replay","工单查询","--params",params,"--execute");
    assert.equal(replay.completed,2);
    assert.equal((await ph("text","#out")).text,"T-245");
    await ph("open",url+"/wrong");
    assert.equal((await call(1,"replay","工单查询","--params",params,"--execute")).error,"wrong-page");
    await ph("open",url);
    await ph("eval","document.querySelector('#find').textContent='删除'; return 1");
    assert.equal((await call(1,"replay","工单查询","--params",params,"--execute")).error,"review-required");
    await ph("open",url);
  });

  await t.test("回放中网页新增的确认框和文件选择均停止并释放拦截",async()=>{
    await ph("open",url);
    await ph("eval","document.querySelector('#find').onclick=()=>{ if(confirm('unexpected')) out.textContent='confirmed' }; return 1");
    const confirm = await call(1,"replay","工单查询","--params",params,"--execute");
    assert.equal(confirm.error,"review-required");
    assert.equal(confirm.failedStep,2);
    assert.notEqual((await ph("text","#out")).text,"confirmed");
    await ph("eval","document.querySelector('#find').onclick=()=>pick.click(); return 1");
    const picker=await call(1,"replay","工单查询","--params",params,"--execute");
    assert.equal(picker.error,"review-required");
    await ph("open",url);
  });

  await t.test("密码和危险动作只保留人工步骤，禁止回放",async()=>{
    await ph("record","start","敏感");
    await human("#secret");
    await type("pass-sensitive");
    await human("#del");
    const saved=await ph("record","stop");
    const raw=fs.readFileSync(saved.file,"utf8");
    assert.doesNotMatch(raw,/pass-sensitive|#secret/);
    assert.ok(JSON.parse(raw).steps.every(e=>e.action==="manual"));
    await ph("resume");
    assert.equal((await call(1,"replay","敏感","--execute")).error,"review-required");
    await call(1,"record","start","敏感");
    await call(1,"record","start","../outside");
  });

  await t.test("隐藏文件框、多选和点击触发的文件选择器",async()=>{
    for(const name of ["工单 甲.txt","B.csv"]) fs.writeFileSync(path.join(home,name),"offline-test");
    assert.equal((await call(1,"upload","#pick","missing.txt")).error,"missing-file");
    assert.equal((await call(1,"upload","#one","B.csv","工单 甲.txt")).error,"single-file");
    const selected=await ph("upload","#pick","工单 甲.txt","B.csv");
    assert.equal(selected.selected,2);
    assert.equal((await ph("text","#out")).text,"工单 甲.txt,B.csv");
    await ph("upload","#choose","B.csv","--timeout","3000");
    assert.equal((await ph("text","#out")).text,"B.csv");
    await call(3,"upload","#del","B.csv");
    await call(1,"upload","#nothing","B.csv","--timeout","250");
    await ph("upload","#choose","工单 甲.txt","--timeout","3000");
    assert.equal((await ph("text","#out")).text,"工单 甲.txt");
  });

  await t.test("直接保存下载文件，验证字节、重复文件和超时后的清理",async()=>{
    const dest=path.join(home,"表格","导出 01.csv");
    let saved=await ph("download","#save","--out",dest,"--timeout","5000");
    assert.equal(saved.path,dest);
    assert.equal(fs.readFileSync(dest,"utf8"),"id,total\n17,38\n");
    fs.writeFileSync(dest,"preserve");
    await call(1,"download","#save","--out",dest);
    assert.equal(fs.readFileSync(dest,"utf8"),"preserve");
    await call(1,"download","#nothing","--dir","表格","--timeout","200");
    const run=await ph("run","download","#save","--dir","表格","--timeout","5000","::","text","#save");
    assert.equal(run.results[0].path,path.join(home,"表格","report.csv"));
    assert.equal(run.results[0].state,"completed");
    assert.equal(run.results[1].text,"导出报表");
    assert.equal(fs.readdirSync(path.dirname(dest)).length,2);
  });

  await t.test("使用工具栏完成演示页录制，直接按最新示范查询另一张工单",async()=>{
    const toolbar = id => app.evaluate(({BrowserWindow},id) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript("document.getElementById("+JSON.stringify(id)+").click()"),id);
    await ph("open",assetURL("demo.html").href);
    await toolbar("record");
    await waitFor(async()=>!!(await ph("record","status")).recording);
    await human("#ticket");
    await type("1001");
    await human("#search");
    await waitFor(async()=> (await ph("record","status")).steps===2);
    assert.match((await ph("text","#result")).text,/显示器更换/);
    await toolbar("record");
    await waitFor(async()=> !(await ph("record","status")).recording);
    await toolbar("resume");
    assert.deepEqual((await ph("replay")).params,["value1"]);
    fs.writeFileSync(params,JSON.stringify({value1:"1002"}));
    const completed = await ph("replay","--params",params,"--execute");
    assert.equal(completed.completed,2);
    assert.match((await ph("text","#result")).text,/1002.*打印机安装.*已完成/);
  });
});
