import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {pathToFileURL,fileURLToPath} from "node:url";
import {promisify} from "node:util";
import {execFile} from "node:child_process";
import {Activity} from "../src/activity.mjs";
import {Journal} from "../src/context.mjs";

function setup(t){
  const root=path.resolve(os.tmpdir());
  const home=fs.mkdtempSync(path.join(root,"ph-journal-"));
  const old=process.env.PH_HOME;
  process.env.PH_HOME=home;
  t.after(()=>{
    if(old===undefined)delete process.env.PH_HOME;
    else process.env.PH_HOME=old;
    if(path.dirname(home)===root && path.basename(home).startsWith("ph-journal-"))
      fs.rmSync(home,{recursive:true,force:true,maxRetries:15,retryDelay:100});
  });
  return home;
}
function connect(profile="test"){
  const a=new Activity(profile);
  a.journal=new Journal({cfg:{profile},activity:a,active:"p1"});
  return a.journal;
}

test("同一浏览器的多个读者独立续读，显式游标可重试，版本冲突不继续",t=>{
  setup(t);
  const j=connect();
  j.toolbar("select","p1");
  const checkpoint=j.delta("甲");
  j.signal("p2",{action:"fill",field:"备注",state:"changed",after:"NEVER-SAVE"});
  j.signal("p2",{action:"select",field:"负责人",before:"NEVER-SAVE",after:"NEVER-SAVE"});
  j.signal("p2",{action:"select",field:"状态",before:"待分配",after:"已分配"});
  j.signal("p2",{action:"feedback",state:"success",label:"指示：NEVER-SAVE"});
  j.signal("p2",{action:"check",state:"private",field:"密码"});
  j.navigate("p1","https://example.test/reset/NEVER-SAVE?token=NEVER-SAVE#NEVER-SAVE");
  const a=j.delta("甲",2);
  assert.equal(a.items.length,2);
  assert.equal(a.hasMore,true);
  assert.equal(a.cursor,checkpoint.cursor+2);
  assert.equal(j.read({since:checkpoint.cursor}).items.length,6);
  assert.equal(j.delta("乙").items.length,7);
  assert.equal(j.delta("甲").items.length,4);
  assert.equal(j.delta("乙").items.length,0);
  assert.throws(()=>j.guard(checkpoint.version),{code:"stale-context"});
  j.guard(j.version);
  const data=fs.readFileSync(j.file,"utf8");
  assert.doesNotMatch(data,/NEVER-SAVE|密码|取消勾选|reset/);
  assert.match(data,/待分配.*已分配/);
  assert.equal(connect("other").read().items.length,0);
});

test("清除不可静默执行，关闭记录仍允许接管，恢复时提示记录空档",t=>{
  setup(t);
  const j=connect(),a=j.s.activity;
  j.agent("click","p1",true,"查询");
  const v=j.command({action:"off"}).version;
  a.human("select","p2");
  assert.throws(()=>a.assertFree(),{code:"human-intervention"});
  j.signal("p2",{action:"click",label:"不可见"});
  assert.deepEqual(j.preview().items,[]);
  assert.equal(j.version,v);
  assert.throws(()=>j.guard(v),{code:"stale-context"});
  const k=connect();
  assert.equal(k.enabled,false);
  assert.equal(k.command({action:"on"}).version,v+1);
  assert.doesNotMatch(fs.readFileSync(j.file,"utf8"),/不可见/);
  assert.throws(()=>k.command({action:"clear"}),{code:"needs-confirm"});
  const cleared=k.command({action:"clear",execute:true});
  assert.equal(cleared.items.length,0);
  assert.equal(k.read({since:v}).gap,true);
  k.agent("click","p1",true,"另一个动作");
  assert.equal(k.read({since:cleared.version}).items.length,1);
  assert.equal(k.read({since:cleared.version}).gap,false);
  assert.doesNotMatch(fs.readFileSync(j.file,"utf8"),/查询|不可见/);
});

