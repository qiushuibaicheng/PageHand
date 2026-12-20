/**
 * 动作护栏。
 *
 * 这里只做"该不该按下去"的判断，不做事后追悔。两条：
 *  1) 往密码框里填东西 —— 默认拒绝。Agent 永远不该拿到口令，用户自己在那扇窗里敲。
 *  2) 不可逆动作（删除 / 支付 / 提交订单 / 解绑 / 注销）—— 默认拒绝，必须 --force。
 *
 * 判断依据是元素的可读名字（aria-label / 文案 / value），不是选择器字符串猜的。
 */

const DESTRUCTIVE = [
  { re: /删|移除|清空|销毁|作废/, kind: "delete", label: "删除类" },
  { re: /支付|付款|下单|购买|结算|充值|转账|打款/, kind: "pay", label: "支付类" },
  { re: /提交订单|确认支付|确认购买|立即购买/, kind: "pay", label: "支付类" },
  { re: /注销|解绑|退订|取消订阅|关闭账户|退出登录|登出|sign\s*out|log\s*out/i, kind: "account", label: "账号类" },
  { re: /发布|群发|推送|发送给|reply\s*all|send\s*to/i, kind: "publish", label: "对外发布类" },
  { re: /\bdelete\b|\bremove\b|\bpay\b|\bcheckout\b|\bunsubscribe\b/i, kind: "delete", label: "删除/支付类" },
];

/**
 * @param {{role?:string, type?:string, name?:string, tag?:string}} el 目标元素的可读信息
 * @returns {null | {kind:string,label:string,word:string}}
 */
export function classify(el) {
  if (!el) return null;
  var name = String(el.name || "");
  if (!name) return null;
  for (var i = 0; i < DESTRUCTIVE.length; i++) {
    var d = DESTRUCTIVE[i];
    var m = name.match(d.re);
    if (m) return { kind: d.kind, label: d.label, word: m[0] };
  }
  return null;
}

export function isPasswordField(el) {
  if (!el) return false;
  if (String(el.type || "").toLowerCase() === "password") return true;
  if (String(el.role || "").toLowerCase() === "password") return true;
  return false;
}

/** 给 Agent 看的拒绝理由，必须带"下一步怎么做"，不能只说不许 */
export function denyPassword(el) {
  return {
    ok: false,
    error: "password-field",
    needUser: true,
    message:
      "目标是密码框，按规矩不代填。窗口已经开着，请你自己在那一栏输入口令；" +
      "输完告诉我一声（或直接执行下一条命令）就能继续。这条口令不会经过我，也不会进日志。",
    target: el && el.name ? el.name : "",
  };
}

export function denyDestructive(el, hit) {
  return {
    ok: false,
    error: "needs-confirm",
    needConfirm: true,
    message:
      "这一步看起来不可逆（" + hit.label + "，命中了「" + hit.word + "」）。" +
      "确认要按下去就重跑一条带 --force 的命令；或者在窗口里自己点。",
    target: el && el.name ? el.name : "",
    kind: hit.kind,
  };
}
