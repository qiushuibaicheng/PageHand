import { test } from "node:test";
import assert from "node:assert/strict";
import { classWeight, composeSelector, scoreCandidate, bestSelector, sameIntent, toSelector, stateIn } from "../src/selector.mjs";
import { classify, isPasswordField } from "../src/guard.mjs";
import { ruleFor, isLoginUrl, judgeByCookies, looksLikeLoginWall } from "../src/sites.mjs";
import { parse, buildArgs } from "../src/args.mjs";
import { shouldQuitHost } from "../src/util.mjs";

/* ------------------------------------------- 窗口全关 ≠ 退出 daemon（稳定性） */

test("窗口意外全关（渲染进程崩溃）不该退出 daemon", function () {
  // daemon 与浏览器同进程，崩溃导致的全关若退出，一次 exitCode 5 就带走整个服务，
  // 还把崩溃瞬间刚建的新窗陪葬 —— 就是日志里抓到的"程序自动消失"。
  assert.equal(shouldQuitHost({ explicit: false }), false);
  assert.equal(shouldQuitHost({}), false);
  assert.equal(shouldQuitHost(null), false);
});

test("只有显式退出意图（close-browser / stop）才让宿主退出", function () {
  assert.equal(shouldQuitHost({ explicit: true }), true);
});

/* ------------------------------------------------------------------ 选择器 */

test("组件类名是锚点，布局词根才该丢", function () {
  // row-toggle 含 row，但不能因为含 row 就被当布局名丢掉
  assert.equal(classWeight("row-toggle"), 20);
  assert.equal(classWeight("video-like"), 20);
  assert.equal(classWeight("btn-primary"), 20);
  // 纯布局 / 布局占多数 → 负分
  assert.equal(classWeight("text"), -26);
  assert.equal(classWeight("toolbar-left-item"), -26);
  assert.equal(classWeight("video-toolbar-left-item"), -20);
  // 状态类名
  assert.equal(classWeight("on"), 34);
  assert.equal(classWeight("active"), 34);
  // 带哈希的类名不可靠
  assert.ok(classWeight("css-1a2b3c") < 0);
});

test("B 站那个真实坑：.video-like.on 不能被拼成 .video-like.video-toolbar-left-item", function () {
  var el = {
    tag: "div",
    classes: ["video-like", "video-toolbar-left-item", "on"],
    attrs: {},
    text: "点赞",
  };
  assert.equal(composeSelector(el), "div.video-like.on");
});

test("row-toggle 的拼装：锚点在前，状态在后", function () {
  assert.equal(composeSelector({ tag: "button", classes: ["row-toggle", "on"], attrs: {} }), "button.row-toggle.on");
  assert.equal(composeSelector({ tag: "button", classes: ["row-toggle"], attrs: {} }), "button.row-toggle");
});

test("有 id 或语义属性时优先它们", function () {
  assert.equal(composeSelector({ tag: "div", id: "app", classes: ["x"], attrs: {} }), "#app");
  assert.equal(composeSelector({ tag: "button", classes: [], attrs: { "data-testid": "submit" } }), 'button[data-testid="submit"]');
  assert.equal(composeSelector({ tag: "input", classes: [], attrs: { name: "kw" } }), 'input[name="kw"]');
});

test("全无可用线索时退回 :has-text", function () {
  assert.equal(composeSelector({ tag: "span", classes: ["text"], attrs: {}, text: "提交" }), 'span:has-text("提交")');
});

test("sameIntent 认为 .row-toggle.liked 与 button.row-toggle.on 同源", function () {
  assert.equal(sameIntent(".row-toggle.liked", "button.row-toggle.on"), true);
  assert.equal(sameIntent(".video-like.liked", "div.video-like.on"), true);
  assert.equal(sameIntent("#kw", "input[name=kw]"), false);
});

test("同一个选择器命中几个时要能报出来", function () {
  var cands = [
    { tag: "button", classes: ["row-toggle"], attrs: {}, text: "展开" },
    { tag: "button", classes: ["row-toggle"], attrs: {}, text: "展开" },
    { tag: "button", classes: ["row-toggle", "on"], attrs: {}, text: "收起" },
  ];
  var best = bestSelector(cands);
  assert.equal(best.selector, "button.row-toggle.on");
  assert.equal(best.state, "on");
  assert.equal(best.matches, 1);
  assert.ok(scoreCandidate(cands[2]) > scoreCandidate(cands[0]));
});

test("@e7 会变成属性选择器，别的原样透传", function () {
  assert.equal(toSelector("@e7"), '[data-ph-ref="e7"]');
  assert.equal(toSelector("@E12"), '[data-ph-ref="e12"]');
  assert.equal(toSelector("#kw"), "#kw");
  assert.equal(toSelector("text=登录"), "text=登录");
});

