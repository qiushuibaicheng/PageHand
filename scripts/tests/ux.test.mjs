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
const fixture=`<!doctype html><meta charset="utf-8"><title>工单服务台</title>
<style>body{font:16px sans-serif;padding:15px}input,button{padding:8px} output{display:block;padding:10px}</style>
<h1>每日工单</h1>
<label>工单号<input id="ticket"></label><label>区域<input id="zone" aria-label="服务区域"></label>
<button id="search" onclick="query()">查询</button><output id="result">尚未查询</output>
<button id="act" onclick="if (confirm('是否确认办理本次工单？')){count++;result.textContent='已办理 '+count}else result.textContent='已取消'">办理</button>
<input type="file" id="pick" onchange="receive()"><output id="file"></output>
<button id="export" onclick="location.href='/report'">导出</button>
<script>
let count=0;
async function query(){
 const id=ticket.value;
 if(id==='noop')return;
 result.textContent="正在查询";
 try{result.textContent=await (await fetch("/query?"+id)).text()}catch{result.textContent="网络中断"}
}
async function receive(){
 file.textContent="正在上传";
 try{file.textContent=await(await fetch('/receive',{method:'POST',body:pick.files[0]})).text()}catch{file.textContent="连接已断开"}
}
</script>`;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const local=f=>fileURLToPath(new URL(f,import.meta.url));
async function until(fn,label="等待状态变化",timeout=6000) {
  const start=Date.now();
  do{if(await fn())return; await sleep(40);}while(Date.now()-start<timeout);
  throw Error(label);
}

