import { isIP } from "node:net";

// Only navigation targets use this parser. A wait --url argument is a substring.
export function address(input, { verification = false } = {}) {
  function invalid(hint = "请输入有效的网页地址，例如 http://192.168.1.10:8080/。") {
    throw Object.assign(new Error(hint), { code: "ERR_INVALID_URL" });
  }
  if (typeof input !== "string" || !input.trim() || /[\x00-\x1f\x7f]/.test(input.trim())) invalid();
  const value = input.trim();
  if (!verification && /^about:blank$/i.test(value)) return "about:blank";
  if (/^file:/i.test(value)) {
    const u = URL.parse(value);
    if (!u || (verification && u.host)) invalid();
    return u.href;
  }
  const explicit = /^https?:\/\//i.exec(value);
  const rest = value.slice(explicit?.[0].length || 0);
  // Accept a full-width port delimiter from Chinese input methods, never edit
  // the application path, query string, hash route or IPv6 literal.
  const end = rest.search(/[/?#]/);
  const authority = (end < 0 ? rest : rest.slice(0, end)).replace(/：(?=\d+$)/, ":");
  if (!authority || /[@\\\s]/.test(authority)) invalid("请核对主机名和端口。地址不能包含账号、密码或空格。");
  const parts = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(authority);
  if (!parts) invalid();
  const [, host, port] = parts;
  if (port && !(Number(port) > 0 && Number(port) <= 65535)) invalid("端口应为 1 至 65535 的数字。");
  if (!explicit && /^(?:javascript|vbscript|data|blob|about|https?|ftp|mailto|chrome|edge|ws|wss)$/i.test(host) && port) invalid();
  const u = URL.parse((explicit?.[0] || "http://") + authority + (end < 0 ? "" : rest.slice(end)));
  if (!u || u.username || u.password || !u.hostname) invalid();
  // Chromium accepts octal, shortened and integer IPv4. Do not silently
  // navigate to a different machine when copying a zero-padded VM address.
  if (isIP(u.hostname) === 4 && host !== u.hostname) invalid("IPv4 请使用四段十进制数字，每段不要加前导零。");
  // Bare DNS names such as "oa/work" are valid in a verification case too.
  // Keep rejecting relative file paths here; the CLI resolves those itself.
  if (verification && !explicit && /^\.{1,2}$/.test(host)) invalid();
  return u.href;
}

// Do not propagate Electron's full error message. It includes the requested
// URL, which can contain login redirects, temporary tokens and fragments.
export function navigationFailure(error) {
  const raw = String(error?.code || error?.message || error || "");
  const reason = raw.match(/^(?:net::)?(ERR_[A-Z0-9_]+)\b/)?.[1] || "ERR_FAILED";
  let hint;
  if (reason === "ERR_CONNECTION_REFUSED") hint = "连接被拒绝。请核对端口、服务是否已启动，以及虚拟机服务是否只监听本机回环地址。";
  else if (reason === "ERR_UNSAFE_PORT") hint = "浏览器限制了此端口。请使用服务提供的其他 HTTP 或 HTTPS 入口。";
  else if (reason === "ERR_INVALID_URL") hint = "地址格式错误，请核对协议、IP 和端口。";
  else if (reason === "ERR_ABORTED") hint = "导航已取消，未确认目标页面。请核对当前标签。";
  else if (reason === "ERR_FILE_NOT_FOUND") hint = "找不到本地文件，请检查文件路径。";
  else if (/^ERR_(?:PROXY|TUNNEL|SOCKS)/.test(reason)) hint = "代理连接失败。请核对系统代理及内网地址的代理例外设置。";
  else if (reason === "ERR_CERT_DATE_INVALID") hint = "证书不在有效期内。请核对电脑时间，并请管理员检查或更新证书。";
  else if (reason === "ERR_CERT_REVOKED") hint = "证书已被吊销。请管理员更换证书后再连接。";
  else if (/^ERR_CERT_/.test(reason)) hint = "无法验证服务器证书。请核对签发机构、证书有效期和证书对应的域名。";
  else if (/^ERR_(?:SSL_|BAD_SSL|TLS_)/.test(reason)) hint = "安全连接失败。请确认该端口提供 HTTPS 服务，并核对服务器的 TLS 配置。";
  else if (/^ERR_(?:NAME_|DNS_)/.test(reason)) hint = "主机名解析失败。请核对内网域名与 DNS 设置。";
  else if (/TIMED_OUT/.test(reason)) hint = "页面加载超时。请核对网络、虚拟机端口映射和服务响应时间。";
  else if (/^ERR_(?:ADDRESS_|INTERNET_|NETWORK_)/.test(reason)) hint = "网络不可达或已变化。请检查内网连接、虚拟机地址和路由。";
  else if (/^ERR_(?:EMPTY_RESPONSE|CONNECTION_(?:RESET|CLOSED))/.test(reason)) hint = "连接已中断。请检查服务是否正常，并确认该端口使用 HTTP 还是 HTTPS。";
  else hint = "页面未能打开。请核对地址、协议和网络连接。";
  return Object.assign(new Error(reason + " · " + hint), { code: "offline", reason, hint });
}
