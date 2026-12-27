/**
 * 把页面读成一份"可点清单"。
 *
 * 设计要点：
 *  - 每个可交互元素打上 data-ph-ref="e7"，之后 click @e7 就是精确命中，
 *    Agent 不需要猜 CSS。页面一变，下一轮 snap 会重新编号，天然不会指到旧元素。
 *  - 名字优先取 aria-label / placeholder / 文案，取不到就是空，**不编造**。
 *  - 视口内的元素排前面：弹窗、浮层通常在视口里，别被长列表挤掉。
 *  - 密码框会被标成 role=password，上层的护栏据此拒绝代填。
 *
 * 穿透与预算（v0.3）：
 *  - **开放影子树**：遍历时递归进 element.shadowRoot，组件库封装在 Web Component
 *    里的按钮也能看见、能点。closed shadow root 抓不到，这是规范限制。
 *  - **子 frame**：每个子 frame 单独采集，ref 加 "f<N>:" 前缀（f 是快照里
 *    该 frame 的序号，不是 iframe 元素本身的 ref）。多级嵌套变成 "f2:f1:e7"。
 *    只在页面能拿到 frame 元素时才能穿透——跨域 iframe 内容拿不到 DOM。
 *  - **token 预算**：同构的重复元素（一屏 60 个链接）折叠成一行
 *    {folded:60, refs:[...]}；正文默认只给摘要，按需用 ph text 取全文。
 */

/* --------------------------------------------------------------- 目标解析 */

/**
 * 把 Agent 给的目标串拆成 { frame, ref }。
 *   "@e7"        → { frame: "", ref: "e7" }        主文档
 *   "@f2:e7"     → { frame: "f2", ref: "e7" }      第 2 个子 frame
 *   "@f2:f1:e7"  → { frame: "f2:f1", ref: "e7" }   两级嵌套
 *   "button.x"   → { frame: "", ref: "button.x" }  选择器原样
 */
export function parseTarget(target) {
  var t = String(target || "").trim();
  var m = t.match(/^@((?:f\d+:)*)(e\d+)$/i);
  if (m) {
    var frame = m[1] ? m[1].replace(/:$/, "").toLowerCase() : "";
    return { frame: frame, ref: m[2].toLowerCase() };
  }
  return { frame: "", ref: t };
}

/** 折叠行还原成一条条元素（ref 里带 frame 前缀） */
export function splitFolded(row) {
  if (!row || !row.folded) return [];
  var frame = row.frame || "";
  var prefix = frame ? frame + ":" : "";
  return (row.refs || []).map(function (r) {
    return { ref: r.indexOf(":") === -1 ? prefix + r : r, role: row.role, name: row.name || "" };
  });
}

/** 这个目标是不是"要去子 frame 里操作" */
export function isFrameRef(target) {
  return !!parseTarget(target).frame;
}

/**
 * "f2" → 子 frame 列表里 0 基下标。编号是 1 基的（snap 从 f1 开始编），
 * 所以 f1 → 0、f2 → 1。多层前缀（f2:f1）只取第一段，
 * 后面的层级交给子 frame 自己再解析一次。
 */
export function frameIndex(prefix) {
  var m = String(prefix || "").match(/^f(\d+)/i);
  return m ? Number(m[1]) - 1 : -1;
}

/**
 * 把目标串翻成 Playwright 选择器（frame 路由由调用方按 parseTarget 先处理）。
 *   "@e7"      → [data-ph-ref="e7"]
 *   "@f2:e7"   → [data-ph-ref="e7"]   （frame 已由上游切好）
 *   "button.x" → button.x
 */
export function frameSelector(target) {
  var p = parseTarget(target);
  return toSelectorLocal(p.ref);
}

function toSelectorLocal(ref) {
  var m = String(ref || "").trim().match(/^e\d+$/i);
  if (m) return '[data-ph-ref="' + ref.toLowerCase() + '"]';
  return String(ref || "");
}

/** 粗估一段文本的 token：CJK 一个字≈1 token，其余按 4 字符≈1 token */
export function estimateTokens(s) {
  var t = String(s || "");
  var cjk = (t.match(/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g) || []).length;
  var rest = Math.max(0, t.length - cjk);
  return Math.round(cjk + rest / 4);
}