async function setup(t,visible=false,welcome=false){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"ph-ux-"));
  const env={...process.env,PH_HOME:home};delete env.ELECTRON_RUN_AS_NODE;
  const state={mode:"normal",reports:0,sends:0,queries:0};
  const server=http.createServer((req,res)=>{
    res.setHeader("Connection","close");
    res.setHeader("Content-Type","text/html; charset=utf-8");
    const id=req.url.split("?")[1],mode=state.mode;
    if(req.url==="/deny")return res.writeHead(403).end("本页无权限");
    if(req.url==="/disconnect")return req.socket.destroy();
    if(req.url==="/loading")return res.end("<h1>正在加载</h1>");
    if(!/^\/(query|report|receive)/.test(req.url))return res.end(fixture);
    req.resume();
    if(req.url==="/receive")state.sends++;else if(req.url==="/report")state.reports++;else state.queries++;
    if(mode==="offline")return req.socket.destroy();
    const finish=()=>{
      if(mode==="denied")return res.writeHead(403).end("403");
      if(req.url==="/report")return res.writeHead(200,{"Content-Disposition":'attachment; filename="rows.csv"',"Content-Type":"application/octet-stream"}).end("id,count\r\n17,38\r\n");
      if(req.url==="/receive")return res.end("服务器已收到文件");
      res.end(id==="9999"?"未找到该工单":"查询完成 · "+id);
    };
    // Drain all request bytes before sending either success or denial. On Windows
    // closing a response while uploads are still arriving can reset the connection.
    const respond=()=>mode==="slow"?setTimeout(finish,2800):finish();
    if(req.readableEnded)respond();else req.once("end",respond);
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  const url="http://127.0.0.1:"+server.address().port;
  const profile="ux";
  let app;
  async function launch(){
    app=await _electron.launch({executablePath:createRequire(import.meta.url)("electron"),env,
      args:[local("../host/main.mjs"),"--profile",profile,...visible?[]:["--headless"]],timeout:15000});
    await until(()=>fs.existsSync(path.join(home,"runtime",profile,"daemon.json")));
  }
  t.after(async()=>{
    await app?.close().catch(()=>{});
    server.close();
    if(path.dirname(home)===path.resolve(os.tmpdir()) && path.basename(home).startsWith("ph-ux-")){
      fs.rmSync(home,{recursive:true,force:true,maxRetries:12,retryDelay:120});
    }
  });
  const call=async(expected,...args)=>{
    const r=await promisify(execFile)(process.execPath,[local("../bin/ph.mjs"),...args,"--profile",profile,"--compact"],
      {env,windowsHide:true,cwd:home,timeout:visible?56000:16000}).catch(e=>e);
    assert.equal(r.code||0,expected,args[0]+" "+r.stdout+" "+r.stderr);
    return JSON.parse(r.stdout);
  };
  const ph=(...args)=>call(0,...args);
  const human=sel=>app.evaluate(async({BrowserWindow},sel)=>{
    const wc=BrowserWindow.getAllWindows()[0].contentView.children.find(v=>v.getVisible()).webContents;
    const pt=await wc.executeJavaScript("(()=>{const el=document.querySelector("+JSON.stringify(sel)+");el.scrollIntoView({block:'nearest'});const r=el.getBoundingClientRect();return {x:Math.round(r.left+r.width/2),y:Math.round(r.top+r.height/2)}})()");
    for(const type of ["mouseMove","mouseDown","mouseUp"])wc.sendInputEvent({...pt,type,button:"left",clickCount:1});
    await wc.executeJavaScript("void 0");
  },sel);
  const type=text=>app.evaluate(({BrowserWindow},text)=>BrowserWindow.getAllWindows()[0].contentView.children.find(v=>v.getVisible()).webContents.insertText(text),text);
  const size=async width=>{
    await app.evaluate(({BrowserWindow},w)=>BrowserWindow.getAllWindows()[0].setContentSize(w,710),width);
    await sleep(180);
  };
  const shot=async name=>{
    if(!process.env.PH_UX_SHOTS)return;
    await sleep(170);
    const data=await app.evaluate(async({BrowserWindow})=>(await BrowserWindow.getAllWindows()[0].webContents.capturePage()).toPNG().toString("base64"));
    fs.writeFileSync(path.join(process.env.PH_UX_SHOTS,name+".png"),Buffer.from(data,"base64"));
  };
  await launch();
  if(welcome)await ph("show");else await ph("open",url);
  const toolbar=()=>app.windows().find(w=>w.url().endsWith("/host/shell.html"));
  await until(toolbar,"找不到 PageHand 工具栏窗口");
  const ui=toolbar();
  ui.setDefaultTimeout(4500);
  const restart=async()=>{
    await ph("stop");await until(()=>!fs.existsSync(path.join(home,"runtime",profile,"daemon.json")));
    await sleep(400);await launch();await ph("open",url);
  };
  const shield=()=>app.evaluate(({BrowserWindow})=>{
    const w=BrowserWindow.getAllWindows()[0];w.setIgnoreMouseEvents(true);w.setOpacity(0);w.blur();
  });
  const web=js=>app.evaluate(({BrowserWindow},src)=>BrowserWindow.getAllWindows()[0].contentView.children[0].webContents.executeJavaScript(src),js);
  return {home,state,url,ph,call,human,type,ui,size,shot,restart,shield,web};
}

test("可见窗口本人的最终选择",{timeout:60000},async t=>{
  const {ui,ph,call,shot,size,human,shield}=await setup(t,true);
  await size(782);
  const cancelled=call(1,"click","#act");
  await ui.waitForSelector("#consent[open]");
  await shot("consent");
  assert.match(await ui.innerText("#context"),/办理/);
  await ui.click("#no");
  assert.equal((await cancelled).error,"confirmation-declined");
  assert.equal((await ph("text","#result")).text,"已取消");
  const approve=ph("click","#act");
  await ui.click("#yes");
  await approve;
  assert.equal((await ph("text","#result")).text,"已办理 1");
  assert.equal((await call(1,"click","#act")).error,"repeat-review");
  await ph("record","start","本人确认");
  const action=human("#act");
  await ui.click("#no");await action;
  await ph("record","stop");await ph("resume");
  assert.equal((await call(1,"replay","本人确认","--execute")).error,"review-required");
  await ph("record","start","新增确认"); await human("#search"); await ph("record","stop"); await ph("resume");
  await ph("eval","document.querySelector('#search').onclick=()=>{result.textContent=confirm('操作确认')?'准许':'拒绝'};return true");
  const live=ph("replay","新增确认","--execute");
  await ui.click("#yes");
  assert.equal((await live).completed,1);
  assert.equal((await ph("text","#result")).text,"准许");
  if(process.env.PH_UX_TIMEOUT==="1"){
    await shield();
    const time=Date.now();
    const noAnswer=call(1,"click","#search");
    await ui.waitForSelector("#consent[open]");
    const denied=await noAnswer.catch(async error=>{console.log((await ph("events")).events.slice(-4),Date.now()-time);throw error});
    assert.equal(denied.error,"confirmation-declined");
    assert.ok(Date.now()-time>=44000);
    assert.equal((await ph("text","#result")).text,"拒绝");
  }
});

test("A/B 录制、找回与业务结果",{timeout:90000},async t=>{
  const {ui,ph,call,human,type,home,url,state,restart,size,shot}=await setup(t);
  const btn=id=>ui.click("#"+id);
  const text=async()=> (await ph("text","#result")).text;
  const replay=(id,expected=0,...extra)=>{
    fs.writeFileSync(path.join(home,"q.json"),JSON.stringify({"工单号":id,"服务区域":"北区"}));
    return call(expected,"replay","--execute","--params","q.json",...extra);
  };
  await t.test("空、权限、断网和未就绪页",async()=>{
    assert.equal((await call(1,"replay")).error,"no-recording");
    await ph("open",url+"/deny");
    assert.equal((await call(1,"record","start")).error,"denied");
    await ph("open",url+"/loading");
    assert.equal((await call(1,"record","start")).error,"not-ready");
    assert.equal((await call(1,"open",url+"/disconnect")).error,"offline");
    assert.equal((await call(1,"record","start")).error,"offline");
    await ph("open",url);
    assert.equal((await call(1,"click","#act")).error,"confirmation-declined");
    assert.equal(await text(),"已取消");
  });
  await t.test("窄窗、撤销误点、选择结果区域、命名、双字段回放",async()=>{
    await size(782);await btn("record");
    await ui.waitForSelector("#record[aria-pressed=true]");
    await human("#ticket");await type("1001");await human("#zone");await type("原测试区域");await human("#search");
    await until(async()=> (await text()).includes("1001"));
    await human("h1");
    await until(async()=> (await ph("record","status")).manualAt===4);
    await btn("undo");
    await until(async()=> (await ph("record","status")).steps===3);
    await btn("review");await btn("pick");
    await ui.waitForSelector("#panel[hidden]",{state:"attached"});
    await human("#result");
    await until(async()=> (await ph("record","status")).verify==="#result");
    await btn("review");
    await ui.fill("#recordName","工单速查");await btn("saveAs");
    await until(async()=> (await ui.innerText("#notice")).includes("已保存 3 步"));
    for(const width of [760,782,1240,520]){
      await size(width);
      const dims=await ui.evaluate(()=>["notice","more","record","resume"].map(id=>{
        const el=document.getElementById(id),r=el.getBoundingClientRect();
        return [r.width>0 && r.right<=innerWidth && r.left>=0,el.innerText];
      }));
      assert.ok(dims.every(r=>r[0]),JSON.stringify(dims));
      if(width===782 || width===520)await shot("saved"+width);
    }
    await size(782);await btn("notice");
    await ui.waitForSelector("#execute");await shot("library");
    assert.match(await ui.innerText("#body"),/工单号/);
    assert.equal((await ph("replay")).verify,"#result");
    await ui.fill("#param-value1","1002");await ui.fill("#param-value2","西区");
    await btn("execute");
    await until(async()=> (await text()).includes("1002"),"没有回放 1002");
    assert.equal((await ph("events")).progress.receipt.state,"verified");
    await btn("more");await btn("last-task");await ui.waitForSelector("#live-goal");
    await shot("progress");await btn("dismiss");
    const saved=fs.readFileSync(path.join(home,"profiles","ux","workflows","工单速查.json"),"utf8");
    assert.doesNotMatch(saved,/原测试区域|1001|1002/);
  });
  await t.test("空录不占位、取消与旧版 0 步、缺参和手动步骤修复",async()=>{
    for(let i=0;i<2;i++){
      await ph("record","start");
      const empty=await ph("record","stop");assert.equal(empty.stored,false);assert.equal(empty.saved,"工单速查");
    }
    await ph("record","start","取消测试");await human("#search");await ph("record","cancel");
    const list=await ph("record","list");
    assert.deepEqual(list.names,["工单速查"]);
    fs.writeFileSync(path.join(list.folder,"旧空录.json"),JSON.stringify({name:"旧空录",version:1,start:url+"/",steps:[]}));
    assert.equal((await call(1,"replay","旧空录","--execute")).error,"empty-recording");
    await ph("resume");
    assert.match((await call(1,"replay","--execute")).message,/工单号/);
    await ph("record","start","误点");await human("#search");await human("h1");await ph("record","stop");
    assert.equal((await ph("replay")).name,"工单速查");
    await ph("resume");assert.equal((await call(1,"replay","误点","--execute")).error,"review-required");
    await btn("more");await btn("library");await btn("trim");await ui.waitForSelector("#execute");
    assert.equal((await ph("replay")).count,1);
    assert.equal((await ph("record","show","误点")).steps.length,2);
    await btn("dismiss");
    await ph("record","start","最新查询");await human("#ticket");await type("A");await human("#zone");await type("B");await human("#search");
    await ph("record","stop");await ph("resume");
  });
  await t.test("重启、慢响应、空结果、旧结果、拒绝、断网、重复查询",async()=>{
    await restart();
    assert.equal((await ph("replay")).name,"最新查询");
    state.mode="slow";
    const slow=await replay("1002");
    assert.equal(slow.receipt.state,"verified");
    assert.match(slow.receipt.text,/1002/);
    state.mode="normal";
    assert.equal((await replay("9999")).receipt.state,"empty");
    assert.equal((await replay("noop",1,"--verify","#result","--timeout","280")).receipt.state,"unknown");
    assert.equal((await replay("104",1,"--expect","109","--timeout","300")).receipt.state,"mismatch");
    state.mode="denied";assert.equal((await replay("105",1)).receipt.state,"denied");
    state.mode="offline";assert.equal((await replay("106",1)).receipt.state,"offline");
    state.mode="normal";const before=state.queries;
    assert.equal((await replay("101")).receipt.state,"verified");assert.equal((await replay("101")).receipt.state,"verified");
    assert.equal(state.queries-before,2);
    const job=call(5,"run","fill","#ticket","接管测试","::","wait","--text","永远等不到","::","click","#search");
    await sleep(400);await human("#zone");const interrupted=await job;
    assert.deepEqual(interrupted.progress.rows.map(r=>r.state),["已执行","中断，需核对","未执行"]);
    await ph("resume");assert.equal(state.queries-before,2);
  });
});

test("C 传输回执、重试和中断",{timeout:50000},async t=>{
  const {ph,call,home,state,url,human}=await setup(t);
  for(const file of ["A","B","C","D","empty"])fs.writeFileSync(path.join(home,file+".csv"),file==="empty"?"":"id\n"+file);
  await t.test("空文件、单选、重选、主动重试和接收状态",async()=>{
    assert.equal((await call(1,"upload","#pick","empty.csv")).error,"empty-file");
    assert.equal((await call(1,"upload","#pick","A.csv","B.csv")).error,"single-file");
    assert.equal(state.sends,0);
    const sent=await ph("upload","#pick","A.csv");
    assert.equal(sent.receipt.state,"received");
    const twice=await call(1,"upload","#pick","A.csv");
    assert.equal(twice.error,"already-selected");assert.equal(twice.requests,0);assert.equal(state.sends,1);
    assert.equal((await ph("upload","#pick","A.csv","--retry")).receipt.state,"received");
    assert.equal(state.sends,2);
    state.mode="slow";
    const slow=await ph("upload","#pick","B.csv","--verify","#file");
    assert.equal(slow.receipt.state,"received");
    state.mode="denied";assert.equal((await call(1,"upload","#pick","C.csv")).receipt.state,"denied");
    state.mode="offline";assert.equal((await call(1,"upload","#pick","D.csv")).receipt.state,"offline");
    state.mode="normal";
  });
  await t.test("错目录、同名保护、无权和断网",async()=>{
    const download=(...extra)=>call(1,"download","#export",...extra,"--timeout","1250");
    assert.equal((await download("--dir","A.csv")).error,"not-folder");
    const first=await ph("download","#export","--dir","out");
    assert.equal(fs.readFileSync(first.path,"utf8"),"id,count\r\n17,38\r\n");
    for(const item of [await download("--dir","out"),await download("--out",first.path)]){
      assert.equal(item.error,"exists");assert.equal(item.requests,0);assert.equal(item.progress.remote,undefined);
    }
    assert.equal(state.reports,1);
    state.mode="denied";
    const denied=await download("--out","not.csv");
    assert.equal(denied.error,"download-denied");assert.equal(denied.requested,true);
    await ph("open",url);state.mode="offline";
    const offline=await download("--dir","offline");
    assert.equal(offline.error,"download-offline");
    state.mode="normal";await ph("open",url);
  });
  await t.test("慢导出超时与人工打断，不落盘不自动重试",async()=>{
    state.mode="slow";
    const count=state.reports;
    const timeout=await call(1,"download","#export","--dir","timeout","--timeout","350");
    assert.equal(timeout.error,"file-timeout");assert.equal(timeout.requested,true);
    await ph("open",url);
    const job=call(5,"download","#export","--dir","stop","--timeout","6000");
    await until(()=>state.reports>=count+2);
    await human("#ticket");const interrupted=await job;
    assert.equal(interrupted.error,"human-intervention");assert.equal(interrupted.requested,true);
    assert.ok(interrupted.progress.remote);
    await sleep(2900);
    for(const folder of ["timeout","stop"])assert.deepEqual(fs.readdirSync(path.join(home,folder)),[]);
    assert.equal(state.reports,count+2);
    await ph("resume");
  });
});

test("旧版随包示范换目录后受限复用，空记录保留在原地",async t=>{
  const {ph,call,home}=await setup(t);
  const {folder}=await ph("record","list");
  fs.mkdirSync(folder,{recursive:true});
  const start="file:///D:/Old/PageHand-v0.4.0-Windows-x64/pagehand/scripts/tests/demo.html";
  const old={name:"demo-01",version:1,start,steps:[
    {page:start,action:"fill",tag:"input",target:"#ticket",type:"text",param:"value1"},
    {page:start,action:"click",tag:"button",target:"#search",type:"submit",label:"查询"}]};
  const file=path.join(folder,"demo-01.json");
  fs.writeFileSync(file,JSON.stringify(old));
  for(const name of ["demo-02","demo-03"])fs.writeFileSync(path.join(folder,name+".json"),JSON.stringify({...old,name,steps:[]}));
  fs.writeFileSync(path.join(home,"params.json"),JSON.stringify({value1:"1002"}));
  assert.equal((await call(1,"replay","--params","params.json","--execute")).error,"wrong-page");
  await ph("open",assetURL("demo.html").href);
  const preview=await ph("replay");
  assert.equal(preview.originalStart,start);
  assert.equal(preview.name,old.name);
  assert.equal(preview.fields[0].label,"工单号");
  const result=await ph("replay","--params","params.json","--execute");
  assert.equal(result.receipt.state,"verified");assert.match(result.receipt.text,/1002.*打印机安装.*已完成/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file,"utf8")),old);
  assert.equal((await ph("record","list")).items.length,3);
  const csv=await ph("download","#export","--dir","csv");
  await ph("wait","--text","1002 · 打印机安装 · 已完成","--timeout","1200");
  const selected=await call(1,"upload","#choose","params.json","--expect","params.json","--timeout","300");
  assert.equal(selected.receipt.state,"selected");
  assert.equal(selected.receipt.verified,false);
  assert.equal(csv.bytes,119);
  assert.equal(fs.readFileSync(csv.path,"utf8").split(/\r?\n/).length,4);
});

