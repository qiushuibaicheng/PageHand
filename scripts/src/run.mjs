import { parse, buildArgs, GLOBAL, SPEC } from "./args.mjs";

// Keep each operation's options local. Validate the entire sequence before dispatch.
const commands = new Set([
  "upload", "download", "open", "goto", "back", "forward", "reload", "snap", "find", "click",
  "fill", "type", "press", "hover", "check", "select", "scroll", "wait",
  "assert", "text", "attr", "count", "pages", "use", "tab", "close-page", "shot"
]);

export function validateSteps(steps) {
  if (!Array.isArray(steps) || !steps.length) throw new Error("ph run 需要操作，步骤之间用 :: 分隔");
  for (const [index, step] of steps.entries()) {
    const { cmd, args } = step || {};
    const label = "第 " + (index + 1) + " 步 ";
    if (!commands.has(cmd) || !args) throw new Error(label + "不支持 " + (cmd || "空命令"));
    if (args.page!==undefined && !["snap","find","text","attr","count","use","close-page"].includes(cmd))throw new Error(label+"不能用 --page 执行操作，请先确认标签。");
    if (cmd==="assert" && typeof args.expect!=="string")throw new Error(label+"assert 需要 --expect。");
    if (cmd === "close-page" || cmd === "wait") continue; // optional positional arguments
    for (const name of SPEC[cmd].pos || []) {
      if (args[name] == null || args[name] === false || args[name] === "") {
        throw new Error(label + cmd + " 缺少 " + name);
      }
    }
  }
}

export function parseCommand(argv) {
  const separator = argv.indexOf("::");
  const first = parse(separator < 0 ? argv : argv.slice(0, separator));
  if (first.pos[0] !== "run") return separator < 0 ? first : parse(argv);
  if (first.flags.help) return first;

  first.pos.shift();
  const flags = {};
  const steps = [];
  let group = first;
  let end = separator;
  for (;;) {
    for (const [name, value] of Object.entries(group.flags)) {
      if (!Object.hasOwn(GLOBAL, name) || name === "timeout") continue;
      if (flags[name] !== undefined && flags[name] !== value) throw new Error("同一次 run 不能切换 --" + name);
      flags[name] = value;
      delete group.flags[name];
    }
    const cmd = group.pos[0];
    if (!commands.has(cmd)) throw new Error("第 " + (steps.length + 1) + " 步不支持 " + (cmd || "空命令"));
    steps.push({ cmd, args: buildArgs(cmd, group) });
    if (end < 0) break;
    const start = end + 1;
    end = argv.indexOf("::", start);
    group = parse(argv.slice(start, end < 0 ? undefined : end));
  }
  validateSteps(steps);
  return { pos: ["run"], flags, steps };
}
