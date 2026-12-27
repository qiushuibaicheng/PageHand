import {assetURL} from "../src/assets.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import { _electron } from "playwright-core";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {makeRows} from "../src/jobs.mjs";
import {normalize,routeOf} from "../src/knowledge.mjs";
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const local=f=>fileURLToPath(new URL(f,import.meta.url));
const url=assetURL("team.html").href;
const sheet=fileURLToPath(assetURL("team-list.csv"));
async function sandbox(t,start=url){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"ph-teams-"));
  const env={...process.env,PH_HOME:home};delete env.ELECTRON_RUN_AS_NODE;
  const apps=new Set();
  t.after(async()=>{
    for(const app of apps)await app.close().catch(()=>{});
    if(path.dirname(home)===path.resolve(os.tmpdir()) && path.basename(home).startsWith("ph-teams-"))
      fs.rmSync(home,{recursive:true,force:true,maxRetries:12,retryDelay:120});
  });
  return async profile=>{
    const app=await _electron.launch({executablePath:createRequire(import.meta.url)("electron"),env,
      args:[local("../host/main.mjs"),"--profile",profile,"--headless"],timeout:15000});
    apps.add(app);
    const wait=async fn=>{
      for(let i=0;i<160;i++){if(await fn())return;await sleep(50);}
      throw Error("未等到状态变化");
    };
    const pid=path.join(home,"runtime",profile,"daemon.json");
    await wait(()=>fs.existsSync(pid));
    const call=async(expected,...args)=>{
      const r=await promisify(execFile)(process.execPath,[local("../bin/ph.mjs"),...args,"--profile",profile,"--compact"],
        {env,windowsHide:true,cwd:home,timeout:45000,maxBuffer:1024*1024*4}).catch(e=>e);
      assert.equal(r.code||0,expected,args.join(" ")+" "+r.stdout+" "+r.stderr);
      return JSON.parse(r.stdout);
    };
    const ph=(...args)=>call(0,...args);
    await ph("open",start);
    const toolbar=()=>app.windows().find(w=>w.url().endsWith("/host/shell.html"));
    await wait(toolbar);
    const ui=toolbar();ui.setDefaultTimeout(8000);
    const human=sel=>app.evaluate(async({BrowserWindow},sel)=>{
      const wc=BrowserWindow.getAllWindows()[0].contentView.children.find(v=>v.getVisible()).webContents;
      const pt=await wc.executeJavaScript("(()=>{const el=document.querySelector("+JSON.stringify(sel)+");el.scrollIntoView({block:'nearest'});const r=el.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()");
      for(const type of ["mouseMove","mouseDown","mouseUp"])wc.sendInputEvent({...pt,type,button:"left",clickCount:1});
      await wc.executeJavaScript("void 0");
    },sel);
    const record=async()=>{
      await ph("record","start","我的示范");
      await human("#ticket");
      await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children.find(v=>v.getVisible()).webContents.insertText("1001"));
      await human("#search");
      await wait(async()=> (await ph("record","status")).steps===2);
      await ph("record","stop");await ph("resume");
    };
    const close=async()=>{await ph("stop");await wait(()=>!fs.existsSync(pid));await sleep(500);apps.delete(app);};
    return {ph,call,ui,app,record,human,close,home,wait};
  };
}

