/**
 * frame 路由的单元测试（不需要浏览器）。
 *
 * 动作层要把 "@f2:e7" 翻译成"去第 2 个子 frame 里找 e7"。
 * 这段翻译逻辑是纯函数，先把它测出来，再接到 session.mjs。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { frameIndex, frameSelector, isFrameRef } from "../src/snapshot.mjs";
import { childFrameList } from "../src/session.mjs";

test("isFrameRef：带 f 前缀的 ref 才算跨 frame 目标", () => {
  assert.equal(isFrameRef("@f2:e7"), true);
  assert.equal(isFrameRef("@f2:f1:e7"), true);
  assert.equal(isFrameRef("@e7"), false);
  assert.equal(isFrameRef("button.submit"), false);
});

test("frameIndex：f1 是第一个子 frame（1 基编号 → 0 基下标）", () => {
  assert.equal(frameIndex("f1"), 0);
  assert.equal(frameIndex("f2"), 1);
});

test("frameIndex：多层前缀只取第一段（后面的由下一层递归处理）", () => {
  assert.equal(frameIndex("f2:f1"), 1);
});

test("frameSelector：@f2:e7 翻译成 data-ph-ref 选择器", () => {
  assert.equal(frameSelector("@f2:e7"), '[data-ph-ref="e7"]');
});

test("frameSelector：裸 ref 也翻译", () => {
  assert.equal(frameSelector("@e7"), '[data-ph-ref="e7"]');
});

test("frameSelector：普通选择器原样返回", () => {
  assert.equal(frameSelector("button.submit"), "button.submit");
});

test("childFrameList：Page.frames() 含 mainFrame 时把自身剔掉", () => {
  // Electron 引擎的 ElPage 没有 frames()，但 Playwright Page 有；
  // 这段纯逻辑保证两种情况下"子 frame 列表"都不含主文档自身。
  var main = { name: "main" };
  var sub1 = { name: "sub1" };
  var sub2 = { name: "sub2" };
  var fakePage = {
    mainFrame: function () { return main; },
    frames: function () { return [main, sub1, sub2]; },
  };
  var list = childFrameList(fakePage);
  assert.deepEqual(list.map((f) => f.name), ["sub1", "sub2"]);
});

test("childFrameList：数组本身就只含子 frame 时原样保留", () => {
  var main = { name: "main" };
  var sub1 = { name: "sub1" };
  var fakePage = {
    mainFrame: function () { return main; },
    frames: function () { return [sub1]; },
  };
  var list = childFrameList(fakePage);
  assert.deepEqual(list.map((f) => f.name), ["sub1"]);
});

test("childFrameList：没有 frames() 时返回空数组，不抛", () => {
  assert.deepEqual(childFrameList({}), []);
  assert.deepEqual(childFrameList(null), []);
});