test("实时任务面板 · 进度旁路、暂停继续、接管停止与不定长探索",{timeout:85000},async t=>{
  const {ui,ph,call,web,size,shot,state}=await setup(t);
  const errors=[];
  ui.on("pageerror",e=>errors.push(e.message));
  const waitLive=()=>ui.waitForFunction(()=>document.querySelector("#live-focus")?.textContent.includes("等待测试信号"),{},{timeout:8000});
  const run=(expected=0)=>call(expected,"run","--goal","查询服务台进度","fill","#ticket","private-001","--step","填写工单号",
    "::","wait","#ready","--timeout","14000","--step","等待测试信号","::","click","#search","--step","查询状态");
  await size(1260);
  await web('window.fillCount=0;document.querySelector("#ticket").addEventListener("input",()=>window.fillCount++);void 0');
  const width=await web("innerWidth");
  const work=run();
  work.catch(()=>{});
  await ui.waitForSelector("#quick-hold");
  assert.equal(await ui.isVisible("#panel"),false);
  assert.equal(await web("innerWidth"),width);
  await ui.click("#progress");
  await waitLive();
  const p=(await ph("events")).progress;
  assert.equal(p.goal,"查询服务台进度");
  assert.equal(p.done,1);assert.equal(p.active,1);assert.equal(p.finished,false);
  assert.doesNotMatch(JSON.stringify(p),/private-001/);
  assert.match(await ui.innerText("#live-steps"),/查询状态/);
  assert.equal(await ui.innerText("#live-pct"),"33%");
  await ui.click("#task-hold");
  await ui.waitForFunction(()=>document.querySelector("#live-state").textContent==="已暂停");
  await web('const signal=document.createElement("span");signal.id="ready";signal.innerText="就绪";document.body.append(signal);void 0');
  await shot("live-held");
  assert.equal((await ph("events")).progress.held,true);
  assert.equal(state.queries,0);
  await ui.click("#task-hold");
  assert.equal((await work).results.length,3);
  await until(()=>state.queries===1,"没有发起查询");
  assert.equal(await web("window.fillCount"),1);
  assert.equal((await ph("events")).progress.done,3);
  await ui.click("#dismiss");
  await ui.waitForSelector("#panel",{state:"hidden"});
  await web("document.querySelector('#ready').remove()");
  const stopped=run(5);stopped.catch(()=>{});
  await ui.waitForFunction(()=>document.querySelector("#progress").textContent.includes("等待测试信号"));
  await ui.click("#quick-hold");
  assert.equal(await ui.isVisible("#panel"),false);
  assert.equal(await web("innerWidth"),width);
  await ui.click("#progress");await waitLive();
  await ui.waitForFunction(()=>document.querySelector("#live-state").textContent==="已暂停");
  await ui.click("#task-stop");
  const stop=await stopped;
  assert.equal(stop.progress.halt,"stop");
  assert.equal(stop.progress.rows[2].state,"未执行");
  assert.equal(state.queries,1);
  await ph("resume");await ui.click("#dismiss");
  await size(520);
  const interrupted=run(5);interrupted.catch(()=>{});
  await ui.waitForSelector("#quick-hold");
  assert.equal(await ui.isVisible("#panel"),false);
  await ui.click("#progress");await waitLive();
  assert.ok(await ui.evaluate(()=>["progress","quick-hold","quick-takeover","more","task-hold","task-takeover","task-stop"].every(id=>{
    const r=document.getElementById(id).getBoundingClientRect();return r.width>0 && r.left>=0 && r.right<=innerWidth;
  })));
  await shot("live-narrow");
  await ui.click("#task-takeover");
  assert.equal((await interrupted).progress.halt,"takeover");
  assert.equal((await ph("events")).paused,true);
  await ui.waitForSelector("#panel",{state:"hidden"});
  assert.equal(state.queries,1);
  await ph("resume");
  const direct=run(5);direct.catch(()=>{});
  await ui.waitForSelector("#quick-takeover");
  assert.equal(await ui.isVisible("#panel"),false);
  await ui.click("#quick-takeover");
  assert.equal((await direct).progress.halt,"takeover");
  assert.equal((await ph("events")).paused,true);
  assert.equal(await ui.isVisible("#panel"),false);
  assert.equal(state.queries,1);
  await ph("resume");
  await size(1200);
  await ph("flow","start","了解服务台");
  await ph("snap","--limit","4","--step","检查页面");
  await ph("count","#ticket","--step","检查输入框");
  const history=(await ph("events")).progress;
  assert.equal(history.known,false);
  assert.equal(history.idle,true);
  assert.equal(history.done,2);
  if(!(await ui.isVisible("#panel")))await ui.click("#progress");
  await ui.waitForSelector("#live-goal");
  assert.equal(await ui.isVisible("#live-bar"),false);
  assert.doesNotMatch(await ui.innerText("#live-task"),/%/);
  assert.match(await ui.innerText("#live-steps"),/检查输入框/);
  await ph("flow","finish");
  assert.equal((await ph("events")).progress.finished,true);
  await ph("fill","#ticket","hidden-journey","--goal","准备工单编号");
  const last=(await ph("events")).progress;
  assert.equal(last.goal,"准备工单编号");assert.equal(last.known,false);
  assert.doesNotMatch(JSON.stringify(last),/hidden-journey/);
  assert.deepEqual(errors,[]);
});