test("从实际录制到两人交接、站点核对、20 项批量与重启续跑",{timeout:120000},async t=>{
  const launch=await sandbox(t);
  const coach=await launch("teacher"),a=coach.ph;
  await coach.record();
  const author=await a("task","teach","东区进度","--from","我的示范","--tags","查工单,派单进度","--execute");
  assert.equal(author.allowed,false);
  assert.equal(author.data.rules.equals,"东区");
  const capture=await a("kb","capture","服务台","--tags","查单","--execute");
  assert.equal(capture.data.controls.length,3);
  assert.equal((await a("kb","search","帮忙查一下派单进度")).items[0].name,"东区进度");
  assert.equal((await a("kb","search","切换区域")).items[0].name,"服务台");
  await a("task","allow","东区进度","--execute");
  const file=(await a("kb","export","东区进度","--out","分享.json")).path;
  const raw=fs.readFileSync(file,"utf8");
  assert.doesNotMatch(raw,/1001|teacher|我的示范|cookie|password|allowed|profiles|file:|更换显示器/i);
  const template=JSON.parse(raw);
  assert.throws(()=>normalize({...template,script:"unsafe"}));
  const bad=structuredClone(template);bad.controls[1].label="确认提交";
  assert.throws(()=>normalize(bad));
  const member=await launch("colleague"),b=member.ph;
  assert.equal((await b("kb","list")).total,0);
  assert.equal((await b("kb","import",file)).preview,true);
  assert.equal((await b("kb","list")).total,0);
  assert.equal((await b("kb","import",file,"--execute")).allowed,false);
  assert.equal((await member.call(1,"task","run","东区进度","--value","1002","--execute")).error,"not-allowed");
  await b("task","allow","东区进度","--execute");
  const preview=await b("task","run","东区进度","--input",sheet);
  assert.equal(preview.planned,19);
  assert.equal(preview.duplicates,1);
  assert.equal((await b("task","jobs")).items.length,0);
  const pilot=await b("task","run","东区进度","--input",sheet,"--limit","1","--execute");
  assert.equal(pilot.verified,1,JSON.stringify(pilot.rows[0]));
  assert.equal(pilot.remaining,18);
  await member.close();
  const again=await launch("colleague"),ph=again.ph;
  const result=await ph("task","resume",pilot.id,"--execute");
  assert.deepEqual(result.counts,{verified:16,duplicate:1,empty:1,ambiguous:1,mismatch:1},JSON.stringify(result.rows.slice(0,3)));
  assert.equal(result.attempted,18);
  assert.equal(result.rows[1].values.状态,"待处理");
  assert.equal(result.rows[15].values.工单号,"0017");
  assert.equal(result.rows[16].sameAs,2);
  assert.equal((await ph("task","resume",pilot.id,"--execute")).skipped,true);
  assert.equal((await a("task","jobs")).items.length,0);
  const csv=(await ph("task","results",pilot.id,"--out","报表.csv")).path;
  assert.equal(fs.readFileSync(csv,"utf8").trim().split("\r\n").length,21);
  assert.equal((await again.call(1,"task","results",pilot.id,"--out",csv)).error,"bad-args");
  const run=(value,...args)=>ph("task","run","东区进度","--value",value,"--execute",...args);
  const mismatch=await run("1002","--field","状态","--expect","已完成");
  assert.equal(mismatch.rows[0].state,"mismatch");
  assert.equal(mismatch.rows[0].values.状态,"待处理");
  await ph("click","#switch");
  assert.equal((await again.call(1,"task","run","东区进度","--value","1002","--execute")).error,"scope");
  await ph("click","#switch");
  await ph("eval","document.querySelector('#search').id='lookup'");
  const repaired=await run("1001");
  assert.equal(repaired.rows[0].repairs[0].to,"#lookup");
  assert.equal(repaired.verified,1);
  await ph("eval","document.querySelector('#lookup').insertAdjacentHTML('afterend','<button type=button id=other>查询</button>')");
  assert.equal((await again.call(1,"task","run","东区进度","--value","1002","--execute")).error,"changed");
  await ph("task","revoke","东区进度","--execute");
  assert.equal((await ph("kb","show","东区进度")).allowed,false);
  assert.equal((await a("kb","show","东区进度")).allowed,true);
});

test("随包交接样例不含个人数据且可核对清单",()=>{
  const source=fs.readFileSync(path.join(path.dirname(sheet),"team-sample.json"),"utf8");
  assert.doesNotMatch(source,/1001|private|cookie|file:|password|profiles|allowed/i);
  const card=normalize(JSON.parse(source));
  assert.equal(card.route,"sample:team");
  assert.equal(makeRows(card,{source:fs.readFileSync(sheet,"utf8")}).length,20);
});
test("字段、CSV 引号与地址边界",()=>{
  const d={inputs:[{field:"编号",index:0},{field:"区域",index:1}],controls:[{},{}],rules:{constraints:{编号:{type:"digits",min:3,max:5},区域:{options:["A,B"]}}}};
  const rows=makeRows(d,{source:'\uFEFF区域,编号\r\n"A,B",0017\r\n"A,B",0017\r\n'});
  assert.equal(rows[0].input.编号,"0017");
  assert.equal(rows[1].sameAs,1);
  for(const source of ['编号,区域\nA,"A,B"','编号,区域\n001,','编号,区域\n001,C','编号,区域\n001,"A,B','[]','[{"编号":17,"区域":"A,B"}]'])
    assert.throws(()=>makeRows(d,{source}));
  assert.equal(routeOf("https://oa.test/orders?x=99#/list?name=admin"),"https://oa.test/orders#/list");
  assert.throws(()=>routeOf("file:///C:/anything.html"));
});

