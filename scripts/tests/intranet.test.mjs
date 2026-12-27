import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import https from "node:https";
import http from "node:http";
import { createHash, randomBytes, X509Certificate } from "node:crypto";
import { createSecureContext } from "node:tls";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as wait } from "node:timers/promises";
import { _electron } from "playwright-core";
import { localAddress,inspectCertificate } from "../src/intranet-certificate.mjs";
import { readFullTrust } from "../src/network-mode.mjs";

const local=p=>fileURLToPath(new URL(p,import.meta.url));
const windows=process.platform==="win32";
test("网络配置 · 缺少配置保持严格，拒绝字符串布尔值，环境覆盖可逆",t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"ph-network-"));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const file=path.join(home,"network.json");
  assert.equal(readFullTrust({},file),false);
  fs.writeFileSync(file,'{"fullTrust":"false"}');
  assert.throws(()=>readFullTrust({},file),/fullTrust/);
  fs.writeFileSync(file,'\uFEFF{"fullTrust":true}');
  assert.equal(readFullTrust({},file),true);
  assert.equal(readFullTrust({PAGEHAND_FULL_TRUST:"0"},file),false);
  assert.equal(readFullTrust({PAGEHAND_FULL_TRUST:"1"},file),true);
  assert.throws(()=>readFullTrust({PAGEHAND_FULL_TRUST:"yes"},file),/PAGEHAND_FULL_TRUST/);
});
test("仅对内网或回环 IP 提供证书核对，不能靠域名后缀匹配",()=>{
  for(const host of ["10.255.254.2","127.0.0.1","192.168.1.1","172.16.1.1","172.31.255.254","[::1]","[fd01::1]"])
    assert.ok(localAddress(host),host);
  for(const host of ["192.168.0.1.example","intranet","example.org","172.32.0.1","172.15.255.255","1.1.1.1","[2001:db8::1]"])
    assert.ok(!localAddress(host),host);
});

// Create ephemeral TLS fixtures in memory. No certificate store changes and
// no keys in the repository. Windows PowerShell is built in on the target OS.
function certificate(expired=false){
  const script=`
    $ErrorActionPreference='Stop'
    $rsa=[System.Security.Cryptography.RSA]::Create(2048)
    $req=[System.Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=pagehand-test.invalid',$rsa,[System.Security.Cryptography.HashAlgorithmName]::SHA256,[System.Security.Cryptography.RSASignaturePadding]::Pkcs1)
    $c=$req.CreateSelfSigned([DateTimeOffset]::UtcNow.AddDays(-2),[DateTimeOffset]::UtcNow.AddDays(${expired?-1:1}))
    [Convert]::ToBase64String($c.Export([System.Security.Cryptography.X509Certificates.X509ContentType]::Pfx,'test'))
  `;
  const pfx=Buffer.from(execFileSync("powershell.exe",["-NoProfile","-NonInteractive","-Command",script],
    {windowsHide:true,encoding:"utf8",timeout:12000}).trim(),"base64");
  const options={pfx,passphrase:"test"};
  const leaf=new X509Certificate(createSecureContext(options).context.getCertificate());
  return {options,leaf};
}
function harness(t,fullTrust){
  const home=fs.mkdtempSync(path.join(os.tmpdir(),"ph-vm-")),profile="vmtest";
  const env={...process.env,PH_HOME:home,PAGEHAND_FULL_TRUST:fullTrust?"1":"0"};delete env.ELECTRON_RUN_AS_NODE;
  let app;
  const servers=[];
  t.after(async()=>{
    await app?.close().catch(()=>{});
    for(const s of servers){s.close();s.closeAllConnections();}
    if(path.dirname(home)===path.resolve(os.tmpdir())&&path.basename(home).startsWith("ph-vm-"))
      fs.rmSync(home,{recursive:true,force:true,maxRetries:12,retryDelay:150});
  });
  async function listen(server,host="127.0.0.1"){
    await new Promise((resolve,reject)=>server.once("error",reject).listen(0,host,resolve));
    servers.push(server);
    return server.address().port;
  }
  const ready=path.join(home,"runtime",profile,"daemon.json");
  const ph=async (...args)=>{
    const r=await promisify(execFile)(process.execPath,[local("../bin/ph.mjs"),...args,"--profile",profile,"--compact"],
      {env,cwd:home,timeout:12000,windowsHide:true}).catch(e=>e);
    assert.ok(r.stdout,r.message);
    return JSON.parse(r.stdout);
  };
  async function start(headless=false){
    app=await _electron.launch({executablePath:createRequire(import.meta.url)("electron"),env,
      args:[local("../host/main.mjs"),"--profile",profile,...headless?["--headless"]:[],
        "--no-proxy-server","--host-resolver-rules=MAP *.test 127.0.0.1"],timeout:15000});
    const pid=await app.evaluate(()=>process.pid);
    for(let i=0;i<150;i++){
      if(fs.existsSync(ready)&&JSON.parse(fs.readFileSync(ready,"utf8")).pid===pid)return app;
      await wait(40);
    }
    assert.fail("测试宿主未就绪 pid="+pid);
  }
  return {ph,start,listen,servers};
}