test("网页反馈 · 正常、失败、禁用标记，保持几何位置和原样式",{timeout:30000},async t=>{
  const {ui,ph,call,web}=await setup(t);
  const read=()=>web('document.querySelector("#ticket").getAnimations().map(a=>a.id)');
  const geometry=()=>web('(()=>{const e=document.querySelector("#ticket"),r=e.getBoundingClientRect();return [r.x,r.y,r.width,r.height,e.getAttribute("style"),e.className]})()');
  const before=await geometry();
  await ph("fill","#ticket","1002");
  assert.ok((await read()).includes("ph-feedback-ok"));
  assert.deepEqual(await geometry(),before);
  await call(1,"select","#ticket","missing");
  assert.ok((await read()).includes("ph-feedback-warn"));
  await ui.click("#progress");await ui.click("#task-effects");
  await ui.waitForFunction(()=>document.querySelector("#task-effects").getAttribute("aria-pressed")==="false");
  await ui.click("#dismiss");await sleep(650);
  await ph("fill","#ticket","1003");
  assert.equal((await read()).length,0);
  assert.deepEqual(await geometry(),before);
});

test("从首次启动到换值复用，全程只用可见按钮",{timeout:34000},async t=>{
  const {ui,ph,web,human,type,home,size,shot,url}=await setup(t,true,true);
  const errors=[];
  ui.on("pageerror",e=>errors.push(e.message));
  await size(1100);
  const click=id=>ui.click("#"+id);
  await until(()=>web("!!document.querySelector('a[href=\"demo.html\"]')"),"未加载欢迎页");
  assert.equal(await ui.inputValue("#url"),"");
  assert.equal(await ui.innerText("#record"),"教 AI");
  assert.equal(await ui.locator("#tools button:visible").count(),0);
  assert.equal(await ui.isVisible("#knowledge"),false);
  await shot("first");
  await click("record");
  await ui.waitForSelector("#practice");
  assert.equal(await ui.getAttribute("#record","aria-pressed"),"false");
  await click("practice");
  await until(()=>web("!!document.getElementById('ticket')"),"没有进入工单练习");
  await ui.waitForSelector("#resume");
  await click("resume");
  await ui.waitForSelector("#resume",{state:"hidden"});
  assert.match(await ui.innerText("#notice"),/继续/);
  await click("record");
  await ui.waitForSelector("#record[aria-pressed=true]");
  await human("#ticket");await type("1001");await human("#search");
  await until(()=>web("document.getElementById('result').textContent.includes('处理中')"));
  await until(async()=>/完成.*2 步/.test(await ui.innerText("#record")),"没有录到填写和查询");
  await shot("teaching");
  await click("record");
  await until(async()=>/再用一次/.test(await ui.innerText("#notice")),"没有简单的复用入口");
  await click("notice");
  await ui.waitForSelector("#execute");
  assert.equal(await ui.inputValue("#param-value1"),"");
  await shot("reuse");
  await click("execute");
  assert.equal(await ui.evaluate(()=>document.activeElement.id),"param-value1");
  await ui.fill("#param-value1","1002");
  await click("execute");
  await until(()=>web("/1002.*打印机安装.*已完成/.test(document.getElementById('result').textContent)"),"换值查询没有返回新结果");
  await until(async()=>(await ph("events")).progress?.receipt?.state==="verified","未核实新结果");
  assert.equal(await ui.isVisible("#panel"),false);
  const folder=path.join(home,"profiles","ux","workflows");
  const files=fs.readdirSync(folder).filter(f=>f.endsWith(".json"));
  assert.equal(files.length,1);
  assert.doesNotMatch(fs.readFileSync(path.join(folder,files[0]),"utf8"),/1001|1002/);
  await size(520);
  await click("more");
  await shot("more");
  await click("library");
  await ui.waitForSelector("#execute");
  assert.equal(await ui.inputValue("#param-value1"),"");
  await ui.keyboard.press("Escape");
  await ui.waitForSelector("#panel",{state:"hidden"});
  assert.equal((await ph("replay")).onStartPage,true);
  await ph("open",url);
  const preview=await ph("replay");
  assert.equal(preview.onStartPage,false);
  assert.match(preview.next,/起始页/);
  await click("more");await click("library");
  await ui.waitForSelector("#practice");
  assert.equal(await ui.isVisible("#execute"),false);
  assert.equal(await ui.isVisible("#param-value1"),false);
  await click("practice");
  await ui.waitForSelector("#execute");
  assert.equal(await ui.locator(".tab").count(),2);
  assert.equal((await ph("replay")).onStartPage,true);
  assert.equal(await ui.inputValue("#param-value1"),"");
  assert.equal((await ph("text","#result")).text,"等待查询");
  assert.equal(await web("document.querySelector('#result').textContent"),"尚未查询");
  assert.deepEqual(errors,[]);
});