test("交接只提示本人接管的相关标签，已续读、暂停、示范和确认均不自动恢复",t=>{
  setup(t);
  const j=connect(),a=j.s.activity;
  const page={isClosed:()=>false,url:()=>"https://example.test:8443/NEVER-SAVE?token=NEVER-SAVE"};
  j.s.pages=new Map(Array.from({length:15},(_,i)=>["p"+(i+1),{page}]));
  const state=(args={},opts)=>j.handoff(j.command(args),opts);
  assert.equal(state().handoff.state,"ready");
  a.human("takeover","p15");
  j.signal("p15",{action:"click",label:"查询"});
  a.human("select","p1");
  j.preview("甲");
  const paused=state({agent:"甲"});
  assert.deepEqual(paused.items,[]);
  assert.deepEqual(paused.reviewPages,["p15"]);
  assert.deepEqual(paused.pages.slice(0,2),[{id:"p1",site:"example.test:8443"},{id:"p15",site:"example.test:8443"}]);
  assert.equal(paused.morePages,5);
  assert.doesNotMatch(JSON.stringify(paused),/NEVER-SAVE/);
  assert.equal(paused.handoff.state,"paused");
  assert.deepEqual(paused.handoff.resume,{since:a.revision,ifVersion:j.version});
  assert.equal(j.preview("甲").handoff,undefined);
  assert.equal(state({since:0,limit:1}).handoff.state,"more");
  assert.equal(state({since:999}).handoff.state,"review");
  assert.equal(state({},{changed:true}).handoff.state,"pending");
  for(const [key,value,expected] of [
    ["demo",{name:"秘密"},"recording"],["hold",{},"held"],["pendingConsent",{},"confirmation"],
    ["running",0,"busy"],["progress",{halt:"stop"},"stopped"],["progress",{error:"confirmation-declined"},"stopped"]
  ]){
    a[key]=value;
    const result=state();
    assert.equal(result.handoff.state,expected);
    assert.equal(result.handoff.resume,undefined);
    assert.doesNotMatch(JSON.stringify(result),/秘密/);
    delete a[key];
  }
  assert.equal(a.paused,true);
  a.resume(a.revision);
  j.agent("resume","p1",true);
  a.human("takeover","p4");
  assert.deepEqual(state().reviewPages,["p4"]);
  j.command({action:"off"});
  const off=state();
  assert.equal(off.handoff.state,"disabled");
  assert.equal(off.handoff.resume,undefined);
  assert.deepEqual(off.pages[0],{id:"p1"});
});

test("超出保留量、过期、跨会话和错误游标时明确提示缺口",t=>{
  setup(t);
  const j=connect();
  // Seed an already populated journal without benchmarking disk throughput.
  j.items=Array.from({length:400},(_,i)=>({version:i+1,session:j.session,at:Date.now(),source:"human",action:"click",summary:"步骤"+i}));
  j.version=400;
  j.agent("click","p1",true);
  assert.equal(j.items.length,400);
  assert.equal(j.read({since:0,limit:1}).gap,true);
  assert.equal(j.read({since:1,limit:1}).cursor,2);
  assert.equal(j.read({since:1000}).gap,true);
  assert.equal(j.read().truncated,true);
  assert.throws(()=>j.command({limit:401}),{code:"bad-args"});
  assert.throws(()=>j.command({since:-1}),{code:"bad-args"});
  assert.throws(()=>j.command({agent:"../bad"}),{code:"bad-args"});
  for(const item of j.items)item.at=Date.now()-8*86400000;
  j.save();
  const k=connect();
  const result=k.read({since:1});
  assert.equal(result.gap,true);
  assert.equal(result.items.length,1);
  assert.equal(result.items[0].action,"session");
  assert.notEqual(k.session,j.session);
  assert.ok(k.version>j.version);
  assert.doesNotMatch(fs.readFileSync(j.file,"utf8"),/步骤/);
});

test("损坏的时间线不会覆盖原文件，只有确认清空后可重新记录",t=>{
  setup(t);
  const first=connect();
  first.agent("click","p1",true);
  fs.writeFileSync(first.file,"corrupt");
  const j=connect();
  assert.equal(j.enabled,false);
  assert.ok(j.read().warning);
  assert.throws(()=>j.command({action:"on"}),{code:"context-damaged"});
  assert.equal(fs.readFileSync(first.file,"utf8"),"corrupt");
  j.command({action:"clear",execute:true});
  assert.equal(j.command({action:"on"}).enabled,true);
});

