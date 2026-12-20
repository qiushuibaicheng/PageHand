import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import http from "node:http";
import path from "node:path";
import {execFile} from "node:child_process";
import {fileURLToPath,pathToFileURL} from "node:url";
import {promisify} from "node:util";
import {setTimeout as delay} from "node:timers/promises";
import {createRequire} from "node:module";
import {_electron} from "playwright-core";
import {plan} from "../src/verify.mjs";
const local=p=>fileURLToPath(new URL(p,import.meta.url));
const store=(file,data)=>fs.writeFileSync(file,JSON.stringify(data));
function harness(t){
  const cwd=fs.mkdtempSync(path.join(os.tmpdir(),"ph-accept-"));
  const env={...process.env,PH_HOME:path.join(cwd,"isolated")};
  delete env.ELECTRON_RUN_AS_NODE;
  const clients=new Set();
  function client(profile){
    clients.add(profile);
    return async(code,...args)=>{
      const r=await promisify(execFile)(process.execPath,[local("../bin/ph.mjs"),...args,"--profile",profile,"--headless","--compact"],
        {cwd,env,timeout:20000,windowsHide:true}).catch(e=>e);
      assert.equal(r.code || 0,code,[args[0],r.message,r.stdout,r.stderr].join(" "));
      return JSON.parse(r.stdout);
    };
  }
  t.after(async()=>{
    for(const p of clients)await client(p)(0,"stop").catch(()=>{});
    if(path.dirname(cwd)===path.resolve(os.tmpdir()) && path.basename(cwd).startsWith("ph-accept-"))
      fs.rmSync(cwd,{recursive:true,force:true,maxRetries:10,retryDelay:150});
  });
  return {cwd,env,client};
}

test("整份验收用例先校验，禁止脚本、覆盖护栏、空断言和无断言的末步",()=>{
  const doc={name:"核对版本",url:"http://127.0.0.1",steps:[]};
  const end={cmd:"assert",checks:[{target:"#result",text:"正常"}]};
  for(const step of [{cmd:"eval",js:"bad()"},{cmd:"click",target:"#a",force:true},{cmd:"upload",target:"#a"},
    {cmd:"assert",checks:[]},{cmd:"assert",checks:[{target:"#a",contains:""}]},
    {cmd:"assert",checks:[{target:"#a",text:"是",count:1}]},{cmd:"assert",fresh:"#a",checks:end.checks}]){
    assert.throws(()=>plan({...doc,steps:[step,end]}),{code:"bad-case"});
  }
  assert.throws(()=>plan({...doc,steps:[{cmd:"click",target:"#x"}]}));
  assert.throws(()=>plan({...doc,url:"javascript:bad()",steps:[end]}));
});

