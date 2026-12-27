/**
 * Electron 宿主入口。
 *
 * 这个进程同时是三样东西：
 *   1. 浏览器（它自己就是 Chromium，窗口在这里）
 *   2. 守护进程（src/daemon.mjs 的 HTTP 端点在它里面跑）
 *   3. 登录态的所有者（profile 目录归它管）
 *
 * 用 electron 跑：  electron host/main.mjs --profile default
 * CLI 会替你拉起来，一般不用手敲。
 */
import path from "node:path";
// electron 的 ESM 入口导出不全（BrowserWindow 这类拿不到命名导出），
// 只能默认导入整个模块对象再解构。
import electronMain from "electron/main";
const { app, BrowserWindow } = electronMain;
import { dirs, ensureDir, safeName, shouldQuitHost } from "../src/util.mjs";
import { fullTrust } from "../src/network-mode.mjs";

/* --------------------------------------------------------------- 参数 */

// Electron 的 argv 里第 1 个是应用路径，不是开关；直接从 1 开始找 --xxx
const argv = process.argv.slice(1);
function flag(name, fallback) {
  var i = argv.indexOf("--" + name);
  return i === -1 ? fallback : argv[i + 1] !== undefined && !String(argv[i + 1]).startsWith("--") ? argv[i + 1] : true;
}

const profile = safeName(flag("profile", "default"));
const headless = !!flag("headless", false);

/* --------------------------------------------------------------- 启动前 */

// 数据根按 profile 隔离：每个 profile 一套 cookie、缓存、localStorage。
// 删掉这个目录 = 彻底退出那个身份的登录，互不影响。
const userData = path.join(ensureDir(dirs.profile(profile)), "electron");
app.setPath("userData", userData);
app.setAppUserModelId("com.pagehand.host");

// 老显卡/远程桌面/内网虚拟机上 GPU 进程偶发崩溃会让窗口白屏。
// 默认关掉硬件加速换稳定（软解一样能看视频）；要开就设 PH_GPU=1。
if (process.env.PH_GPU !== "1") app.disableHardwareAcceleration();

app.commandLine.appendSwitch("lang", "zh-CN");
// Some isolated networks route public-numbered addresses to internal VMs.
// Classify both ends of every connection in this host as the same address
// space. DNS, routing, the system proxy and same-origin checks are unchanged.
const disabledFeatures = ["Translate","MediaRouter"];
if (fullTrust) {
  // Chromium requires URL-format brackets around an IPv6 CIDR's address.
  app.commandLine.appendSwitch("ip-address-space-overrides","0.0.0.0/0=local,[::]/0=local");
  disabledFeatures.push("AutoupgradeMixedContent");
}
app.commandLine.appendSwitch("disable-features", disabledFeatures.join(","));

// Electron 会对"没有 CSP"的页面每页打一条安全警告。我们本来就是拿它当通用浏览器
// 跑任意站点，这条警告必然出现、且会混进 ph console 的输出里干扰判断，关掉。
process.env.ELECTRON_DISABLE_SECURITY_WARNINGS = "true";

// 去掉 UA 里的 Electron 标记：不少站点见到它会走降级分支或直接拒绝登录。
// 这不是伪装，内核本来就是 Chromium；留着只会让站点误判。
app.userAgentFallback = String(app.userAgentFallback || "").replace(/\sElectron\/[\d.]+/i, "");

/* --------------------------------------------------------------- 单实例 */
// 锁跟着 userData 走，所以是按 profile 隔离的：同一个 profile 只有一个宿主。
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // 已经有一个宿主在跑，CLI 会连上它；这个进程安静退出，不要抢窗口
  app.exit(0);
} else {
  app.on("second-instance", function () {
    // 第二次 `ph start` 不该开新窗口，聚焦已有窗口就行
    var wins = BrowserWindow.getAllWindows();
    if (wins.length) {
      var w = wins[0];
      if (w.isMinimized()) w.restore();
      w.focus();
    }
  });

  boot().catch(function (error) {
    try {
      console.error("[pagehand] 宿主启动失败：" + (error && error.stack ? error.stack : error));
    } catch {}
    app.exit(1);
  });
}

async function boot() {
  await app.whenReady();

  // 把参数整理成守护进程认识的样子（它的 slice(2) 要拿到 --profile）
  var clean = [process.execPath, "pagehand-daemon", "--profile", profile];
  if (headless) clean.push("--headless");
  process.argv = clean;

  // daemon.mjs 是自执行脚本：import 就会 listen、写 daemon.json、上报端口
  const daemon = await import("../src/daemon.mjs");

  // 窗口全关有两种原因，必须分开处理：
  //   1. 用户关闭窗口或最后一个标签、CLI 显式退出——真的退出宿主；
  //   2. 渲染进程崩溃、窗口被外部关掉——daemon 必须继续活着。
  //
  // 以前这里无条件 app.quit()，而 daemon 与浏览器同进程，于是渲染进程一次崩溃
  // （exitCode 5，日志里抓到过）就把整个服务带走，还把崩溃瞬间刚建的新窗陪葬，
  // 表现为"程序自动消失"+"冷启动首条 open 失败"。常驻是刻意设计，登录态和
  // HTTP 端点都在这个进程里，不能让一次崩溃毁掉。
  //
  // 无论哪种原因都先存 cookie；不退出时，下一条命令会走 ensureContext 自愈重建。
  app.on("window-all-closed", async function () {
    if (shouldQuitHost({ explicit: !!app.__phExplicitQuit })) {
      // Use the same bounded shutdown as CLI stop. Never recreate a window
      // during cookie persistence, even if another command arrives.
      daemon.shutdown();
    } else {
      await saveCookiesQuietly();
      try {
        console.log("[pagehand] 窗口意外全部关闭（可能是渲染进程崩溃），daemon 保持常驻，下一条命令会重建窗口");
      } catch {}
    }
  });

  app.on("before-quit", function () {
    // 同步路径也兜一次；这里不能 await，只能靠 closeBrowser/stop 时已经写过
    if (!app.__phSaved) saveCookiesQuietly();
  });
}

async function saveCookiesQuietly() {
  try {
    var mod = await import("../src/engine-electron.mjs");
    var n = await mod.saveSessionCookies(profile);
    app.__phSaved = true;
    if (n) console.log("[pagehand] 已保存 " + n + " 条会话 cookie 到 " + userData);
  } catch (error) {
    console.error("[pagehand] 保存会话 cookie 失败：" + (error && error.message));
  }
}
