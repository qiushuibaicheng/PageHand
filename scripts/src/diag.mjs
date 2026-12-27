/**
 * 现场诊断：一条动作失败之后，回答三个问题——
 *   我现在在哪个页面？我要点的东西长什么样（真实存在的那几个）？选择器应该改成什么？
 *
 * 这是上一版动作库最值钱的部分，从"报错就死"变成"报错带修法"。
 */
import { snapshot } from "./snapshot.mjs";
import { bestSelector, sameIntent, stateIn } from "./selector.mjs";
import { ruleFor, isLoginUrl, looksLikeLoginWall } from "./sites.mjs";

export async function diagnose(page, opts) {
  var o = opts || {};
  var snap = null;
  try {
    snap = await snapshot(page, { limit: 220, textLimit: 0 });
  } catch {
    return { ok: false, error: "page-unavailable", url: "", title: "" };
  }

  var want = String(o.target || "");
  var wantName = String(o.name || "");

  // 页面刚才弹过 alert 没有？内网系统常用 alert 报错，而很多故障现场
  // 真正的原因就写在那句弹窗里（"会话已过期""没有权限"）。
  var dialogs = [];
  try {
    if (typeof page.dialogs === "function") dialogs = (await page.dialogs()) || [];
  } catch {
    dialogs = [];
  }
  var similar = [];
  try {
    similar = await page.evaluate(similarInjected, {
      selector: want,
      name: wantName,
    });
  } catch {
    similar = [];
  }

  var best = bestSelector(similar);
  var rule = ruleFor(snap.url);
  var wantedState = stateIn(want);

  // 页面上真正能填的地方。写在"目标看不见"的时候最有用：说明你要填的
  // 是个隐藏旧控件，真正该填的是下面这几个。
  var inputs = (snap.elements || [])
    .filter(function (e) {
      return e.role === "textbox" || e.role === "combobox";
    })
    .slice(0, 6)
    .map(function (e) {
      return { ref: e.ref, name: e.name, tag: e.tag, type: e.type || "" };
    });
  var note = "";
  if (best && best.state && wantedState) {
    note = "同类元素在，只是状态从 ." + wantedState + " 变成了 ." + best.state + "；改这一处就行";
  } else if (best && best.state) {
    note = "页面上有 ." + best.state + " 这个状态的那一个，改这一处就行";
  } else if (best && wantedState) {
    note = "同类元素有 " + (best.matches || 1) + " 个，但页面上没有你写的 ." + wantedState +
      " 状态。要么用 ref 直接点，要么先把页面弄到那个状态再点";
  } else if (best) {
    note = "改这一处就行";
  }

  return {
    url: snap.url,
    title: snap.title,
    wanted: want || wantName || "",
    similar: similar.slice(0, 6).map(function (c) {
      return {
        ref: c.ref || "",
        tag: c.tag,
        name: c.text || "",
        css: c.cssPath,
        classes: (c.classes || []).slice(0, 4),
      };
    }),
    suggest: best
      ? {
          selector: best.selector,
          why: best.why,
          matches: best.matches || 1,
          state: best.state || "",
          note: note,
        }
      : null,
    onLoginPage: isLoginUrl(snap.url, rule),
    loginWall: looksLikeLoginWall(snap),
    inputs: inputs,
    dialogs: dialogs,
    hint: pickHint(snap, want, best, rule, wantedState, dialogs),
  };
}

function pickHint(snap, want, best, rule, wantedState, dialogs) {
  // 弹窗优先：它往往就是这次失败的原因（页面已经报了一句人话，别再猜选择器）
  if (dialogs && dialogs.length) {
    var last = dialogs[dialogs.length - 1];
    return "页面刚弹过 " + last.kind + "：「" + last.text + "」。这通常就是失败原因，先解决它再重跑。";
  }
  if (isLoginUrl(snap.url, rule)) {
    return "当前就在登录页：先让用户登录（ph login open），登录完再重跑这一步。";
  }
  if (looksLikeLoginWall(snap)) {
    return "页面上只有密码框：这是登录墙，不是选择器问题。先登录。";
  }
  if (best && wantedState && !best.state) {
    return "同类元素在，但没有那个状态。先 ph snap 拿 ref 直接点，或看页面现在是什么状态再决定。";
  }
  if (best && sameIntent(best.selector, want)) {
    return "目标还在，只是状态类名不一样了。用 suggest.selector 改这一步即可，不用重写。";
  }
  if (best) {
    return "目标结构变了。用 suggest.selector；如果页面整体改版，先 ph snap 看一眼现在有什么。";
  }
  if (!snap.elements.length) {
    return "页面上几乎没有可交互元素：可能在加载中、被弹窗盖住，或内容还没渲染。先 ph snap 或 ph wait --idle。";
  }
  return "没找到相近元素。先 ph snap --limit 200 看完整清单，再决定点哪个 ref。";
}

/* ---------------------------------------------------------------------------
 * 注入页面执行：按"名字相近 / 类名相近"找候选，并给出各自的 CSS 路径。
 * 不能引用外部变量。
 * ------------------------------------------------------------------------- */
