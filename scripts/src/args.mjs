/**
 * 命令行解析。抽出来是为了能被测试覆盖——参数解析错一个位置，
 * Agent 侧看到的就是一句莫名其妙的"多出来的参数"。
 */

export const GLOBAL = {
  goal: "string",
  agent:"string", "if-version":"number",
  profile: "string",
  engine: "string",
  headless: "bool",
  channel: "string",
  attach: "string",
  pretty: "bool",
  compact: "bool",
  raw: "bool",
  timeout: "number",
};

export const ARG_FLAGS = {
  all: "bool",
  snap: "bool",
  limit: "number",
  step: "string",
  budget: "number",
  "text-limit": "number",
  index: "number",
  by: "number",
  to: "string",
  delay: "number",
  out: "string",
  dir: "string",
  params: "string",
  from:"string", tags:"string", as:"string", rules:"string", input:"string", field:"string", revision:"string",
  verify:"string", evidence:"bool",
  expect:"string",
  retry:"bool",
  "allow-empty":"bool",
  execute: "bool",
  since: "number",
  page: "string",
  url: "string",
  text: "string",
  name: "string",
  filter: "string",
  "wait-until": "string",
  action: "string",
  value: "string",
  force: "bool",
  full: "bool",
  new: "bool",
  submit: "bool",
  off: "bool",
  errors: "bool",
  "allow-password": "bool",
  "no-text": "bool",
  idle: "bool",
};

/** 每个命令收哪些位置参数；rest 表示"剩下的都归这一个" */
export const SPEC = {
  run: {},
  verify: {pos:["file"]},
  assert: {pos:["target"]},
  memory: {pos:["action","name"], rest:"name"},
  flow: {pos:["action","name"],rest:"name"},
  upload: { pos:["target","files"] },
  download: { pos:["target"] },
  context:{pos:["action"]}, events: {}, resume: {},
  kb: { pos:["action","name"], rest:"name" },
  task: { pos:["action","name"] },
  record: { pos:["action","name"] },
  replay: { pos:["name"] },
  back: {}, forward: {}, reload: {},
  open: { pos: ["url"] },
  goto: { pos: ["url"] },
  snap: {},
  find: { pos: ["text"], rest: "text" },
  click: { pos: ["target"] },
  fill: { pos: ["target", "text"], rest: "text" },
  type: { pos: ["target", "text"], rest: "text" },
  press: { pos: ["key"], rest: "key" },
  hover: { pos: ["target"] },
  select: { pos: ["target", "value"], rest: "value" },
  check: { pos: ["target"] },
  scroll: { pos: [] },
  text: { pos: ["target"] },
  attr: { pos: ["target", "name"] },
  count: { pos: ["target"] },
  eval: { pos: ["js"], rest: "js" },
  wait: { pos: ["selector"] },
  shot: {},
  diag: { pos: ["target"] },
  net: {},
  console: {},
  login: { pos: ["action"] },
  pages: {},
  use: { pos: ["page"] },
  tab: {},
  "close-page": { pos: ["page"] },
  status: {},
  sites: {},
  show: {},
  doctor: {},
  start: {},
  stop: {},
  "close-browser": {},
  restart: {},
  help: {},
};

export function parse(argv) {
  var pos = [];
  var flags = {};
  for (var i = 0; i < argv.length; i++) {
    var a = argv[i];
    if (a === "--help" || a === "-h") {
      flags.help = true;
      continue;
    }
    if (a.startsWith("--")) {
      var name = a.slice(2);
      var spec = GLOBAL[name] || ARG_FLAGS[name];
      if (!spec) throw new Error("不认识的选项： --" + name);
      if (spec === "bool") {
        flags[name] = true;
        continue;
      }
      var val = argv[i + 1];
      if (val === undefined || String(val).startsWith("--")) {
        // --attach 不给值就当 9222（Edge 默认调试端口）
        if (name === "attach") {
          flags[name] = "9222";
          continue;
        }
        throw new Error("--" + name + " 需要一个值");
      }
      i++;
      flags[name] = spec === "number" ? Number(val) : val;
      continue;
    }
    pos.push(a);
  }
  return { pos: pos, flags: flags };
}

export function buildArgs(cmd, parsed) {
  var spec = SPEC[cmd];
  if (!spec) throw new Error("没有这个命令： " + cmd);
  var args = {};
  var pos = parsed.pos.slice(1); // 第 0 个是命令本身
  var f = parsed.flags;

  var need = spec.pos || [];
  var consumed = 0;
  for (var i = 0; i < need.length; i++) {
    var key = need[i];
    if (key === "files") {
      const files = pos.slice(i);
      if (!files.length) throw new Error("upload 需要目标和文件路径");
      args.files = files;
      consumed = pos.length;
      break;
    }
    if (i === need.length - 1 && spec.rest === key) {
      var rest = pos.slice(i).join(" ");
      if (rest !== "") args[key] = rest;
      consumed = pos.length;
      break;
    }
    if (pos[i] === undefined) break;
    args[key] = pos[i];
    consumed = i + 1;
  }
  if (!spec.rest && consumed < pos.length) {
    throw new Error("多出来的参数： " + pos.slice(consumed).join(" ") + "（用 --help 看用法）");
  }

  var camel = {
    "if-version":"ifVersion",
    "text-limit": "textLimit",
    "wait-until": "waitUntil",
    "allow-password": "allowPassword",
    "allow-empty":"allowEmpty",
  };
  var skip = { profile: 1, headless: 1, channel: 1, attach: 1, pretty: 1, compact: 1, raw: 1, help: 1 };
  for (var k in f) {
    if (skip[k]) continue;
    if (k === "no-text") {
      args.text = false;
      continue;
    }
    var outKey = k === "new" ? "newTab" : camel[k] || k;
    args[outKey] = f[k];
  }
  return args;
}