test("严格模式 · 默认拒绝，核对后打开，换端口、换证书、重启和后台保持隔离", {skip:!windows,timeout:65000},async t=>{
  const first=certificate(),second=certificate();
  const cert={data:first.leaf.toString()},target="https://127.0.0.1:9443/";
  const check=(url,code,when)=>inspectCertificate(url,code,cert,when);
  const reason="ERR_CERT_AUTHORITY_INVALID";
  assert.equal(check(target,"net::"+reason).fingerprint,first.leaf.fingerprint256);
  assert.equal(check(target,"ERR_CERT_COMMON_NAME_INVALID").matchesIP,false);
  assert.equal(check("https://example.org/",reason),null);
  assert.equal(check(target,reason,Date.parse(first.leaf.validTo)+100),null);
  for(const code of ["ERR_CERT_REVOKED","ERR_CERT_DATE_INVALID","ERR_CERT_INVALID","ERR_SSL_PROTOCOL_ERROR"])
    assert.equal(check(target,code),null);
  const {ph,start,listen,servers}=harness(t,false);
  const hits=[];
  async function site(){
    const server=https.createServer(first.options,(req,res)=>{
      hits.push(req.url);
      if(req.url==="/app.js"){
        res.writeHead(200,{"Content-Type":"application/javascript","Connection":"close"});
        return res.end("fetch('/api').then(r=>r.text()).then(t=>{document.getElementById('result').textContent=t;document.title='内网测试'})");
      }
      if(req.url==="/api")return res.writeHead(200,{"Content-Type":"text/plain; charset=utf-8","Connection":"close"}).end("已读到业务页面");
      res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store","Connection":"close"});
      res.end("<strong id='result'></strong><script src='/app.js'></script>");
    });
    return "https://127.0.0.1:"+await listen(server);
  }
  const a=await site(),b=await site();
  const redirect=http.createServer((req,res)=>res.writeHead(302,{Location:a+"/app?x=1#section"}).end());
  await listen(redirect);
  let app;
  async function launch(headless=false){
    app=await start(headless);
    const out=await ph("open",a+"/app?private-query#vm");
    assert.equal(out.reason,reason,JSON.stringify(out).slice(0,420));
    assert.doesNotMatch(out.message,/private-query/);
    const ui=app.windows().find(w=>w.url().endsWith("shell.html"));
    ui.setDefaultTimeout(4000);
    return ui;
  }
  const ui=await launch();
  assert.equal(await ui.isVisible("#full-trust"),false);
  const navigate=async url=>{
    await ui.fill("#url",url);
    await ui.press("#url","Enter");
  };
  const verify=async (site,leaf)=>{
    await ui.waitForSelector("#cert-review:visible");
    await ui.waitForFunction(origin=>document.getElementById("cert-origin").textContent===origin,site);
    assert.equal(await ui.innerText("#cert-hash"),leaf.fingerprint256);
    assert.equal(await ui.isChecked("#cert-confirm"),false);
    assert.equal(await ui.isDisabled("#cert-accept"),true);
    assert.equal(await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].contentView.children[0].getVisible()),false);
  };
  await verify(a,first.leaf);
  await ui.click("#cert-cancel");
  await ui.waitForSelector("#nav-error:visible");
  assert.equal(hits.length,0);
  await navigate("127.0.0.1:"+redirect.address().port+"/start");
  await verify(a,first.leaf);
  await ui.check("#cert-confirm");
  await ui.click("#cert-accept");
  await ui.waitForSelector("#pinned:visible");
  await ui.waitForFunction(()=>document.querySelector(".tab")?.innerText.includes("内网测试"));
  assert.equal((await ph("text","#result")).text,"已读到业务页面");
  assert.ok(hits.includes("/app.js") && hits.includes("/api"));
  assert.equal(hits.filter(x=>x==="/app?x=1").length,1);
  await navigate(a+"/again");
  await ui.waitForFunction(url=>document.getElementById("url").value===url&&!document.querySelector(".tab.loading"),a+"/again");
  assert.ok(hits.includes("/again"));
  await navigate(b+"/second");
  await verify(b,first.leaf);
  assert.ok(!hits.includes("/second"));
  await ui.click("#cert-cancel");
  servers[0].setSecureContext(second.options);
  servers[0].setTicketKeys(randomBytes(48));
  await navigate(a+"/changed");
  await verify(a,second.leaf);
  assert.match(await ui.innerText("#cert-title"),/证书已变化/);
  assert.ok(!hits.includes("/changed"));
  await app.close();
  servers[0].setSecureContext(first.options);
  const bg=await launch(true);
  await bg.waitForSelector("#nav-error:visible");
  assert.equal(await bg.isVisible("#cert-review"),false);
  const status=await ph("status");
  assert.equal(status.navigation.reason,reason);
  assert.equal(status.fullTrust,false);
});