test("知识库界面完成教学、分享、启用、单项试跑和异常筛选",{timeout:65000},async t=>{
  const launch=await sandbox(t),teacher=await launch("sender"),ui=teacher.ui;
  const errors=[];
  ui.on("pageerror",e=>errors.push(e.message));
  await teacher.record();
  await ui.click("#more");
  await ui.click("#knowledge");await ui.click("#kb-teach");
  await ui.fill("#kb-name","工单核查");await ui.fill("#kb-tags","查进度");
  await ui.click("#kb-view details summary");await ui.selectOption("#kb-type","digits");await ui.fill("#kb-size","4");
  await ui.click("#kb-preview");
  await ui.click("#kb-save");
  await ui.click("#kb-export");
  await teacher.wait(()=>fs.existsSync(path.join(teacher.home,"shares")));
  const share=path.join(teacher.home,"shares",fs.readdirSync(path.join(teacher.home,"shares"))[0]);
  const member=await launch("receiver"),m=member.ui;
  m.on("pageerror",e=>errors.push(e.message));
  await m.click("#more");
  await m.click("#knowledge");
  await m.setInputFiles("#kb-file",share);
  await m.click("#kb-save");await m.click("#kb-grant");
  await m.fill("#kb-entries","123");
  await m.click("#kb-run-preview");
  await m.waitForFunction(()=>document.querySelector("#kb-flash").innerText.includes("参数规则"));
  await m.setInputFiles("#kb-sheet",sheet);
  await m.waitForFunction(()=>document.querySelector("#kb-entries").value.includes("0017"));
  const shot=async name=>{
    if(!process.env.PH_UX_SHOTS)return;
    await sleep(130);
    const bytes=await member.app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    if(bytes)fs.writeFileSync(path.join(process.env.PH_UX_SHOTS,name+".png"),Buffer.from(bytes,"base64"));
  };
  await shot("knowledge");
  await m.click("#kb-run-preview");
  await m.click("#kb-pilot");
  await m.waitForSelector("#kb-continue");
  await m.click("#kb-continue");await m.click("#kb-execute");
  await m.waitForSelector("#kb-filter",{timeout:18000});
  await m.click("#kb-filter");await shot("exceptions");
  assert.equal(await m.locator("#kb-results tr:visible").count(),4);
  await m.click("#kb-report");
  await m.waitForFunction(()=>document.querySelector("#kb-flash").innerText.includes(".csv"));
  for(const width of [520,760,1200]){
    await member.app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,710),width);
    await sleep(120);
    assert.ok(await m.evaluate(()=>["kb-close","more","record"].every(id=>{
      const r=document.getElementById(id).getBoundingClientRect();
      return r.width>0 && r.left>=0 && r.right<=innerWidth;
    })));
  }
  await m.click("#kb-close");await m.waitForSelector("#desk",{state:"hidden"});
  assert.deepEqual(errors,[]);
});