function similarInjected(opts) {
  var selector = String((opts && opts.selector) || "");
  var name = String((opts && opts.name) || "");

  // 从选择器里剥出可用的线索：类名、[attr="val"]、:has-text("...")
  var classTokens = [];
  var reClass = /\.([A-Za-z_][\w-]*)/g;
  var m;
  while ((m = reClass.exec(selector))) classTokens.push(m[1]);
  var reText = /(?:has-text|text)\(\s*["']?([^"')]+)["']?\s*\)/g;
  var textNeedle = "";
  while ((m = reText.exec(selector))) textNeedle = m[1];
  var attrVal = "";
  var reAttr = /\[[\w-]+=["']([^"']+)["']\]/g;
  while ((m = reAttr.exec(selector))) attrVal = m[1];

  var needle = (name || textNeedle || "").trim();
  var tokens = needle ? needle.split(/[\s,·]+/).filter(function (t) { return t.length >= 2; }) : [];

  function cssPath(el) {
    if (!el || el.nodeType !== 1) return "";
    if (el.id) return "#" + el.id;
    var parts = [];
    var cur = el;
    var depth = 0;
    while (cur && cur.nodeType === 1 && depth < 5) {
      var seg = cur.tagName.toLowerCase();
      if (cur.id) {
        parts.unshift("#" + cur.id);
        break;
      }
      var cls = (cur.className && typeof cur.className === "string" ? cur.className : "")
        .split(/\s+/)
        .filter(function (c) { return c && !/\d{3,}|[0-9a-f]{6,}/.test(c); })
        .slice(0, 2);
      if (cls.length) seg += "." + cls.join(".");
      var parent = cur.parentElement;
      if (parent) {
        var same = Array.prototype.filter.call(parent.children, function (c) {
          return c.tagName === cur.tagName;
        });
        if (same.length > 1) seg += ":nth-of-type(" + (same.indexOf(cur) + 1) + ")";
      }
      parts.unshift(seg);
      cur = parent;
      depth++;
    }
    return parts.join(" > ");
  }

  function attrMap(el) {
    var out = {};
    var keep = ["name", "type", "data-testid", "data-test", "data-qa", "role", "aria-label", "placeholder", "title"];
    for (var i = 0; i < keep.length; i++) {
      var v = el.getAttribute(keep[i]);
      if (v) out[keep[i]] = v;
    }
    return out;
  }

  function visible(el) {
    var r = el.getBoundingClientRect();
    if (!r || r.width <= 0 || r.height <= 0) return false;
    var st = window.getComputedStyle(el);
    return !(st.display === "none" || st.visibility === "hidden" || parseFloat(st.opacity) === 0);
  }

  var all = document.querySelectorAll("*");
  var out = [];
  for (var i = 0; i < all.length && out.length < 40; i++) {
    var el = all[i];
    if (!visible(el)) continue;
    var cls = (el.className && typeof el.className === "string" ? el.className : "").split(/\s+/).filter(Boolean);
    var txt = String(el.innerText || el.textContent || "").replace(/\s+/g, " ").trim();
    var label = el.getAttribute("aria-label") || el.getAttribute("placeholder") || "";

    var hit = 0;
    if (attrVal) {
      for (var a in attrMap(el)) {
        if (attrMap(el)[a] === attrVal) { hit += 3; break; }
      }
    }
    for (var c = 0; c < classTokens.length; c++) {
      if (cls.indexOf(classTokens[c]) !== -1) hit += 2;
    }
    if (tokens.length) {
      var hay = (txt + " " + label).toLowerCase();
      for (var t = 0; t < tokens.length; t++) {
        if (hay.indexOf(tokens[t].toLowerCase()) !== -1) hit += 2;
      }
    }
    if (!hit) continue;

    var interactive = /^(a|button|input|select|textarea)$/i.test(el.tagName) ||
      el.getAttribute("role") || el.hasAttribute("onclick") || el.isContentEditable;

    var ref = el.getAttribute("data-ph-ref") || "";
    out.push({
      tag: el.tagName.toLowerCase(),
      id: el.id || "",
      classes: cls.slice(0, 6),
      attrs: attrMap(el),
      text: (label || txt).slice(0, 60),
      cssPath: cssPath(el),
      ref: ref,
      interactive: !!interactive,
      hit: hit + (interactive ? 1 : 0),
    });
  }

  out.sort(function (a, b) { return b.hit - a.hit; });
  // 同一条 cssPath 只留一个
  var dedup = [];
  var seen = {};
  for (var j = 0; j < out.length; j++) {
    if (seen[out[j].cssPath]) continue;
    seen[out[j].cssPath] = 1;
    dedup.push(out[j]);
  }

  // 转成 selector.mjs 认识的形状
  return dedup.map(function (o) {
    return {
      tag: o.tag,
      id: o.id,
      classes: o.classes,
      attrs: o.attrs,
      text: o.text,
      ref: o.ref,
      cssPath: o.cssPath,
    };
  });
}