test("全信任 · 无头打开自签主机名、重定向、过期证书接口、混合内容与 WSS", {skip:!windows,timeout:45000},async t=>{
  const {ph,start,listen}=harness(t,true);
  const site=certificate(),expired=certificate(true);
  assert.equal(site.leaf.checkHost("portal.test"),undefined);
  assert.ok(Date.parse(expired.leaf.validTo)<Date.now());
  // .test resolves to loopback only inside this Electron process. Unlike
  // localhost, an HTTP .test origin is not exempt from mixed-content checks.
  const reply=body=>(req,res)=>res.writeHead(200,{"Access-Control-Allow-Origin":"*"}).end(body);
  const legacy=await listen(http.createServer((req,res)=>{
    if(req.url==="/logo.svg")return res.writeHead(200,{"Content-Type":"image/svg+xml"}).end('<svg xmlns="http://www.w3.org/2000/svg" width="12" height="8"/>');
    reply("http")(req,res);
  }));
  const api=https.createServer(expired.options,reply("https"));
  // Minimal RFC 6455 server: accept the connection, send "wss" and close.
  api.on("upgrade",(req,socket)=>{
    socket.on("error",()=>socket.destroy());
    const accept=createHash("sha1").update(req.headers["sec-websocket-key"]+"258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "+accept+"\r\n\r\n");
    socket.end(Buffer.from([0x81,3,119,115,115,0x88,0]));
  });
  const port=await listen(api);
  const front=await listen(https.createServer(site.options,(req,res)=>{
    res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});
    res.end(`<strong id="result"></strong><script>
      Promise.all([
        fetch("https://127.0.0.1:${port}/data").then(r=>r.text()).catch(()=>"https-failed"),
        fetch("http://legacy.test:${legacy}/data").then(r=>r.text()).catch(()=>"http-failed"),
        new Promise(resolve=>{
          const image=new Image();
          image.onload=()=>resolve("image");
          image.onerror=()=>resolve("image-failed");
          image.src="http://legacy.test:${legacy}/logo.svg";
        }),
        new Promise(resolve=>{
          const ws=new WebSocket("wss://push.test:${port}/feed");
          ws.onmessage=e=>resolve(e.data);
          ws.onerror=()=>resolve("wss-failed");
        })
      ]).then(results=>{
        const el=document.querySelector("#result");
        el.textContent=results.join(" ");
        el.dataset.ready="yes";
      });
    </script>`);
  }));
  const target="https://portal.test:"+front+"/dashboard";
  const entry=await listen(http.createServer((req,res)=>res.writeHead(302,{Location:target}).end()));
  const app=await start(true);
  const opened=await ph("open","127.0.0.1:"+entry+"/");
  assert.equal(opened.url,target,JSON.stringify(opened).slice(0,420));
  assert.equal(opened.status,200);
  await ph("wait","#result[data-ready]","--timeout","6000");
  assert.equal((await ph("text","#result")).text,"https http image wss");
  const isolated=await app.evaluate(({webContents},url)=>{
    const prefs=webContents.getAllWebContents().find(w=>w.getURL()===url)?.getLastWebPreferences();
    return prefs?.sandbox && prefs.contextIsolation && !prefs.nodeIntegration && prefs.webSecurity!==false;
  },target);
  assert.equal(isolated,true,"内网网页仍应在隔离沙箱中运行");
  const direct="https://127.0.0.1:"+port+"/data";
  assert.equal((await ph("goto",direct)).url,direct);
  assert.equal((await ph("text","body")).text,"https");
  const status=await ph("status");
  assert.equal(status.fullTrust,true);
  assert.equal(status.headless,true);
  assert.ok(!status.navigation);
});