/**
 * 给一页快照算 token，超预算时按"先砍正文、再砍低价值元素"的顺序压缩。
 * 元素是 Agent 干活用的，正文只是参考——所以正文先让路：
 *   正文超预算 → 压成 1/4 摘要；仍超 2 倍预算 → 只留 120 字；
 *   元素 + 正文仍超 → 才丢尾部元素，且保底留 10 个。
 * 返回 tokens 是按最终 elements/text 重新算的，不是估算前的值。
 */
export function budget(snap, opts) {
  var o = opts || {};
  var maxTokens = o.maxTokens || 900;
  var elements = (snap.elements || []).slice();
  var text = String(snap.text || "");
  var trimmed = false;

  function cost(list, txt) {
    var body = list
      .map(function (e) {
        return (e.ref || "") + " " + (e.role || "") + " " + String(e.name || "");
      })
      .join("\n");
    return estimateTokens(body + (txt ? "\n" + txt : ""));
  }

  /** 截到指定长度，尽量切在句号处 */
  function keepText(t, n) {
    if (t.length <= n) return t;
    var cut = t.slice(0, n);
    var lastStop = Math.max(cut.lastIndexOf("。"), cut.lastIndexOf("！"), cut.lastIndexOf("？"));
    if (lastStop > n * 0.5) cut = cut.slice(0, lastStop + 1);
    return cut + "…";
  }

  // 1) 正文超预算：压成摘要（正文只是参考，元素才是干活的）
  if (cost(elements, text) > maxTokens && text) {
    var keep = Math.max(60, Math.floor(text.length * 0.25));
    text = keepText(text, keep);
    trimmed = true;
  }
  // 2) 仍超预算：短正文压到 10%，只留一句"正文已压缩"
  if (cost(elements, text) > maxTokens && text.length > 150) {
    text = keepText(text, Math.max(60, Math.floor(text.length * 0.1)));
    trimmed = true;
  }
  // 3) 还超：正文只留 120 字
  if (cost(elements, text) > maxTokens && text.length > 120) {
    text = text.slice(0, 120) + "…（正文已压缩，用 ph text @eN 取全文）";
    trimmed = true;
  }
  // 4) 元素 + 正文仍超：才动元素，保底 10 个
  if (cost(elements, text) > maxTokens) {
    var keepCount = Math.max(10, Math.floor(elements.length * 0.5));
    if (keepCount < elements.length) {
      elements = elements.slice(0, keepCount);
      trimmed = true;
    }
  }
  return {
    elements: elements,
    text: text,
    chars: elements.length * 20 + text.length,
    trimmed: trimmed,
    tokens: cost(elements, text),
  };
}

/* ------------------------------------------------------------------ 入口 */

