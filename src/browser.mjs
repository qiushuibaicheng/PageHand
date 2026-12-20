/**
 * 引擎选择器。
 *
 * 同一个 ph，两种内核：
 *   - electron（默认）：Electron 自带 Chromium，独立 profile，不监听调试端口
 *   - edge：起本机 Edge + CDP 端口（想继承你日常浏览器的登录态时才用）
 *
 * 判断依据是"谁在跑"：宿主进程本身是 Electron 就是 electron 引擎；
 * 否则（node 起的守护进程）走 edge。
 * CLI 侧决定拉哪个宿主，见 src/client.mjs。
 */
import * as session from "./session.mjs";

var engine = process.versions.electron
  ? await import("./engine-electron.mjs")
  : await import("./engine-edge.mjs");

session.useEngine(engine);

export * from "./session.mjs";

export const ENGINE_NAME = engine.name;