test("stateIn 只认状态类名", function () {
  assert.equal(stateIn("button.row-toggle.on"), "on");
  assert.equal(stateIn("button.row-toggle"), "");
  assert.equal(stateIn("#main"), "");
});

/* -------------------------------------------------------------------- 护栏 */

test("危险动作按可读名字判，不按选择器猜", function () {
  assert.equal(classify({ name: "删除全部" }).kind, "delete");
  assert.equal(classify({ name: "确认支付" }).kind, "pay");
  assert.equal(classify({ name: "退出登录" }).kind, "account");
  assert.equal(classify({ name: "展开" }), null);
  assert.equal(classify({ name: "搜索" }), null);
  assert.equal(classify({}), null);
});

test("密码框识别", function () {
  assert.equal(isPasswordField({ type: "password" }), true);
  assert.equal(isPasswordField({ role: "password" }), true);
  assert.equal(isPasswordField({ type: "text" }), false);
  assert.equal(isPasswordField(null), false);
});

/* -------------------------------------------------------------------- 站点 */

test("站点规则按后缀匹配", function () {
  assert.equal(ruleFor("https://passport.bilibili.com/login").id, "bilibili");
  assert.equal(ruleFor("https://www.bilibili.com/video/BV1").id, "bilibili");
  assert.equal(ruleFor("https://github.com/a/b").id, "github");
  assert.equal(ruleFor("https://example.com"), null);
  assert.equal(ruleFor("不是网址"), null);
});

test("登录页判据：有专用规则时不用通用特征误伤", function () {
  var bb = ruleFor("https://www.bilibili.com");
  assert.equal(isLoginUrl("https://passport.bilibili.com/login", bb), true);
  assert.equal(isLoginUrl("https://www.bilibili.com/video/BV1", bb), false);
  // 没有专用规则的站，走通用特征
  assert.equal(isLoginUrl("https://intranet.corp.com/sso/login?redirect=x", null), true);
  assert.equal(isLoginUrl("https://intranet.corp.com/login-history", null), true);
  assert.equal(isLoginUrl("https://intranet.corp.com/dashboard", null), false);
});

test("登录态只看 cookie 名，不看值", function () {
  var bb = ruleFor("https://www.bilibili.com");
  assert.equal(judgeByCookies(bb, [{ name: "DedeUserID", value: "机密" }]), true);
  assert.equal(judgeByCookies(bb, [{ name: "buvid3" }]), false);
  assert.equal(judgeByCookies(null, [{ name: "DedeUserID" }]), null);
  assert.equal(judgeByCookies({ cookies: [] }, []), null);
});

test("登录墙：有密码框且几乎没有别的可点东西", function () {
  assert.equal(looksLikeLoginWall({ elements: [{ role: "password" }, { role: "button", name: "登录" }] }), true);
  assert.equal(
    looksLikeLoginWall({
      elements: [
        { role: "password" },
        ...Array.from({ length: 12 }, function (_, i) {
          return { role: "link", name: "功能" + i };
        }),
      ],
    }),
    false
  );
  assert.equal(looksLikeLoginWall({ elements: [{ role: "button", name: "搜索" }] }), false);
});

/* ------------------------------------------------------------------ 命令行 */

test("位置参数：open 吃 url", function () {
  var p = parse(["open", "https://a.com", "--new"]);
  assert.deepEqual(buildArgs("open", p), { url: "https://a.com", newTab: true });
});

test("fill 的第二段文字把剩下的词都收进来，不用逐段加引号", function () {
  var p = parse(["fill", "@e3", "张三", "的", "工单"]);
  assert.deepEqual(buildArgs("fill", p), { target: "@e3", text: "张三 的 工单" });
});

test("全局选项不进 args", function () {
  var p = parse(["snap", "--limit", "30", "--no-text", "--profile", "work", "--compact"]);
  assert.deepEqual(buildArgs("snap", p), { limit: 30, text: false });
  assert.equal(p.flags.profile, "work");
  assert.equal(p.flags.compact, true);
});

test("参数写错给的是人话", function () {
  assert.throws(function () {
    parse(["open", "https://a.com", "--不存在的选项"]);
  }, /不认识的选项/);
  assert.throws(function () {
    parse(["click", "--limit"]);
  }, /需要一个值/);
  assert.throws(function () {
    var p = parse(["click", "@e3", "多余"]);
    buildArgs("click", p);
  }, /多出来的参数/);
});