test("另一套仓储网页 · 字段映射、路由、重排、旧结果、无权、断网、暂停与恢复",{timeout:90000},async t=>{
  let mode="ok",calls=0;
  const fixture='<!doctype html><meta charset=utf-8><title>仓储</title><main><strong id="warehouse">南仓</strong>'+
    '<label>出库单号<input id="ticket"></label><button id="search" type=button>查询</button>'+
    '<input type=password aria-label=密码 value=dummy-password><input type=hidden value=hidden-secret>'+
    '<table id="dispatch"><thead><tr><th>状态</th><th>运单</th><th>收件人</th></tr></thead><tbody><tr><td colspan=3>请查询</td></tr></tbody></table></main>'+
    '<script>document.getElementById("search").onclick=async()=>{const text=await(await fetch("/search?"+document.getElementById("ticket").value)).text();'+
    'const body=document.querySelector("tbody");if(text==="stale"){body.rows[1].cells[0].textContent="已签收";return;}'+
    'if(text==="switch"){document.getElementById("warehouse").textContent="北仓";}'+
    'body.innerHTML="<tr><td>已发货</td><td>"+document.getElementById("ticket").value+"</td><td>私人数据</td></tr><tr><td>在途</td><td>OTHER</td><td>乙</td></tr>";};</script>';
  const server=http.createServer((req,res)=>{
    res.setHeader("Connection","close");
    if(!req.url.startsWith("/search?"))return res.setHeader("Content-Type","text/html; charset=utf-8").end(fixture);
    calls++;
    if(mode==="offline")return req.socket.destroy();
    if(mode==="denied")return res.writeHead(403).end("denied");
    if(mode==="slow")return setTimeout(()=>res.end("ok"),1600);
    return res.end(mode);
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));t.after(()=>server.close());
  const start="http://127.0.0.1:"+server.address().port+"/wms?secret=private-query#/orders?private-filter";
  const launch=await sandbox(t,start);
  const {ph,home,call,record,human,wait}=await launch("warehouse");
  await record();
  const preview=await ph("replay","我的示范");
  assert.equal(preview.onStartPage,true);
  assert.equal(preview.route,"#/orders");
  assert.doesNotMatch(JSON.stringify(preview),/private-query|private-filter/);
  const rules={scope:"#warehouse",equals:"南仓",root:"#dispatch",format:"table",key:"出库单号",id:"运单",columns:["运单","状态"],
    constraints:{"出库单号":{type:"code",min:3,max:12}}};
  fs.writeFileSync(path.join(home,"rule.json"),JSON.stringify(rules));
  await ph("eval","document.querySelector('tbody td').insertAdjacentHTML('beforeend','<button id=private-user>办理</button><button>办理</button><a href=#>私人数据</a>')");
  const pageCard=await ph("kb","capture","出入库","--execute");
  assert.doesNotMatch(JSON.stringify(pageCard),/private-user|私人数据|private-query|dummy-password|hidden-secret/);
  const hits=await ph("kb","search","办理");
  assert.equal(hits.items[0].matchedControls.length,1);
  assert.equal(hits.items[0].matchedControls[0].blocked,true);
  assert.equal(hits.items[0].matchedControls[0].target,"");
  const card=await ph("task","teach","查物流","--from","我的示范","--tags","发货,快递,签收进度","--rules","rule.json","--execute");
  assert.doesNotMatch(JSON.stringify(card),/private-query|private-filter|密码|私人数据|收件人|dummy-password|hidden-secret/);
  assert.match(card.data.route,/\/wms#\/orders$/);
  await ph("task","allow","查物流","--execute");
  assert.equal((await ph("kb","search","帮我看看这个快递到哪了")).items[0].name,"查物流");
  const run=(v,...args)=>ph("task","run","查物流","--value",v,"--execute",...args);
  const normal=await run("X01");
  assert.equal(normal.verified,1,JSON.stringify(normal));
  assert.deepEqual(normal.rows[0].values,{"运单":"X01","状态":"已发货"});
  mode="stale";
  const stale=await run("X01","--timeout","400");
  assert.equal(stale.stop,"timeout");
  mode="denied";
  const denied=await run("X02");
  assert.equal(denied.stop,"denied");
  mode="offline";
  const offline=await run("X03");
  assert.equal(offline.stop,"offline");
  mode="ok";
  assert.equal((await ph("task","resume",offline.id,"--execute")).skipped,true);
  const recovered=await ph("task","resume",offline.id,"--retry","--execute");
  assert.equal(recovered.verified,1);
  assert.equal(recovered.rows[0].history[0].state,"offline");
  mode="switch";
  assert.equal((await run("X04")).stop,"scope");
  await ph("open",start+"#/page2");
  await ph("eval","location.hash='/other'");
  assert.equal((await ph("replay","我的示范")).onStartPage,false);
  assert.equal((await call(1,"task","run","查物流","--value","X05","--execute")).error,"wrong-page");
  await ph("open",start);await ph("reload");
  fs.writeFileSync(path.join(home,"two.csv"),"出库单号\nX05\nX06\n");
  mode="slow";
  const first=calls;
  const job=ph("task","run","查物流","--input","two.csv","--execute");
  await wait(()=>calls>first);await human("#ticket");
  const x=await job;
  assert.equal(x.stop,"interrupted",JSON.stringify(x));
  assert.equal(x.remaining,2);
  assert.equal(calls,first+1);
  await ph("resume");await ph("reload");
  mode="ok";
  const finish=await ph("task","resume",x.id,"--execute");
  assert.equal(finish.verified,2);
  assert.equal(finish.rows[0].history[0].state,"interrupted");
  assert.doesNotMatch(JSON.stringify(finish),/私人数据|private-query|private-filter/);
});

test("批次进行中暂停 · 已发出的查询先核验，继续不重查，停止后从原批次恢复",{timeout:65000},async t=>{
  const launch=await sandbox(t);
  const user=await launch("observer");
  const {app,ui,home,ph,wait}=user;
  const web=src=>app.evaluate(({BrowserWindow},code)=>BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.executeJavaScript(code),src);
  await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setContentSize(1280,860));
  const example=path.join(path.dirname(sheet),"team-sample.json");
  await ph("kb","import",example,"--execute");
  await ph("task","allow","东区进度示例","--execute");
  await web('window.sent=[];window.siteQuery=document.querySelector("#search").onclick;document.querySelector("#search").onclick=()=>{const v=document.querySelector("#ticket").value;window.sent.push(v);setTimeout(window.siteQuery,v==="1001"?1800:60)};void 0');
  fs.writeFileSync(path.join(home,"three.csv"),"工单号\n1001\n1001\n8888\n1002\n");
  const run=()=>ph("task","run","东区进度示例","--input","three.csv","--execute","--goal","核对东区工单");
  // 隐藏窗口两帧的间隔可能长于首项的模拟应答。先检查按钮，再直接发送鼠标点击。
  const clickPending=async selector=>{
    const control=ui.locator(selector);
    await control.waitFor({state:"visible"});
    assert.ok(await control.isEnabled(),selector);
    await control.click({force:true});
  };
  const width=await web("innerWidth");
  const job=run();job.catch(()=>{});
  await wait(async()=>await web("window.sent.length===1"));
  const first=(await ph("events")).progress;
  assert.equal(first.index,1);
  assert.equal(first.duplicates,1);
  assert.equal(first.phase,"等待新结果并核对同一行");
  assert.equal(first.goal,"核对东区工单");
  assert.equal(await ui.isVisible("#panel"),false);
  assert.equal(await web("innerWidth"),width);
  await clickPending("#progress");
  await clickPending("#task-hold");
  await ui.waitForFunction(()=>document.querySelector("#live-state").textContent==="已暂停");
  assert.deepEqual(await web("window.sent"),["1001"]);
  const stopped=(await ph("events")).progress;
  assert.equal(stopped.held,true);
  assert.equal(stopped.verified,1);
  assert.equal(stopped.done,1);
  assert.equal(stopped.remaining,2);
  assert.equal(stopped.total,4);
  assert.equal(stopped.nextIndex,3);
  assert.match(await ui.innerText("#live-steps"),/第 3 \/ 4 项/);
  assert.equal(await ui.innerText("#live-pct"),"33%");
  if(process.env.PH_UX_SHOTS){
    await sleep(1100);
    const data=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    if(data)fs.writeFileSync(path.join(process.env.PH_UX_SHOTS,"live-batch.png"),Buffer.from(data,"base64"));
  }
  await ui.click("#task-hold");
  const result=await job;
  assert.deepEqual(await web("window.sent"),["1001","8888","1002"]);
  assert.equal(result.verified,2);assert.deepEqual(result.exceptions,[3]);
  const after=(await ph("events")).progress;
  assert.equal(after.exceptions,1);assert.equal(after.duplicates,1);
  assert.equal(after.done,3);
  assert.equal(after.finished,true);
  await ui.waitForSelector("#task-report");
  await ui.click("#dismiss");
  await ui.waitForSelector("#panel",{state:"hidden"});
  await web("window.sent=[];void 0");
  const next=run();next.catch(()=>{});
  await wait(async()=>await web("window.sent.length===1"));
  await clickPending("#quick-hold");
  assert.equal(await ui.isVisible("#panel"),false);
  await ui.click("#progress");
  await ui.waitForFunction(()=>document.querySelector("#live-state").textContent==="已暂停");
  await ui.click("#task-stop");
  const cancelled=await next;
  assert.equal(cancelled.stop,"interrupted");
  assert.equal(cancelled.remaining,2);
  assert.equal((await ph("events")).progress.halt,"stop");
  assert.equal((await ph("events")).paused,true);
  await ph("resume");
  const resumed=await ph("task","resume",cancelled.id,"--execute");
  assert.equal(resumed.attempted,2);
  assert.deepEqual(await web("window.sent"),["1001","8888","1002"]);
});
