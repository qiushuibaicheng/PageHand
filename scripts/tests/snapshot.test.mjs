/**
 * snapshot 层的单元测试（不需要浏览器）。
 *
 * 这里只测"在页面里跑的那段注入代码"能测的部分：折叠、预算、摘要压缩、
 * frame 前缀解析。真正的 iframe / shadow DOM 遍历需要 DOM，放到 e2e.test.mjs。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { parseTarget, splitFolded, budget } from "../src/snapshot.mjs";

test("parseTarget：裸 @e7 视为主文档", () => {
  assert.deepEqual(parseTarget("@e7"), { frame: "", ref: "e7" });
});

test("parseTarget：@f2:e7 解析出 frame 前缀", () => {
  assert.deepEqual(parseTarget("@f2:e7"), { frame: "f2", ref: "e7" });
});

test("parseTarget：三层嵌套 iframe 用 f2:f1:e7", () => {
  assert.deepEqual(parseTarget("@f2:f1:e7"), { frame: "f2:f1", ref: "e7" });
});

test("parseTarget：普通选择器原样返回", () => {
  assert.deepEqual(parseTarget("button.submit"), { frame: "", ref: "button.submit" });
});

test("splitFolded：折叠行能还原成一组 ref", () => {
  var row = { ref: "e9", role: "link", name: "", folded: 12, refs: ["e9", "e10", "e11"] };
  assert.deepEqual(splitFolded(row).map((r) => r.ref), ["e9", "e10", "e11"]);
});

test("budget：估算 token 不高于字符数的一半", () => {
  var out = budget({ elements: [{ ref: "e1", role: "button", name: "提交" }], text: "" });
  assert.ok(out.tokens > 0);
  assert.ok(out.tokens <= out.chars / 2 + 1);
});

test("budget：正文超预算时先压正文，不砍元素", () => {
  var many = [];
  for (var i = 0; i < 40; i++) many.push({ ref: "e" + i, role: "button", name: "按钮" + i });
  // 预算 500：40 个按钮约 200 token，正文 2000 token —— 只压正文就够，不该动元素
  var out = budget({ elements: many, text: "这是一段很长的正文。".repeat(200) }, { maxTokens: 500 });
  assert.equal(out.trimmed, true);
  assert.equal(out.elements.length, 40, "元素不该因为正文太长被砍");
  assert.ok(out.text.length < 600, "正文应被压成摘要，实际长度 " + out.text.length);
  assert.ok(out.tokens <= 500, "压缩后仍超预算：" + out.tokens);
});
