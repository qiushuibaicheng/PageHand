import { test } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import { execFile } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(HERE, "..", "bin", "ph.mjs");
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), "ph-e2e-"));
const PROFILE = "e2e";
const FIXTURE = fs.readFileSync(path.join(HERE, "fixture.html"));

function sleep(ms) {
  return new Promise(function (r) {
    setTimeout(r, ms);
  });
}

function ph(args) {
  return new Promise(function (resolve) {
    var env = Object.assign({}, process.env, { PH_HOME: HOME });
    execFile(
      process.execPath,
      [BIN].concat(args, ["--profile", PROFILE, "--compact", "--headless"]),
      { env: env, timeout: 120000, windowsHide: true },
      function (err, stdout, stderr) {
        var json = null;
        try {
          json = JSON.parse(stdout);
        } catch {
          json = null;
        }
        resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, json: json, stdout: stdout, stderr: stderr });
      }
    );
  });
}

test("端到端：开页 → 读清单 → 按编号点 → 护栏 → 诊断 → 截图 → 停守护进程会话仍在", async function (t) {
  // 用本地 HTTP 服务而不是 file://，这样 cookie 才真实存在
  var server = http.createServer(function (req, res) {
    if (req.url.indexOf("/fixture.html") === 0) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(FIXTURE);
      return;
    }
    // OAuth 弹窗回归：popup 通过 window.opener.postMessage 把票据传回主窗。
    // deny 掉原生弹窗、自己另开窗口的实现会让 opener 为 null，票据回不来。
    if (req.url.indexOf("/opener-test") === 0) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><meta charset="utf-8"><title>opener main</title>
        <div id="r">waiting</div>
        <script>
          window.__ticket = null;
          addEventListener('message', function (e) {
            if (e.data && e.data.ticket) {
              window.__ticket = e.data.ticket;
              document.getElementById('r').textContent = e.data.ticket;
            }
          });
          function openPopup(){ window.open('/popup-ticket', 'ph_oauth', 'width=600,height=400'); }
        </script>
        <button id="go" onclick="openPopup()">打开授权</button>`);
      return;
    }
    if (req.url.indexOf("/popup-ticket") === 0) {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><meta charset="utf-8"><title>popup</title>
        <script>
          if (window.opener) window.opener.postMessage({ticket:'TICKET-OK'}, '*');
        </script>`);
      return;
    }
    res.writeHead(404).end("no");
  });
  await new Promise(function (r) {
    server.listen(0, "127.0.0.1", r);
  });
  var BASE = "http://127.0.0.1:" + server.address().port + "/fixture.html";

  let closingPid;
  t.after(async function () {
    if (!closingPid) await ph(["stop"]);
    if (closingPid) {
      const end = Date.now()+60000;
      while (Date.now()<end) {
        try { process.kill(closingPid,0); } catch { break; }
        await sleep(120);
      }
    }
    await new Promise(function (r) {
      server.close(r);
    });
    if (path.dirname(HOME) === path.resolve(os.tmpdir()) && path.basename(HOME).startsWith("ph-e2e-")) {
      fs.rmSync(HOME, { recursive: true, force: true, maxRetries: 10, retryDelay: 160 });
    }
  });

  await t.test("守护进程能起来，报出端口与 profile 目录", async function () {
    var r = await ph(["start", "--headless"]);
    assert.equal(r.code, 0);
    assert.ok(r.json && r.json.port > 0, "要有端口");
    assert.ok(fs.existsSync(path.join(HOME, "runtime", PROFILE, "daemon.json")), "要写状态文件");
  });

  await t.test("新宿主上直接 snap（不先 open）不该卡住", async function () {
    // 建窗口时如果没落文档，注入会一直等一个不存在的渲染上下文，直到 15s 超时。
    // 而 snap 恰恰是"我现在有什么"的入口，卡在这里最伤。
    var r = await ph(["snap"]);
    assert.equal(r.code, 0, r.stdout);
    assert.equal(r.json.url, "about:blank");
    assert.equal(r.json.count, 0);
  });

  await t.test("打开页面，浏览器是自己拉起来的（mode=own）", async function () {
    var r = await ph(["open", BASE]);
    assert.equal(r.code, 0, r.stdout);
    assert.equal(r.json.status, 200);
    var st = await ph(["status"]);
    assert.equal(st.json.mode, "own", "要自己管浏览器进程，才能让登录态活过宿主重启");
    if (st.json.engine === "electron") {
      // Electron 里没有"另一个浏览器进程"，也没有调试端口：宿主本身就是浏览器
      assert.equal(st.json.browserProcess.engine, "electron");
      assert.ok(st.json.browserProcess.pid > 0, "宿主要有 pid");
      assert.equal(st.json.browserProcess.port, undefined, "Electron 不监听调试端口");
    } else {
      assert.ok(st.json.browserProcess && st.json.browserProcess.port > 0, "要记录浏览器调试端口");
    }
  });

  var snapRefs = {};
  await t.test("snap 把页面读成可点清单，元素带编号与角色", async function () {
    var r = await ph(["snap", "--limit", "30"]);
    assert.equal(r.code, 0, r.stdout);
    var list = r.json.elements;
    assert.ok(list.length >= 8, "至少 8 个可交互元素");
    var expand = list.filter(function (e) {
      return e.name === "展开";
    });
    assert.equal(expand.length, 3, "三个展开按钮各自独立");
    assert.equal(new Set(expand.map((e) => e.ref)).size, 3, "编号不能重复");
    list.forEach(function (e) {
      assert.ok(e.role, "每个元素都要有角色");
      snapRefs[e.name + ":" + e.ref] = e.ref;
    });
    assert.match(r.json.text, /登录接口 502/, "文字摘要要能读到内容");
  });

  await t.test("按编号点一下，状态真的变了", async function () {
    var ref = Object.keys(snapRefs).find(function (k) {
      return k.startsWith("展开:");
    });
    var r = await ph(["click", "@" + ref.split(":")[1]]);
    assert.equal(r.code, 0, r.stdout);
    var c = await ph(["count", ".row.open"]);
    assert.equal(c.json.count, 1, "展开后应有 1 行详情");
    var txt = await ph(["text", "@" + ref.split(":")[1]]);
    assert.equal(txt.json.text, "收起", "按钮文字应变成收起");
  });

  await t.test("点危险按钮会被拦下，退出码 3", async function () {
    var r = await ph(["click", "text=删除全部"]);
    assert.equal(r.code, 3, r.stdout);
    assert.equal(r.json.error, "needs-confirm");
    assert.match(r.json.message, /不可逆/);
  });

  await t.test("密码框拒绝代填，退出码 4，且值确实没写进去", async function () {
    await ph(["eval", "document.getElementById('mask').classList.add('open'); return 1"]);
    var r = await ph(["fill", "#pwd", "hunter2"]);
    assert.equal(r.code, 4, r.stdout);
    assert.equal(r.json.error, "password-field");
    assert.equal(r.json.needUser, true);
    var val = await ph(["eval", "document.getElementById('pwd').value"]);
    assert.equal(val.json.value, "", "口令绝不能被写进去");
  });

  await t.test("填看不见的控件会被拦下，并指出页面上能填的那几个", async function () {
    var r = await ph(["fill", "#ghost", "白写"]);
    assert.notEqual(r.code, 0, "写着看不见的控件必须报错：" + r.stdout);
    assert.match(r.json.message, /看不见/, "要说清是看不见，不是找不到");
    assert.ok(r.json.diag, "要带现场");
    assert.ok((r.json.diag.inputs || []).length >= 1, "要列出真正能填的输入框：" + r.stdout);
    assert.match(r.json.next, /@e/, "下一步要给出可点的编号：" + r.stdout);

    // 确知自己要写的就是那个隐藏控件时，--force 放行
    var forced = await ph(["fill", "#ghost", "白写", "--force"]);
    assert.equal(forced.code, 0, forced.stdout);
    var val = await ph(["eval", "document.getElementById('ghost').value"]);
    assert.equal(val.json.value, "白写");
  });

  await t.test("目标不存在时给出现场诊断和建议选择器", async function () {
    var r = await ph(["click", ".row-toggle.liked"]);
    assert.equal(r.code, 1, r.stdout);
    assert.equal(r.json.error, "not-found");
    assert.ok(r.json.diag, "要带现场");
    assert.ok(r.json.diag.suggest.selector.indexOf("row-toggle") !== -1, "建议里要保留组件类名");
    assert.ok(r.json.next, "要告诉下一步怎么办");
    assert.ok(r.json.diag.similar.length >= 1, "要列出相近元素");
  });

  await t.test("按文字找人", async function () {
    var r = await ph(["find", "展开"]);
    assert.equal(r.code, 0, r.stdout);
    assert.equal(r.json.total, 2, "另外两个还是展开");
    assert.ok(r.json.matches[0].ref);
  });

  await t.test("页面弹 alert 不会冻住渲染进程，弹窗内容进诊断", async function () {
    var st = await ph(["status"]);
    var a = await ph(["eval", "window.alert('会话已过期，请重新登录'); return 1"]);
    assert.equal(a.code, 0, "alert 必须立刻返回：" + a.stdout);
    var alive = await ph(["eval", "document.title"]);
    assert.equal(alive.code, 0, "alert 之后页面必须还能用");

    if (st.json.engine !== "electron") return; // 弹窗记录只有 electron 引擎做（页面内拦截）
    var d = await ph(["diag", "#nope"]);
    assert.equal(d.code, 0, d.stdout);
    assert.ok(
      (d.json.dialogs || []).some(function (x) {
        return x.text.indexOf("会话已过期") !== -1;
      }),
      "弹窗内容要记下来：" + d.stdout
    );
    assert.match(d.json.hint, /弹过/, "提示里要先说弹窗，而不是猜选择器");
  });

  await t.test("run 等到异步结果，保留各步独立的返回值", async () => {
    const blocked = await ph(["run","click","#do-search","::","tab"]);
    assert.equal(blocked.json.error,"blocked",blocked.stdout);
    const dismiss = await ph(["click","#cancel"]);
    assert.equal(dismiss.code,0,dismiss.stdout);
    const set = await ph(["eval", "document.querySelector('#do-search').onclick=()=>setTimeout(search,85); return true"]);
    assert.equal(set.code,0,set.stdout);
    const r = await ph(["run","fill","#kw","工单七","::","click","#do-search","::","wait","--text","已按「工单七」搜索","--timeout","1500","::","snap","--limit","12"]);
    assert.equal(r.code,0,r.stdout);
    assert.equal(r.json.results.length,4);
    assert.match(r.json.results[3].text,/已按「工单七」搜索/);
  });

  await t.test("run 碰到保护操作或错误立即停下，前面的结果可读，后续步骤未执行", async () => {
    const r = await ph(["run","fill","#kw","之前","::","click","text=删除全部","::","fill","#kw","之后"]);
    assert.equal(r.code,3,r.stdout);
    assert.equal(r.json.failedStep,2);
    assert.equal(r.json.results.length,1);
    const blocked = await ph(["run","fill","#pwd","test","::","tab"]);
    assert.equal(blocked.code,4,blocked.stdout);
    const missing = await ph(["run","click","#missing","::","fill","#kw","之后"]);
    assert.equal(missing.code,1,missing.stdout);
    assert.equal(missing.json.failedStep,1);
    assert.equal((await ph(["eval","document.querySelector('#kw').value"])).json.value,"之前");
  });

  await t.test("新标签、切换与关闭都保持一份页表", async () => {
    const id = (await ph(["pages"])).json.active;
    const r = await ph(["run","open",BASE+"?second","--new","::","pages","::","use",id,"::","pages"]);
    assert.equal(r.code,0,r.stdout);
    const [opened, before, ,after] = r.json.results;
    assert.notEqual(opened.pageId,id);
    assert.equal(before.active,opened.pageId);
    assert.equal(after.active,id);
    assert.equal(after.pages.length,2);
    const c = await ph(["run","close-page",opened.pageId,"::","tab","::","close-page","::","pages"]);
    assert.equal(c.code,0,c.stdout);
    assert.equal(c.json.results[3].active,id);
    assert.equal(c.json.results[3].pages.length,1);
  });

  await t.test("截图返回真实文件", async function () {
    var r = await ph(["shot", "--out", "e2e.png"]);
    assert.equal(r.code, 0, r.stdout);
    assert.equal(fs.existsSync(r.json.path), true);
    assert.ok(fs.statSync(r.json.path).size > 5000, "不能是空图");
  });

  await t.test("会话 cookie 活过宿主退出（electron）/ 活过守护进程重启（edge）", async function () {
    var set = await ph(["eval", "document.cookie='ph_session_probe=1; path=/'; 1"]);
    assert.equal(set.code, 0, set.stdout);

    var st = await ph(["status"]);
    var isElectron = st.json.engine === "electron";

    var stopped = await ph(["stop"]);
    assert.equal(stopped.code, 0);
    assert.equal(fs.existsSync(path.join(HOME, "runtime", PROFILE, "daemon.json")), false, "状态文件要清掉");

    if (isElectron) {
      // Electron：宿主就是浏览器，stop 会退进程。登录态靠"退出前把会话 cookie 抄到磁盘"活下来。
      var cf = path.join(HOME, "profiles", PROFILE, "electron", st.json.fullTrust?"intranet-cookies.json":"session-cookies.json");
      assert.equal(fs.existsSync(cf), true, "会话 cookie 必须落盘");
      var saved = JSON.parse(fs.readFileSync(cf, "utf8"));
      assert.ok(
        saved.cookies.some(function (c) {
          return c.name === "ph_session_probe";
        }),
        "落盘里要真的包含那个会话 cookie"
      );

      var back = await ph(["start", "--headless"]);
      assert.equal(back.code, 0);
      await ph(["open", BASE]);
      var cookie = await ph(["eval", "document.cookie.indexOf('ph_session_probe=1') !== -1"]);
      assert.equal(cookie.json.value, true, "重开宿主后会话 cookie 必须回来");
      return;
    }

    var bf = path.join(HOME, "runtime", PROFILE, "browser.json");
    assert.equal(fs.existsSync(bf), true, "浏览器进程的记录要留着");
    var pid = JSON.parse(fs.readFileSync(bf, "utf8")).pid;
    assert.doesNotThrow(function () {
      process.kill(pid, 0);
    }, "浏览器进程必须还活着——这是登录态没丢的原因");

    var back2 = await ph(["start", "--headless"]);
    assert.equal(back2.code, 0);
    var pages = await ph(["pages"]);
    assert.ok(pages.json.pages.length >= 1, "重连后原来的标签页还在");
    var cookie2 = await ph(["eval", "document.cookie.indexOf('ph_session_probe=1') !== -1"]);
    assert.equal(cookie2.json.value, true, "会话 cookie 必须还在");
  });

  await t.test("弹窗 OAuth 票据能通过 opener 回传主窗", async function () {
    var openerPage = BASE.replace("/fixture.html", "/opener-test");
    var r = await ph(["open", openerPage]);
    assert.equal(r.code, 0, r.stdout);
    var click = await ph(["click", "#go"]);
    assert.equal(click.code, 0, click.stdout);
    assert.equal(click.json.newTab, true, "window.open 必须真的弹出一个窗口");

    // 等弹窗加载并把票据 postMessage 回来
    var ticket = null;
    for (var i = 0; i < 20; i++) {
      await sleep(200);
      var pages = await ph(["pages"]);
      var main = (pages.json.pages || []).find(function (p) {
        return /opener-test/.test(p.url);
      });
      if (!main) continue;
      var ev = await ph(["eval", "window.__ticket", "--page", main.id]);
      if (ev.json && ev.json.value === "TICKET-OK") {
        ticket = ev.json.value;
        break;
      }
    }
    assert.equal(ticket, "TICKET-OK", "主窗必须收到弹窗通过 opener.postMessage 传回的票据");
  });

  // 稳定性回归：窗口全关但没显式退出（渲染进程崩溃也是这个后果）时，
  // daemon 必须活着，下一条命令自愈重建。以前这里无条件 app.quit()，
  // 日志里抓到过两次 exitCode 5 崩溃把整个服务带走 = "程序自动消失"。
  await t.test("窗口意外全关：daemon 存活，下一条命令重建窗口", async function (t) {
    if ((await ph(["status"])).json.engine !== "electron") return t.skip("仅 electron 引擎");

    var before = await ph(["status"]);
    var pidBefore = before.json.pid;

    // 关掉所有页 → 触发 window-all-closed，但没有显式退出意图
    var pages = await ph(["pages"]);
    for (var p of pages.json.pages || []) await ph(["close-page", "--page", p.id]);
    await sleep(400);

    // 关键：不能直接断言 status 成功——CLI 在 daemon 死了会自动重拉新进程，
    // status 照样返回 ok。必须比对 pid：同一个进程才叫"没退出"。
    var alive = await ph(["status"]);
    assert.equal(alive.code, 0, "daemon 应该连得上：" + alive.stdout);
    assert.equal(
      alive.json.pid,
      pidBefore,
      "窗口意外全关后必须是同一个 daemon 进程；pid 变了说明它被 app.quit() 带走又被 CLI 重拉了"
    );

    // 自愈：下一条 open 应该重建窗口并正常导航
    var r = await ph(["open", BASE]);
    assert.equal(r.code, 0, "重建后 open 应成功：" + r.stdout);
    assert.equal(r.json.status, 200);
  });

  await t.test("关浏览器后就真的没了", async function () {
    const host = await ph(["status"]);
    var r = await ph(["close-browser"]);
    assert.equal(r.code, 0, r.stdout);
    closingPid = host.json.pid;
    assert.equal(fs.existsSync(path.join(HOME, "runtime", PROFILE, "browser.json")), false);
  });
});