test("开发闭环 · 原页面失败，修改应用，原用例复验，重启后带新数据复用", {timeout:60000},async t=>{
  const {cwd,client}=harness(t),ph=client("dev");
  const app=path.join(cwd,"app.html");
  const pageCode=(healthy,button="查询")=>`<!doctype html><meta charset=utf-8><title>版本中心</title>
    <p id="env">联调环境</p><input id="service"><button id="search" type="button">${button}</button>
    <article id="data"><b id="version">旧版本</b><b id="health">旧值</b><span id="key"></span></article>
    <script>let count=0;search.onclick=()=>{count++;data.setAttribute("aria-busy","true");version.textContent="3.6.1";health.textContent="缓存";
       setTimeout(()=>{key.textContent=service.value;health.textContent="${healthy?"健康":"异常"}";data.setAttribute("aria-busy","false")},150)};</script>`;
  const folder=path.join(cwd,".pagehand");
  fs.mkdirSync(folder);
  const spec={name:"联调发布核对",url:"../app.html",timeout:700,steps:[
    {cmd:"assert",checks:[{target:"#env",text:"联调环境"}]},
    {cmd:"fill",target:"#service",value:"SVC-0101"},{cmd:"click",target:"#search"},
    {cmd:"assert",fresh:"#data",checks:[{target:"#key",text:"SVC-0101"},{target:"#version",text:"3.6.1"},{target:"#health",text:"健康"},{target:"#health",read:true}]}
  ]};
  store(path.join(folder,"verify.json"),spec);
  fs.writeFileSync(app,pageCode(false));
  const bad=await ph(1,"verify","--out","fail.json","--evidence");
  assert.equal(bad.failedStep,5);
  assert.equal(bad.checks[2].actual,"异常");
  assert.equal(bad.passed,false);
  assert.equal(JSON.parse(fs.readFileSync(bad.report)).error,"assertion-failed");
  assert.ok(fs.statSync(bad.screenshot).size>100);
  assert.equal((await ph(0,"memory","list")).total,0);
  fs.writeFileSync(app,pageCode(true));
  const pass=await ph(0,"verify","--out","pass.json");
  assert.equal(pass.caseId,bad.caseId);
  assert.equal(pass.passed,true);
  assert.equal(pass.results.at(-1).fresh,true);
  assert.equal(pass.learned.reusable,true);
  assert.equal(pass.results.at(-1).checks.at(-1).actual,"健康");
  assert.equal((await ph(1,"verify","--out","pass.json")).error,"bad-args");
  const id=pass.learned.id;
  const list=await ph(0,"memory","list");
  const saved=fs.readFileSync(path.join(list.folder,"index.json"),"utf8");
  for(const text of ["SVC-0101","3.6.1","联调环境","健康","app.html",cwd])assert.equal(saved.includes(text),false,text);
  assert.equal((await client("other")(0,"memory","list")).total,0);
  await ph(0,"stop");
  const url=pathToFileURL(app).href;
  const opened=await ph(0,"open",url);
  assert.equal(opened.experience[0].id,id);
  assert.equal((await ph(0,"kb","search","发布核对")).experience[0].id,id);
  const preview=await ph(0,"memory","use",id);
  assert.equal(preview.params.length,5);
  assert.equal(preview.samePage,true);
  assert.equal((await ph(1,"memory","use",id,"--execute")).error,"missing-param");
  assert.equal((await ph(0,"text","#version")).text,"旧版本");
  const params={expect1:"联调环境",value1:"SVC-0102",expect2:"SVC-0102",expect3:"3.6.1",expect4:"健康"};
  store(path.join(cwd,"values.json"),params);
  const use=["memory","use",id,"--params","values.json","--execute"];
  const next=await ph(0,...use);
  assert.equal(next.results.at(-1).checks[0].actual,"SVC-0102");
  assert.equal(next.learned.uses,2);
  await ph(0,"open",url+"?scope=another");
  assert.equal((await ph(1,...use)).error,"wrong-page");
  fs.writeFileSync(app,pageCode(true,"提交订单"));
  await ph(0,"open",url);
  assert.equal((await ph(1,...use)).error,"review-required");
  assert.equal((await ph(0,"text","#version")).text,"旧版本");
  assert.equal((await ph(0,"attr","#service","value")).value??"", "");
  assert.equal((await ph(0,"memory","show",id)).level,"review");
  assert.equal((await ph(0,"memory","search")).items.length,0);
  await ph(0,"memory","forget",id,"--execute");
  assert.equal((await ph(0,"memory","list")).total,0);
});

test("本轮诊断 · 网络错误、控制台、过期内容、输入保护和自动草稿", {timeout:55000},async t=>{
  const {cwd,client}=harness(t),ph=client("site");
  const server=http.createServer((req,res)=>{
    res.setHeader("Connection","close");
    res.setHeader("Content-Type","text/html; charset=utf-8");
    if(req.url==="/api")return res.writeHead(503).end(" unavailable ");
    const script=req.url==="/bad"?'console.error("fixture broken")':req.url==="/fail"?'fetch("/api")':"";
    res.end(`<!doctype html><meta charset=utf-8><title>验收</title>
      <input id="q"><button id="find" type="button" onclick="if(q.value)out.textContent=q.value">查询</button>
      <b id="out">已有结果</b><i hidden>不可见</i><i hidden>两个</i><input type="checkbox" checked id="checked">
      ${req.url==="/key"?'<input type=password>':""}<script>${script}</script>`);
  });
  await new Promise(r=>server.listen(0,"127.0.0.1",r));
  t.after(()=>server.close());
  const site="http://127.0.0.1:"+server.address().port;
  const spec={name:"检查页面",timeout:450,steps:[{cmd:"assert",checks:[{target:"#out",contains:"已有"},
    {target:"#out",visible:true},{target:"#q",enabled:true},{target:"#q",value:""},{target:"#checked",checked:true},
    {target:"#missing",visible:false},{target:"i",count:2}]}]};
  const verify=(code,route,data=spec)=>{
    store(path.join(cwd,"test.json"),{...data,url:site+route});
    return ph(code,"verify","test.json");
  };
  const bad=await verify(1,"/bad");
  assert.equal(bad.error,"browser-errors");
  assert.ok(bad.diagnostics.consoleErrors.some(x=>x.includes("fixture broken")));
  const failed=await verify(1,"/fail");
  assert.equal(failed.diagnostics.network.at(-1).status,503);
  assert.equal(failed.diagnostics.network.at(-1).endpoint,"/api");
  assert.equal((await verify(0,"/normal")).passed,true);
  assert.equal((await verify(2,"/key")).error,"need-login");
  const stale=await verify(1,"/normal",{...spec,steps:[{cmd:"click",target:"#find"},{...spec.steps[0],fresh:"#out"}]});
  assert.equal(stale.fresh,false);
  assert.equal((await ph(1,"assert","i","--expect","不可见","--timeout","200")).checks[0].matches,2);
  const url=site+"/find?scope=not-for-index";
  await ph(0,"open",url);
  const draft=await ph(0,"run","--goal","查进度","fill","#q","example-A","::","click","#find","::","text","#out");
  assert.equal(draft.learned.level,"draft");
  assert.equal((await ph(1,"memory","use",draft.learned.id,"--execute")).error,"review-required");
  await ph(0,"flow","start","查服务进度");
  await ph(0,"fill","#q","example-B");
  await ph(0,"click","#find");
  const live=await ph(0,"assert","#out","--expect","example-B");
  await ph(0,"flow","finish");
  assert.equal(live.learned.reusable,true);
  const index=path.join((await ph(0,"memory","list")).folder,"index.json");
  const body=fs.readFileSync(index,"utf8");
  assert.doesNotMatch(body,/example-A|example-B|not-for-index/);
  await ph(0,"memory","off");
  assert.equal((await ph(0,"open",url)).experience,undefined);
  await ph(0,"run","fill","#q","example-D","::","click","#find","::","assert","#out","--expect","example-D");
  assert.equal(fs.readFileSync(index,"utf8"),body.replace('"enabled": true','"enabled": false'));
  await ph(0,"stop");
  assert.equal((await ph(0,"memory","list")).enabled,false);
  await ph(0,"memory","on");
  const opened=await ph(0,"open",url);
  assert.equal(opened.experience[0].id,live.learned.id);
});

