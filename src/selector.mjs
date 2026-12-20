/**
 * 选择器：从目标串到可执行选择器，以及"挂了以后该改成什么"。
 *
 * 上一版在这里踩过真实的坑：B 站的点赞按钮是 `.video-like.on`，模型写成了
 * `.video-like.liked`，报错只说"找不到元素"，动作就死了。所以这里的评分规则是：
 *   - 组件名（row-toggle / video-like / btn-primary）最可靠 → 高分，且必须保留
 *   - 状态名（on / active / selected）有用，但只能当后缀
 *   - 纯布局名（toolbar-left-item / container / text）改版必变 → 丢掉
 * 判"是不是布局名"按词根算，不按子串算——否则 row-toggle 会因为含 row 被误杀。
 */

/** @e12 → 属性选择器；其余原样交给 Playwright（它认得 text= / css= / xpath=） */
export function toSelector(target) {
  var t = String(target || "").trim();
  var m = t.match(/^@(e\d+)$/i);
  if (m) return '[data-ph-ref="' + m[1].toLowerCase() + '"]';
  return t;
}

export function isRef(target) {
  return /^@e\d+$/i.test(String(target || "").trim());
}

export function looksLikeSelector(s) {
  s = String(s || "");
  return /^[#.[\]*a-zA-Z]/.test(s) && /[.#[\]>:=*]/.test(s);
}

// 只做"布局/容器"的词根，按词根匹配，不做子串匹配
const STRUCT_WORDS =
  /^(container|wrapper|wrap|inner|outer|content|layout|flex|grid|row|col|column|item|items|list|group|panel|box|area|section|block|card|media|body|main|aside|header|footer|toolbar|bar|menu|nav|text|txt|info|title|desc|meta|left|right|top|bottom|holder|cell|column)$/i;
const STATEFUL = /^(on|off|active|selected|checked|liked|followed|disabled|open|closed|hover|focus|current|enabled|show|opened|loading)$/i;
const HASHY = /(^|[-_])([a-z]*\d{3,}|[0-9a-f]{6,})($|[-_])|^[a-z]{1,2}\d{2,}$/i;

/**
 * 单个类名的权重。正数=锚点，34=状态，负数=别用。
 */
export function classWeight(c) {
  var s = String(c || "");
  if (!s) return 0;
  if (STATEFUL.test(s)) return 34;
  if (HASHY.test(s)) return -40;
  var tokens = s.split(/[-_]+/).filter(Boolean);
  if (!tokens.length) return 0;
  var hits = 0;
  for (var i = 0; i < tokens.length; i++) if (STRUCT_WORDS.test(tokens[i])) hits++;
  var ratio = hits / tokens.length;
  if (ratio === 1) return -26;
  if (tokens.length >= 2 && ratio >= 0.7) return -20;
  // 带连字符又不像布局的，是组件名（BEM 风格），最稳的锚点
  if (/[-_]/.test(s)) return 20;
  return 6;
}

/**
 * @param {{tag:string,id?:string,classes?:string[],attrs?:Record<string,string>,text?:string}} el
 */
export function scoreCandidate(el) {
  if (!el) return -Infinity;
  var score = 0;
  var tag = String(el.tag || "").toLowerCase();
  var classes = el.classes || [];
  var attrs = el.attrs || {};

  if (el.id && !HASHY.test(el.id)) score += 60;
  for (var i = 0; i < classes.length; i++) score += classWeight(classes[i]);

  if (attrs["data-testid"] || attrs["data-test"] || attrs["data-qa"]) score += 40;
  if (attrs.name) score += 18;
  if (attrs["aria-label"]) score += 22;
  if (attrs.role && attrs.role !== "generic") score += 10;
  if (attrs.type && /password|search|email/.test(attrs.type)) score += 8;
  if (el.text && el.text.length <= 12) score += 4;
  if (["button", "a", "input", "textarea", "select"].indexOf(tag) !== -1) score += 8;
  if (tag === "div" || tag === "span") score -= 6;
  return score;
}

export function cssEscapeIdent(v) {
  return String(v).replace(/([^\w-])/g, "\\$1");
}

/** 把候选元素拼成一条尽量短的选择器：锚点在前，状态在后 */
export function composeSelector(el) {
  if (!el) return "";
  var tag = String(el.tag || "*").toLowerCase();
  var attrs = el.attrs || {};
  if (el.id && !HASHY.test(el.id)) return "#" + cssEscapeIdent(el.id);

  var semantic = attrs["data-testid"] || attrs["data-test"] || attrs["data-qa"];
  if (semantic) {
    var key = attrs["data-testid"] ? "data-testid" : attrs["data-test"] ? "data-test" : "data-qa";
    return tag + "[" + key + '="' + String(semantic).replace(/"/g, '\\"') + '"]';
  }
  if (attrs.name) return tag + '[name="' + String(attrs.name).replace(/"/g, '\\"') + '"]';

  var classes = el.classes || [];
  var anchors = [];
  var states = [];
  for (var i = 0; i < classes.length; i++) {
    var w = classWeight(classes[i]);
    if (w === 34) states.push(classes[i]);
    else if (w >= 6) anchors.push({ c: classes[i], w: w });
  }
  anchors.sort(function (a, b) {
    return b.w - a.w;
  });
  var parts = anchors.slice(0, 2).map(function (a) {
    return cssEscapeIdent(a.c);
  });
  if (parts.length) {
    var sel = tag + "." + parts.join(".");
    if (states.length) sel += "." + cssEscapeIdent(states[0]);
    return sel;
  }
  if (states.length) return tag + "." + cssEscapeIdent(states[0]);
  if (el.text && el.text.length <= 16) return tag + ':has-text("' + String(el.text).replace(/"/g, '\\"') + '")';
  return tag;
}

/**
 * 从一批候选里挑最优。why 是一句人话，不是"置信度 0.87"。
 */
export function bestSelector(candidates) {
  if (!candidates || !candidates.length) return null;
  var best = null;
  for (var i = 0; i < candidates.length; i++) {
    var c = candidates[i];
    var s = scoreCandidate(c);
    if (!best || s > best.score) {
      var sel = composeSelector(c);
      best = {
        selector: sel,
        score: Math.round(s),
        why: explain(c, s),
        tag: c.tag,
        text: c.text || "",
        ref: c.ref || "",
        state: stateIn(sel),
      };
    }
  }
  if (best) {
    // 同一个建议选择器会命中几个：只数得到的那几个候选，够用来提醒"要挑一个"
    best.matches = candidates.filter(function (c) {
      return composeSelector(c) === best.selector;
    }).length;
  }
  return best;
}

/** 选择器里带的那个"状态类名"，没有就空串 */
export function stateIn(selector) {
  var cls = [];
  var re = /\.([A-Za-z_][\w-]*)/g;
  var m;
  while ((m = re.exec(String(selector || "")))) cls.push(m[1]);
  for (var i = 0; i < cls.length; i++) if (classWeight(cls[i]) === 34) return cls[i];
  return "";
}

function explain(el, s) {
  var bits = [];
  if (el.id && !HASHY.test(el.id)) bits.push("有 id");
  if (el.attrs && (el.attrs["data-testid"] || el.attrs.name)) bits.push("有语义属性");
  var anchors = (el.classes || []).filter(function (c) {
    return classWeight(c) >= 6;
  });
  if (anchors.length) bits.push("组件类名 " + anchors.slice(0, 2).join("/"));
  var states = (el.classes || []).filter(function (c) {
    return classWeight(c) === 34;
  });
  if (states.length) bits.push("状态类名 " + states[0]);
  if (!bits.length) bits.push(s < 0 ? "只有布局类名，改版容易失效" : "只能靠标签+文字定位");
  return bits.join("，");
}

/**
 * 判断两条选择器是不是"同一个东西，只是状态/写法不同"。
 * 只看身份类名（去掉状态类、去掉标签名），这样 `.row-toggle.liked` 和
 * `button.row-toggle.on` 会被认为同源——修的时候就只改状态那一段。
 */
export function sameIntent(a, b) {
  var sig = function (s) {
    var text = String(s || "");
    var cls = [];
    var re = /\.([A-Za-z_][\w-]*)/g;
    var m;
    while ((m = re.exec(text))) {
      if (classWeight(m[1]) === 34) continue; // 状态不进身份
      if (HASHY.test(m[1])) continue;
      cls.push(m[1]);
    }
    var idm = text.match(/#([\w-]+)/);
    var attr = text.match(/\[([\w-]+)=["']([^"']+)["']\]/);
    return JSON.stringify({
      cls: cls.sort(),
      id: idm ? idm[1] : "",
      attr: attr ? attr[1] + "=" + attr[2] : "",
    });
  };
  var sa = sig(a);
  var sb = sig(b);
  if (sa !== JSON.stringify({ cls: [], id: "", attr: "" })) return sa === sb;
  // 两边都没有身份类名，退回整串归一比较
  var norm = function (s) {
    return String(s || "")
      .replace(/\[data-ph-ref="[^"]*"\]/g, "")
      .replace(/:(has-text|text)\([^)]*\)/g, "")
      .replace(/\s+/g, "");
  };
  return norm(a) === norm(b);
}