export async function snapshot(page, opts) {
  var o = opts || {};
  var budgetTokens = o.maxTokens || 900;
  // frames() 一律按"只含子 frame"理解：Electron 引擎的 ElPage 就是这么实现的。
  // Playwright 的 Page.frames() 会带上 mainFrame，调用方（daemon）传进来的是 Page，
  // 所以这里也要把主文档剔掉，否则会把第一个 iframe 当成主文档。
  var frames = [];
  try {
    frames = page.frames ? page.frames() : [];
  } catch {
    frames = [];
  }
  if (Array.isArray(frames) && typeof page.mainFrame === "function") {
    var self = null;
    try {
      self = page.mainFrame();
    } catch {
      self = null;
    }
    if (self) {
      frames = frames.filter(function (f) {
        return f !== self;
      });
    }
  }

  const main = page.evaluate(snapshotInjected, {
    limit: o.limit || 150,
    labelsOnly: !!o.labelsOnly,
    // 正文默认只给 300 字摘要：它是参考信息，元素才是干活用的。
    // 要看全文用 ph text @eN；想把正文整个拉回来就传 --text-limit。
    textLimit: o.textLimit == null ? 300 : o.textLimit,
  });
  // Read independent frames concurrently. Promise.all preserves the original IDs and order.
  const children = frames.map(async (f, i) => {
    var frameId = "f" + (i + 1);
    try {
      if (f.isDetached && f.isDetached()) return null;
      var res = await f.evaluate(snapshotInjected, {
        limit: o.limit || 150,
        textLimit: 0,
        labelsOnly: !!o.labelsOnly,
      });
      if (res && res.elements && res.elements.length) {
        res.frameId = frameId;
        // 前缀在这一层统一加，页面里的注入代码只认自己的 eN
        res.elements.forEach(function (el) {
          el.ref = res.frameId + ":" + el.ref;
          el.frame = res.frameId;
          if (el.refs) el.refs = el.refs.map(function (r) { return res.frameId + ":" + r; });
        });
        return { frameId, elements: res.elements, truncated: res.truncated, url: o.labelsOnly ? "" : f.url() };
      }
    } catch { /* The frame may have navigated or closed. */ }
    return null;
  });
  const [snap, frameResults] = await Promise.all([main, Promise.all(children)]);
  const childSnaps = frameResults.filter(Boolean);

  // 子 frame 的元素接在后面，按视口优先级不动主文档的排序
  snap.frames = childSnaps.length;
  snap.frameList = childSnaps.map(function (c) {
    return { frame: c.frameId, url: safeUrl(c.url), count: c.elements.length };
  });
  for (var k = 0; k < childSnaps.length; k++) {
    snap.elements = snap.elements.concat(childSnaps[k].elements);
    if (o.labelsOnly && childSnaps[k].truncated) snap.truncated += childSnaps[k].truncated;
  }
  snap.count = snap.elements.length;

  // 折叠行的 refs 只记本 frame 内的 ref，这里补上 frame 前缀，避免与主文档编号混淆
  var b = budget(snap, { maxTokens: budgetTokens });
  snap.elements = b.elements;
  snap.text = b.text;
  snap.count = snap.elements.length;
  snap.tokens = b.tokens;
  snap.budget = budgetTokens;
  if (b.trimmed) snap.trimmed = true;
  return snap;
}

function safeUrl(u) {
  try {
    var x = new URL(u);
    return x.hostname + x.pathname;
  } catch {
    return String(u || "").slice(0, 80);
  }
}

export async function find(page, text, opts) {
  var snap = await snapshot(page, opts);
  var q = String(text || "").toLowerCase();
  var hits = (snap.elements || []).filter(function (e) {
    if (e.folded) {
      return (e.name || "").toLowerCase().indexOf(q) !== -1;
    }
    return (e.name || "").toLowerCase().indexOf(q) !== -1;
  });
  return { url: snap.url, title: snap.title, query: text, matches: hits.slice(0, 20), total: hits.length, frames: snap.frames, token: snap.tokens };
}

/* ---------------------------------------------------------------------------
 * 下面这个函数会被序列化后注入页面执行，**不能引用外部变量**。
 * 它负责"在一个文档内"采集：默认文档 + 开放影子树，不跨 frame。
 * ------------------------------------------------------------------------- */