test("本机经验界面 · 预览、关闭和忘记，验收中人工接管", {timeout:45000},async t=>{
  const {cwd,client,env}=harness(t);
  const ph=client("ui");
  const app=await _electron.launch({executablePath:createRequire(import.meta.url)("electron"),env,
    args:[local("../host/main.mjs"),"--profile","ui","--headless"],timeout:15000});
  for(let i=0;i<120 && !fs.existsSync(path.join(env.PH_HOME,"runtime","ui","daemon.json"));i++)await delay(50);
  const url=new URL("./team.html",import.meta.url).href;
  const x=await ph(0,"run","open",url,"::","fill","#ticket","1001","::","click","#search","::","assert","#grid tbody tr td:last-child","--expect","处理中");
  assert.equal(x.learned.level,"checked");
  const ui=app.windows().find(w=>w.url().endsWith("/host/shell.html"));
  ui.setDefaultTimeout(7500);
  await ui.locator("#knowledge").waitFor();
  const click=selector=>ui.locator(selector).evaluate(b=>b.click());
  await click("#knowledge");
  await ui.locator("#desk").waitFor();
  await click("#kb-memory");
  await ui.getByText("查看方法",{exact:true}).evaluate(b=>b.click());
  await ui.getByText(x.learned.id,{exact:true}).waitFor();
  await click("#memory-toggle");
  await ui.getByText("开启学习",{exact:true}).waitFor();
  await click("#memory-toggle");
  await ui.getByText("关闭学习",{exact:true}).waitFor();
  await ui.getByText("忘记",{exact:true}).evaluate(b=>b.click());
  await ui.getByText("确认忘记这条经验",{exact:true}).evaluate(b=>b.click());
  await ui.getByText(/已移除，未改动/).waitFor();
  await click("#kb-close");
  const data={name:"等待测试",url,steps:[{cmd:"assert",timeout:10000,checks:[{target:"#never",visible:true}]}]};
  store(path.join(cwd,"wait.json"),data);
  const task=ph(5,"verify","wait.json");
  for(let n=0;n<25;n++){
    const p=(await ph(0,"events")).progress;
    if(p?.kind==="verify" && p.active===1)break;
    await delay(40);
  }
  await app.evaluate(({BrowserWindow})=>{
    const w=BrowserWindow.getAllWindows()[0];
    const wc=w.contentView.children.find(v=>v.getVisible()).webContents;
    wc.sendInputEvent({type:"mouseDown",button:"left",x:15,y:10,clickCount:1});
  });
  const stopped=await task;
  assert.equal(stopped.passed,false);
  assert.equal(stopped.error,"human-intervention");
  assert.equal((await ph(0,"memory","list")).total,0);
  await app.close().catch(()=>{});
});
