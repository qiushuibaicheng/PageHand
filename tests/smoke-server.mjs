/**
 * 冒烟用的本地站点：有表单、有按钮、会写 cookie。
 * 只给人工验证用，不进 npm test。
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = fs.readFileSync(path.join(HERE, "fixture.html"), "utf8");
const PORT = Number(process.argv[2] || 8791);

const server = http.createServer(function (req, res) {
  if (req.url === "/set-cookie") {
    res.writeHead(302, {
      "set-cookie": "ph_smoke=kept; Path=/; Max-Age=86400; HttpOnly",
      location: "/",
    });
    res.end();
    return;
  }
  // 会话型 cookie：没有 Max-Age / Expires，浏览器一退就丢——正是要验证的那类
  if (req.url === "/set-session") {
    res.writeHead(302, { "set-cookie": "SESSID=sess-abc123; Path=/", location: "/" });
    res.end();
    return;
  }
  // 弹窗 opener 验证：主窗开 popup，popup 通过 opener.postMessage 把票据传回。
  // OAuth/SSO 登录就是这套机制，opener 若为 null 票据就传不回、主窗卡在登录页。
  if (req.url === "/opener-test") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset="utf-8"><title>opener main</title>
      <div id="r">waiting</div>
      <script>
        window.__ticket = null;
        addEventListener('message', function (e) {
          if (e.data && e.data.ticket) { window.__ticket = e.data.ticket; document.getElementById('r').textContent = e.data.ticket; }
        });
        function openPopup(){ window.open('/popup-ticket', 'ph_oauth', 'width=600,height=400'); }
      </script>
      <button onclick="openPopup()">打开授权</button>`);
    return;
  }
  if (req.url === "/popup-ticket") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><meta charset="utf-8"><title>popup</title>
      <div id="s">opener=<span id="o"></span></div>
      <script>
        document.getElementById('o').textContent = window.opener ? 'YES' : 'NULL';
        if (window.opener) window.opener.postMessage({ticket:'TICKET-OK'}, '*');
      </script>`);
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(FIXTURE);
});

server.listen(PORT, "127.0.0.1", function () {
  process.stdout.write("smoke server on http://127.0.0.1:" + PORT + "/\n");
});