function snapshotInjected(opts) {
  var limit = (opts && opts.limit) || 150;
  var textLimit = opts.labelsOnly ? 0 : opts.textLimit != null ? opts.textLimit : 300;

  var SEL = [
    "a[href]",
    "button",
    "input:not([type=hidden])",
    "select",
    "textarea",
    "summary",
    '[role="button"]',
    '[role="link"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="tab"]',
    '[role="menuitem"]',
    '[role="option"]',
    '[role="combobox"]',
    '[role="textbox"]',
    '[role="searchbox"]',
    '[contenteditable="true"]',
    "[onclick]",
  ].join(",");

  /* ----------------------------------------------------- 深度遍历（含影子树） */

  /**
   * 在一个 root（document 或 shadowRoot）里找可交互元素，并递归进开放影子树。
   * 关掉的影子根（mode:'closed'）拿不到 shadowRoot，这是规范限制，不做伪装。
   */
  function deepQuery(root, out, depth) {
    if (!root || (depth || 0) > 8) return;
    var direct;
    try {
      direct = root.querySelectorAll(SEL);
    } catch (e) {
      return;
    }
    for (var i = 0; i < direct.length; i++) out.push(direct[i]);
    // 宿主元素本身若是可交互的，已经在 direct 里；这里只找它内含的影子根
    var all;
    try {
      all = root.querySelectorAll("*");
    } catch (e) {
      return;
    }
    for (var j = 0; j < all.length; j++) {
      var el = all[j];
      if (el.shadowRoot) deepQuery(el.shadowRoot, out, (depth || 0) + 1);
    }
  }

  /** 把元素标记成 data-ph-ref，并登记到 window.__phFind 能找回的表里 */
  function mark(el, ref) {
    el.setAttribute("data-ph-ref", ref);
    try {
      window.__phRegistry = window.__phRegistry || {};
      window.__phRegistry[ref] = el;
    } catch (e) {}
  }

  /** 清掉上一轮编号：宁可不认，也不能认错 */
  function clearMarks(root, depth) {
    try {
      var prev = root.querySelectorAll("[data-ph-ref]");
      for (var i = 0; i < prev.length; i++) prev[i].removeAttribute("data-ph-ref");
    } catch (e) {}
    if ((depth || 0) > 8) return;
    var all = root.querySelectorAll("*");
    for (var j = 0; j < all.length; j++) {
      if (all[j].shadowRoot) clearMarks(all[j].shadowRoot, (depth || 0) + 1);
    }
  }

  try {
    if (window.__phRegistry) window.__phRegistry = {};
  } catch (e) {}

  clearMarks(document, 0);

  // 全局可用的元素查找器：影子树里的元素不能用 document.querySelector 找回来
  window.__phFind = function (ref) {
    var reg = window.__phRegistry || {};
    if (reg[ref] && reg[ref].isConnected) return reg[ref];
    var hit = null;
    try {
      hit = document.querySelector('[data-ph-ref="' + ref + '"]');
    } catch (e) {}
    return hit;
  };

  function isVisible(el) {
    var r = el.getBoundingClientRect();
    if (!r || r.width <= 0 || r.height <= 0) return false;
    // 影子树里的元素 computed style 照样能拿
    var view = el.ownerDocument && el.ownerDocument.defaultView;
    var st = view ? view.getComputedStyle(el) : null;
    if (!st) return false;
    if (st.visibility === "hidden" || st.display === "none") return false;
    if (parseFloat(st.opacity) === 0) return false;
    return true;
  }

  function textOf(el) {
    var s =
      el.getAttribute("aria-label") ||
      el.getAttribute("alt") ||
      el.getAttribute("placeholder") ||
      el.getAttribute("title") ||
      "";
    // A handoff is a control list. Don't use entered text, selected options,
    // editable regions or a form's surrounding text as a control caption.
    if ((el.tagName === "INPUT" && el.type === "password") || opts.labelsOnly) {
      if (!s && !el.isContentEditable && /^(BUTTON|A|SUMMARY)$/.test(el.tagName) &&
          !el.querySelector("input,textarea,select,[contenteditable]")) s = el.innerText;
      if (!s && el.labels && el.labels.length && !el.labels[0].contains(el)) s = el.labels[0].innerText;
      return String(s || "").replace(/\s+/g, " ").trim().slice(0, 80);
    }
    if (!s && el.tagName === "INPUT") {
      var t = String(el.type || "").toLowerCase();
      if (t === "submit" || t === "button" || t === "reset") s = el.value || "";
    }
    if (!s) {
      // 只认"看得见的字"。innerText 为空却 textContent 很长，说明字在隐藏子菜单里，
      // 抄过来会变成一串 70 字的噪音，还不是这个元素的名字。
      var it = String(el.innerText || "").replace(/\s+/g, " ").trim();
      if (it) s = it;
    }
    if (!s) {
      var tc = String(el.textContent || "").replace(/\s+/g, " ").trim();
      if (tc && tc.length <= 60) s = tc;
    }
    if (!s && typeof el.value === "string" && el.value) s = el.value;
    if (!s && el.id) {
      var lb = el.getRootNode ? el.getRootNode().querySelector('label[for="' + String(el.id).replace(/"/g, '\\"') + '"]') : null;
      if (lb) s = lb.innerText || "";
    }
    s = String(s).replace(/\s+/g, " ").trim();
    return s.length > 80 ? s.slice(0, 80) + "…" : s;
  }

  function roleOf(el) {
    var r = el.getAttribute("role");
    if (r) return r;
    var tag = el.tagName.toLowerCase();
    var t = String(el.type || "").toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button") return "button";
    if (tag === "select") return "select";
    if (tag === "textarea") return "textbox";
    if (tag === "summary") return "summary";
    if (tag === "input") {
      if (t === "password") return "password";
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "file") return "file";
      if (t === "submit" || t === "button" || t === "reset") return "button";
      if (t === "search") return "searchbox";
      return "textbox";
    }
    if (el.isContentEditable) return "textbox";
    return "clickable";
  }

  /**
   * 可见但被别的元素盖住的（典型是遮罩上的按钮），点了会落在遮罩上。
   * 这里只做轻量判断：中心点最上层元素是它自己或它的祖先/后代，才算真能点。
   * 影子树里的元素 elementFromPoint 拿到的可能是宿主，所以只对主文档做这个判断。
   */
  function hittable(el, rect) {
    if (el.getRootNode && el.getRootNode() !== document) return null; // 影子树里判不准，不判
    var x = rect.left + rect.width / 2;
    var y = rect.top + rect.height / 2;
    if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) return null;
    var top = document.elementFromPoint(x, y);
    if (!top) return false;
    if (top === el || el.contains(top) || top.contains(el)) return true;
    return false;
  }

  var all = [];
  deepQuery(document, all, 0);

  var seen = {};
  var picked = [];

  for (var k = 0; k < all.length; k++) {
    var el = all[k];
    if (!isVisible(el)) continue;

    var rect = el.getBoundingClientRect();
    var name = textOf(el);
    var key = el.tagName + "|" + name + "|" + Math.round(rect.left) + "," + Math.round(rect.top) + "," + Math.round(rect.width);
    if (seen[key]) continue;
    seen[key] = 1;

    var inView = rect.bottom > 0 && rect.top < window.innerHeight && rect.right > 0 && rect.left < window.innerWidth;
    var state = [];
    if (el.disabled) state.push("disabled");
    if (el.checked) state.push("checked");
    if (el.getAttribute("aria-checked") === "true") state.push("checked");
    if (el.getAttribute("aria-pressed") === "true") state.push("pressed");
    if (el.getAttribute("aria-selected") === "true") state.push("selected");
    if (el.getAttribute("aria-expanded") === "true") state.push("expanded");
    if (el.readOnly) state.push("readonly");

    picked.push({
      el: el,
      rect: rect,
      inView: inView,
      row: {
        ref: "",
        role: roleOf(el),
        name: name,
        tag: el.tagName.toLowerCase(),
        type: el.tagName === "INPUT" ? String(el.type || "text").toLowerCase() : undefined,
        state: state.length ? state.join(",") : undefined,
      },
    });
  }

  // 视口内的先排，其余按文档顺序
  /*
   * 排序 = 可读性优先级：
   *   视口内 > 能输入的（文本框/搜索框/下拉）> 按钮 > 链接 > 其它，
   *   同组里再按"有名字的优先"，最后才按位置。
   * 这么排是因为 limit 会截断——一个页面上链接有 200 个，搜索框只有一个，
   * 让链接把编号占满、把搜索框挤到第 60 位，Agent 就找不到该输入的地方了。
   */
  function rank(row) {
    if (row.role === "textbox" || row.role === "password" || row.role === "searchbox" || row.role === "combobox" || row.role === "select" || row.tag === "textarea") return 0;
    if (row.role === "button" || row.role === "checkbox" || row.role === "radio" || row.role === "switch") return 1;
    if (row.role === "link") return 2;
    return 3;
  }
  picked.sort(function (a, b) {
    if (a.inView !== b.inView) return a.inView ? -1 : 1;
    var ra = rank(a.row);
    var rb = rank(b.row);
    if (ra !== rb) return ra - rb;
    if (!a.row.name !== !b.row.name) return a.row.name ? -1 : 1;
    return a.rect.top - b.rect.top || a.rect.left - b.rect.left;
  });

  /*
   * 容器让位：一个 li[role=menuitem] 里塞了 20 个链接时，它的"名字"会是那一串
   * 全部文字——给 Agent 的是噪音，还白占一个编号。这种聚合型元素丢掉，只留里面的小元素。
   * 短文字的壳（图标按钮套个 span）不算聚合，两边都留，不掉东西。
   */
  var visSet = new Set();
  for (var v = 0; v < picked.length; v++) visSet.add(picked[v].el);
  var aggregated = new Set();
  for (var a2 = 0; a2 < picked.length; a2++) {
    var hostEl = picked[a2].el;
    var inner = [];
    deepQuery(hostEl, inner, 0);
    for (var b2 = 0; b2 < inner.length; b2++) {
      if (inner[b2] !== hostEl && visSet.has(inner[b2])) {
        aggregated.add(hostEl);
        break;
      }
    }
  }
  picked = picked.filter(function (p) {
    if (!aggregated.has(p.el)) return true;
    // 看得见的字 + 隐藏子树里的字都算：只要它是个"装着别人的壳"，就让位
    var own = String(p.el.innerText || "").replace(/\s+/g, "");
    var allT = String(p.el.textContent || "").replace(/\s+/g, "");
    return own.length <= 30 && allT.length <= 60;
  });

  /* ---------------------------------------------------- 同构重复元素折叠 */

  /**
   * 一屏 60 个商品链接，逐个给编号会把 token 预算吃光，Agent 也看不出结构。
   * 这里按 "role|tag|name 的模式" 把同构元素归组：名字里的数字换成 #，
   * 一组超过阈值就折叠成一行（保留前 3 个真实 ref，其余记进 refs）。
   */
  function sameShape(row) {
    var n = String(row.name || "").replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
    if (n.length > 24) n = n.slice(0, 24);
    return row.role + "|" + row.tag + "|" + n;
  }

  var groups = {};
  var order = [];
  for (var g = 0; g < picked.length; g++) {
    var sh = sameShape(picked[g].row);
    if (!groups[sh]) {
      groups[sh] = [];
      order.push(sh);
    }
    groups[sh].push(picked[g]);
  }

  var out = [];
  // Folded groups consume several references but only one output row.
  var nextRef = 1;
  var collapsed = [];
  var budget = limit;
  for (var o1 = 0; o1 < order.length; o1++) {
    var grp = groups[order[o1]];
    // 只有"长得一样且数量多"的才折叠；链接和菜单项最容易成灾
    if (grp.length >= 8 && (grp[0].row.role === "link" || grp[0].row.role === "menuitem" || grp[0].row.tag === "li")) {
      collapsed.push(grp);
      continue;
    }
    for (var o2 = 0; o2 < grp.length; o2++) collapsed.push([grp[o2]]);
  }

  for (var c = 0; c < collapsed.length && out.length < budget; c++) {
    var list = collapsed[c];
    if (list.length === 1) {
      var p = list[0];
      var ref = "e" + nextRef++;
      mark(p.el, ref);
      p.row.ref = ref;
      var h = hittable(p.el, p.rect);
      if (h === false) p.row.blocked = true; // 被遮罩压着，点了不生效
      if (p.row.type === undefined) delete p.row.type;
      if (p.row.state === undefined) delete p.row.state;
      out.push(p.row);
    } else {
      var firstRef = "e" + nextRef;
      var refs = [];
      for (var m1 = 0; m1 < list.length; m1++) {
        var rr = "e" + nextRef++;
        refs.push(rr);
        mark(list[m1].el, rr);
      }
      out.push({
        ref: firstRef,
        role: list[0].row.role,
        name: (list[0].row.name || "").replace(/\d+/g, "#") + " ×" + list.length,
        tag: list[0].row.tag,
        folded: list.length,
        refs: refs,
        note: "同构元素已折叠，用 --limit 或 ph text <ref> 逐个取",
      });
    }
  }

  // truncated = 有多少真实元素没出现在清单里（被 limit 截掉的那些）
  var shown = 0;
  for (var z2 = 0; z2 < out.length; z2++) shown += out[z2].folded || 1;
  var truncated = Math.max(0, picked.length - shown);

  var text = "";
  if (textLimit > 0 && document.body) {
    text = String(document.body.innerText || "")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
    if (text.length > textLimit) text = text.slice(0, textLimit) + "…";
  }

  var focusRef = "";
  var ae = document.activeElement;
  if (ae && ae.getAttribute && ae.getAttribute("data-ph-ref")) focusRef = ae.getAttribute("data-ph-ref");

  return {
    url: opts.labelsOnly ? undefined : location.href,
    title: opts.labelsOnly ? undefined : document.title,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
    count: out.length,
    truncated: truncated,
    focus: focusRef || undefined,
    elements: out,
    text: text,
  };
}
