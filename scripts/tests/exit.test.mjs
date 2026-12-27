import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import {execFile} from "node:child_process";
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {setTimeout as wait} from "node:timers/promises";
import {promisify} from "node:util";
import {_electron} from "playwright-core";

const local=file=>fileURLToPath(new URL("../"+file,import.meta.url));
const alive=pid=>{
  try { process.kill(pid,0); return true; }
  catch (err) { if(err.code==="ESRCH") return false; throw err; }
};

test("桌面退出 · 关闭窗口和最后一个标签均释放宿主与子进程，重新启动保留登录态",
  {skip:process.platform!=="win32",timeout:45000},async t=>{
    const home=fs.mkdtempSync(path.join(os.tmpdir(),"ph-exit-")),profile="desktop";
    const env={...process.env,PH_HOME:home};
    delete env.ELECTRON_RUN_AS_NODE;
    const state=path.join(home,"runtime",profile,"daemon.json");
    const server=http.createServer((req,res)=>{
      if(req.url==="/login")res.setHeader("Set-Cookie","exit_probe=ok; HttpOnly; Path=/");
      res.writeHead(200,{"Content-Type":"text/html","Cache-Control":"no-store"});
      res.end("<b id='result'>"+(req.headers.cookie?.includes("exit_probe=ok")?"restored":"new")+"</b>");
    });
    let app;
    t.after(async()=>{
      await app?.close().catch(()=>{});
      server.close();
      server.closeAllConnections();
      if(path.dirname(home)===path.resolve(os.tmpdir()) && path.basename(home).startsWith("ph-exit-"))
        fs.rmSync(home,{recursive:true,force:true,maxRetries:12,retryDelay:150});
    });
    await new Promise((resolve,reject)=>server.once("error",reject).listen(0,"127.0.0.1",resolve));
    const origin="http://127.0.0.1:"+server.address().port;
    const ph=async(...args)=>{
      const r=await promisify(execFile)(process.execPath,[local("bin/ph.mjs"),...args,"--profile",profile,"--compact"],
        {env,cwd:home,timeout:12000,windowsHide:true});
      return JSON.parse(r.stdout);
    };
    for(const action of ["window","last-tab"]){
      app=await _electron.launch({executablePath:createRequire(import.meta.url)("electron"),env,
        args:[local("host/main.mjs"),"--profile",profile],timeout:12000});
      // On Windows Playwright's wrapper PID may differ from the Electron host.
      const pid=await app.evaluate(()=>process.pid);
      for(let i=0;i<150&&!fs.existsSync(state);i++)await wait(40);
      assert.equal(JSON.parse(fs.readFileSync(state,"utf8")).pid,pid);
      await ph("open",origin+(action==="window"?"/login":"/check"));
      assert.equal((await ph("text","#result")).text,action==="window"?"new":"restored");
      const ui=app.windows().find(w=>w.url().endsWith("/shell.html"));
      ui.setDefaultTimeout(4000);
      await ui.waitForSelector(".tab button");
      if(action==="last-tab"){
        await ui.click("#new");
        await ui.locator(".tab button").nth(1).click();
        await ui.waitForFunction(()=>document.querySelectorAll(".tab").length===1);
        assert.equal((await ph("status")).pid,pid,"关闭非最后标签应保留窗口");
      }
      const pids=await app.evaluate(({app})=>[...new Set([process.pid,...app.getAppMetrics().map(m=>m.pid)])]);
      if(action==="window"){
        await app.evaluate(({BrowserWindow})=>{
          const win=BrowserWindow.getAllWindows()[0];
          setTimeout(()=>win.close(),10);
        });
      }else{
        // Closing the last tab can destroy the toolbar before click() resolves.
        await ui.click(".tab button").catch(err=>{if(!ui.isClosed())throw err;});
      }
      // Never issue a CLI command here: even status can start a replacement.
      const pending=()=>fs.existsSync(state)||pids.some(alive);
      for(let i=0;i<100&&pending();i++)await wait(50);
      assert.deepEqual(pids.filter(alive),[],action+" 后仍有 PageHand 进程");
      assert.equal(fs.existsSync(state),false,action+" 后 daemon.json 未清除");
      app=null;
      if(action==="window"){
        // A status-only session has no site cookies to save on shutdown.
        const empty=await ph("status");
        await ph("stop");
        assert.equal(alive(empty.pid),false);
      }
    }
  });

test("退出管理 · 查询不拉起宿主，只退出当前安装的身份，等待实际退出",{timeout:40000},async t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"ph-exit-list-"));
  const env={...process.env,PH_HOME:home};
  const run=async(...args)=>{
    const r=await promisify(execFile)(process.execPath,[local("bin/ph.mjs"),...args,"--compact"],
      {env,cwd:home,timeout:13000,windowsHide:true}).catch(e=>e);
    return JSON.parse(r.stdout);
  };
  const folders=["one","two","other"];
  t.after(async()=>{
    for(const name of folders)await run("stop","--profile",name).catch(()=>{});
    if(path.dirname(home)===path.resolve(os.tmpdir()) && path.basename(home).startsWith("ph-exit-list-"))
      fs.rmSync(home,{recursive:true,force:true,maxRetries:12,retryDelay:150});
  });
  assert.equal((await run("status","--all")).count,0);
  assert.equal((await run("stop","--all")).count,0);
  assert.equal(fs.existsSync(path.join(home,"runtime")),false);
  const [one,two,other]=await Promise.all(folders.map(name=>run("start","--profile",name,"--headless")));
  const file=path.join(home,"runtime","other","daemon.json");
  const info=JSON.parse(fs.readFileSync(file,"utf8"));
  fs.writeFileSync(file,JSON.stringify({...info,installRoot:path.join(home,"different-copy")}));
  const found=await run("status","--all");
  assert.deepEqual(found.instances.map(i=>i.profile).sort(),["one","two"]);
  assert.ok(found.instances.every(i=>i.headless && !("token" in i)));
  assert.equal((await run("stop","--all","--profile","one")).error,"bad-args");
  assert.ok(alive(one.pid)&&alive(two.pid));
  const done=await run("stop","--all");
  assert.equal(done.count,2);
  assert.ok(done.instances.every(i=>i.stopped));
  assert.ok(!alive(one.pid)&&!alive(two.pid)&&alive(other.pid));
  assert.equal((await run("status","--all")).count,0);
  await run("close-browser","--profile","other");
  assert.ok(!alive(other.pid));
});
