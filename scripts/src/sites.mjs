/**
 * 站点登录判据。
 *
 * 原则（沿用上一版的教训）：
 *  1) 只放"确定成立"的判据。判错的代价比判不出来高得多——会把已经登录的用户挡在门外。
 *  2) 判据只用「cookie 名在不在一」和「URL 是不是登录页」，**永不读取 cookie 的值**，
 *     也永远不进日志。这是"AI 拿不到密码"这条底线的实现方式。
 *  3) 没有专用判据的站点走通用登录墙检测：页面上有密码框 + 可交互元素很少。
 */

export const SITES = [
  {
    id: "bilibili",
    name: "哔哩哔哩",
    hosts: ["bilibili.com"],
    cookies: ["DedeUserID"],
    loginUrl: "https://passport.bilibili.com/login",
    loginUrlPatterns: [/passport\.bilibili\.com\/login/],
  },
  {
    id: "github",
    name: "GitHub",
    hosts: ["github.com"],
    cookies: ["logged_in", "user_session"],
    loginUrl: "https://github.com/login",
    loginUrlPatterns: [/github\.com\/login/, /github\.com\/session/],
  },
  {
    id: "youtube",
    name: "YouTube",
    hosts: ["youtube.com"],
    cookies: ["SID", "__Secure-1PSID"],
    loginUrl: "https://accounts.google.com/ServiceLogin",
    loginUrlPatterns: [/accounts\.google\.com\/ServiceLogin/],
  },
  {
    id: "x",
    name: "X",
    hosts: ["x.com", "twitter.com"],
    cookies: ["auth_token"],
    loginUrl: "https://x.com/i/flow/login",
    loginUrlPatterns: [/x\.com\/i\/flow\/login/, /twitter\.com\/i\/flow\/login/],
  },
  {
    id: "zhihu",
    name: "知乎",
    hosts: ["zhihu.com"],
    cookies: ["z_c0"],
    loginUrl: "https://www.zhihu.com/signin",
    loginUrlPatterns: [/zhihu\.com\/signin/],
  },
  {
    id: "juejin",
    name: "掘金",
    hosts: ["juejin.cn"],
    cookies: ["sessionid", "sessionid_ss"],
    loginUrl: "https://juejin.cn/login",
    loginUrlPatterns: [/juejin\.cn\/login/],
  },
];

/** 通用登录页特征：命中其一基本就是在登录页 */
export const LOGIN_URL_PATTERNS = [
  /\/login\b/i,
  /\/signin\b/i,
  /\/sign-in\b/i,
  /\/sso\b/i,
  /\/auth\//i,
  /\/passport\//i,
  /\/cas\/login/i,
  /\/oauth2?\/authorize/i,
  /\/accounts?\/sign/i,
];

/**
 * 按主机名找规则：后缀匹配（www.bilibili.com / passport.bilibili.com 都能命中 bilibili.com）。
 */
export function ruleFor(url) {
  var host = "";
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
  for (var i = 0; i < SITES.length; i++) {
    var s = SITES[i];
    for (var j = 0; j < s.hosts.length; j++) {
      var h = s.hosts[j];
      if (host === h || host.endsWith("." + h)) return s;
    }
  }
  return null;
}

/** URL 本身是不是登录页（不依赖站点规则，任何站点都能判） */
export function isLoginUrl(url, rule) {
  var list = (rule && rule.loginUrlPatterns) || [];
  for (var i = 0; i < list.length; i++) {
    if (list[i].test(url)) return true;
  }
  // 通用特征只在没有专用规则时用，避免误伤 /login-history 这类页面
  if (rule) return false;
  try {
    var u = new URL(url);
    var tail = u.pathname + (u.hash || "");
    for (var k = 0; k < LOGIN_URL_PATTERNS.length; k++) {
      if (LOGIN_URL_PATTERNS[k].test(tail)) return true;
    }
    if (u.hostname.startsWith("login.") || u.hostname.startsWith("passport.")) return true;
  } catch {
    return false;
  }
  return false;
}

/**
 * 用 cookie 名判登录态。cookies 是 context.cookies() 的结果，这里只取 name。
 * 返回 null 表示"这个站判不了"，不是"没登录"。
 */
export function judgeByCookies(rule, cookies) {
  if (!rule || !rule.cookies || !rule.cookies.length) return null;
  var names = (cookies || []).map((c) => c.name);
  for (var i = 0; i < rule.cookies.length; i++) {
    if (names.indexOf(rule.cookies[i]) !== -1) return true;
  }
  return false;
}

/** 页面级登录墙特征：有密码框、且可交互元素很少 —— 典型的"拦住你了" */
export function looksLikeLoginWall(snap) {
  if (!snap) return false;
  var pw = (snap.elements || []).filter((e) => e.role === "password" || e.type === "password");
  if (!pw.length) return false;
  var others = (snap.elements || []).filter((e) => e.role !== "password" && e.tag !== "input");
  return others.length <= 8;
}