test("全信任 · IPv4 和 IPv6 请求在内核中归入同一地址空间", {timeout:30000},async t=>{
  const {ph,start,listen}=harness(t,true);
  const api=await listen(http.createServer((req,res)=>res.writeHead(200,{"Access-Control-Allow-Origin":"*"}).end("v6")),"::1");
  const front=await listen(http.createServer((req,res)=>res.writeHead(200,{"Content-Type":"text/html"}).end(
    `<b></b><script>fetch("http://[::1]:${api}/").then(r=>r.text()).then(t=>document.querySelector("b").textContent=t)</script>`)));
  const app=await start(true);
  await ph("open","about:blank");
  // These loopback fixtures would normally report Loopback. Check actual
  // Chromium decisions, not just command line text or a successful response.
  await app.evaluate(({webContents})=>{
    const wc=webContents.getAllWebContents().find(w=>w.getURL()==="about:blank");
    if(!wc.debugger.isAttached())wc.debugger.attach();
    globalThis.addressSpaces=[];
    wc.debugger.on("message",(_,event,params)=>{
      if(event==="Network.responseReceivedExtraInfo")globalThis.addressSpaces.push(params.resourceIPAddressSpace);
    });
    return wc.debugger.sendCommand("Network.enable");
  });
  assert.equal((await ph("open","http://portal.test:"+front+"/")).status,200);
  await ph("wait","--text","v6","--timeout","5000");
  assert.equal((await ph("text","b")).text,"v6");
  const spaces=await app.evaluate(()=>globalThis.addressSpaces);
  assert.ok(spaces.length>=2 && spaces.every(s=>s==="Local"),JSON.stringify(spaces));
});

test("全信任 · 可见窗口与 Agent 共用模式，地址栏标记常驻且不弹证书确认", {skip:!windows,timeout:30000},async t=>{
  const {ph,start,listen}=harness(t,true);
  const port=await listen(https.createServer(certificate().options,(req,res)=>{
    res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"});
    const title=req.url==="/work"?"业务页":"首页";
    res.end("<title>"+title+"</title><strong id='result'>已打开</strong>");
  }));
  const app=await start();
  const opened=await ph("open","https://127.0.0.1:"+port+"/");
  assert.equal(opened.status,200,JSON.stringify(opened).slice(0,420));
  const ui=app.windows().find(w=>w.url().endsWith("shell.html"));
  ui.setDefaultTimeout(5000);
  await ui.waitForSelector("#address #full-trust:visible");
  assert.equal(await ui.innerText("#full-trust"),"内网全信任");
  assert.equal(await ui.isVisible("#cert-review"),false);
  const target="https://portal.test:"+port+"/work";
  await ui.fill("#url",target);
  await ui.press("#url","Enter");
  await ui.waitForFunction(()=>document.querySelector(".tab:not(.loading)")?.innerText.includes("业务页"));
  const status=await ph("status");
  assert.equal(status.fullTrust,true);
  assert.equal(status.url,target);
  assert.equal((await ph("text","#result")).text,"已打开");
  assert.equal(await ui.isVisible("#full-trust"),true);
  assert.equal(await ui.locator("#cert-review:visible, #pinned:visible, #nav-error:visible").count(),0);
});