test("diag 收一个可选的目标：给了就诊断它，不给就看当前页", function () {
  assert.deepEqual(buildArgs("diag", parse(["diag", "#nope"])), { target: "#nope" });
  assert.deepEqual(buildArgs("diag", parse(["diag"])), {});
});

/* ------------------------------------------------- 首屏残废时的自愈（open 重试） */

/** 造一个够用的假会话：不碰 Electron，只验证 doOpen 的重试决策 */
function fakeSession(pages) {
  const s = {
    cfg: { timeout: 15000 },
    engine: {
      alive: async () => true,
      recover: async (ss, old) => {
        old.dispose();
        const fresh = makePage("recovered");
        fresh.current = "about:blank";
        ss.pages.set("tmp", { id: "tmp", page: fresh, buf: { console: [], failed: [] } });
        ss.pages.delete("tmp");
        return fresh;
      },
    },
    context: { newPage: async () => makePage("new") },
    pages: new Map(),
    active: null,
    seq: 0,
  };
  (pages || []).forEach((p) => s.pages.set(p.id, { id: p.id, page: p, buf: { console: [], failed: [] } }));
  if (pages && pages.length) s.active = pages[0].id;
  return s;
}

function makePage(mode) {
  const p = {
    mode,
    current: "",
    closed: false,
    attempts: [],
    isClosed() {
      return this.closed;
    },
    isUsable() {
      return !this.closed;
    },
    url() {
      return this.current;
    },
    async title() {
      return "t";
    },
    setDefaultTimeout() {},
    on() {},
    async dispose() {
      this.closed = true;
    },
    async goto(url) {
      this.attempts.push(url);
      if (this.mode === "broken") {
        // 真实现场：loadURL 立刻 ERR_FAILED，地址还是空的（窗口再也不会画）
        throw new Error("ERR_FAILED (-2) loading '" + url + "'");
      }
      this.current = url;
      return { status: () => 200 };
    },
  };
  return p;
}

test("首屏就 ERR_FAILED 的窗口：换一个重建后重试，并标记 recovered", async function () {
  const { doOpen } = await import("../src/session.mjs");
  const broken = makePage("broken");
  const s = fakeSession([broken]);
  const out = await doOpen(s, "https://a.example/");
  assert.equal(out.status, 200);
  assert.equal(out.url, "https://a.example/");
  assert.equal(out.recovered, true, "重建过就要在结果里说清楚");
  assert.equal(broken.closed, true, "残废的窗口要销毁，不能留在桌面上当白壳");
  assert.deepEqual(broken.attempts, ["https://a.example/"], "先试过一次才重建");
});

test("渲染进程崩溃连击：有限次重建后能自愈（不强杀就放弃）", async function () {
  // 真机强杀 renderer 时观察到 wc=2/3/4 连着崩；一次就放弃会让偶发连击
  // 变成用户可见的 open 失败（表现为"ERR_FAILED，重启才愈"）。
  const { doOpen } = await import("../src/session.mjs");
  const s = fakeSession([makePage("broken")]);
  let recovers = 0;
  s.engine.recover = async (ss, old) => {
    old.dispose();
    recovers++;
    if (recovers <= 2) return makePage("broken"); // 连崩两次
    return makePage("recovered"); // 第三次拿到健康页
  };
  const out = await doOpen(s, "https://a.example/");
  assert.equal(out.status, 200);
  assert.equal(recovers, 3, "要重建 3 次才扛住连击");
  assert.equal(out.recovered, true);
});

test("崩溃连击超过上限就放弃，不会无限重建", async function () {
  const { doOpen } = await import("../src/session.mjs");
  const s = fakeSession([makePage("broken")]);
  let recovers = 0;
  s.engine.recover = async (ss, old) => {
    old.dispose();
    recovers++;
    return makePage("broken"); // 一直崩
  };
  await assert.rejects(() => doOpen(s, "https://a.example/"), /ERR_FAILED/);
  assert.equal(recovers, 3, "最多重建 3 次就停，不能无限循环");
});

test("站点自己的错误页不算残废：不重试，错误照原样抛", async function () {
  const { doOpen } = await import("../src/session.mjs");
  const p = makePage("broken");
  // 落到过地址 = 渲染进程活着，这就是站点/网络问题，重试只会掩盖真相
  p.current = "https://a.example/";
  const s = fakeSession([p]);
  await assert.rejects(() => doOpen(s, "https://a.example/"), /ERR_FAILED/);
  assert.equal(p.closed, false);
});

test("--attach 不给值默认 9222", function () {
  var p = parse(["start", "--attach"]);
  assert.equal(p.flags.attach, "9222");
});