test("Electron 宿主重启后能按游标交接，过期版本整组拒绝，开关和清空均落盘",{timeout:40000},async t=>{
  const home=setup(t);
  const env={...process.env,PH_HOME:home};
  delete env.ELECTRON_RUN_AS_NODE;
  const cli=fileURLToPath(new URL("../bin/ph.mjs",import.meta.url));
  const demo=pathToFileURL(path.join(home,"demo.html")).href;
  fs.writeFileSync(path.join(home,"demo.html"),`<!doctype html><meta charset="utf-8"><title>NEVER-SAVE 标题</title>
    <p>NEVER-SAVE 正文</p><input value="NEVER-SAVE 输入"><input type="password" value="NEVER-SAVE 密码">
    <textarea>NEVER-SAVE 备注</textarea><select><option>NEVER-SAVE 选择</option></select>
    <div contenteditable="true">NEVER-SAVE 编辑</div>
    <button id="lookup" onclick="this.textContent='已触发'">查询</button>
    ${Array.from({length:8},(_,i)=>'<a href="#row">工单'+i+'</a>').join(" ")}
    <a href="#last">下一页</a>`);
  const call=async(code,...args)=>{
    const r=await promisify(execFile)(process.execPath,[cli,"--headless","--profile","handover",...args],
      {env,cwd:home,windowsHide:true,timeout:12000}).catch(e=>e);
    assert.equal(r.code||0,code,JSON.stringify([args,r.stdout,r.stderr]));
    return JSON.parse(r.stdout);
  };
  const ph=(...args)=>call(0,...args);
  try{
    const empty=await ph("context","--snap");
    assert.deepEqual(empty.pages,[]);
    assert.equal(empty.handoff.state,"empty");
    const opened=await ph("open",demo+"?token=NEVER-SAVE","--agent","甲");
    const start=opened.context.version;
    const b=await ph("context","--agent","乙");
    assert.ok(b.items.length>0);
    assert.deepEqual(b.pages,[{id:opened.pageId,site:"本地页面"}]);
    assert.equal(b.snapshot,undefined);
    assert.equal(b.handoff.state,"ready");
    assert.equal((await call(1,"context","off","--snap")).error,"bad-args");
    assert.equal((await call(1,"context","--snap","--page",opened.pageId)).error,"bad-args");
    const current=await ph("context","--snap","--if-version",String(start));
    assert.equal(current.snapshot.pageId,opened.pageId);
    assert.equal(current.snapshot.elements.length,8);
    assert.equal(current.snapshot.truncated,false);
    assert.doesNotMatch(JSON.stringify(current),/NEVER-SAVE|demo\.html/);
    assert.ok(current.snapshot.elements.some(e=>e.name==="查询" && e.ref));
    assert.ok(current.snapshot.elements.some(e=>e.folded===8 && !e.ref));
    const nextLink=current.snapshot.elements.find(e=>e.name==="下一页");
    assert.equal((await ph("text","@"+nextLink.ref)).text,"下一页","折叠列表不能覆盖后续控件的引用");
    assert.doesNotMatch(JSON.stringify((await ph("snap","--text-limit","0")).elements),/NEVER-SAVE 密码/);
    assert.equal((await ph("context","--agent","甲")).items.length,0);
    const changed=await ph("reload","--agent","甲","--if-version",String(start));
    assert.ok(changed.context.version>start);
    const refused=await call(1,"run","click","#lookup","::","snap","--if-version",String(start));
    assert.equal(refused.error,"stale-context");
    assert.equal((await ph("text","#lookup")).text,"查询");
    assert.ok((await ph("context","--agent","乙")).items.some(x=>x.action==="reload"));
    const latest=await ph("context","--snap");
    const ref=latest.snapshot.elements.find(e=>e.name==="查询").ref;
    await ph("click","@"+ref,"--if-version",String(latest.version));
    assert.equal((await ph("text","#lookup")).text,"已触发");
    const prev=await ph("context");
    await ph("stop");
    const next=await ph("context","--since",String(prev.version));
    assert.notEqual(next.session,prev.session);
    assert.ok(next.items.some(x=>x.action==="session"));
    const old=await ph("context","--since","0");
    assert.ok(old.items.some(x=>x.session===prev.session && x.action==="reload"));
    await ph("context","off");
    const off=await ph("context","--snap");
    assert.equal(off.snapshot,undefined);
    assert.equal(off.handoff.state,"disabled");
    await ph("stop");
    assert.equal((await ph("context")).enabled,false);
    await ph("context","on");
    await call(3,"context","clear");
    const cleared=await ph("context","clear","--execute");
    assert.equal(cleared.items.length,0);
    assert.equal((await ph("context","--since",String(prev.version))).gap,true);
    await call(1,"context","--since","abc");
  }finally{await ph("stop");}
});
