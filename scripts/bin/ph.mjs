#!/usr/bin/env node
/**
 * ph —— 给 Agent 和人都能用的浏览器之手。
 *
 * 单步或批量执行，输出 JSON：成功时是结果本体，失败时是带 next 的错误对象。
 * 退出码可以直接拿来分流，不用解析 JSON：
 *   0 成功 / 1 失败 / 2 需要登录 / 3 需要确认（加 --force） / 4 需要用户自己输入口令 / 5 人工接管
 */
import fs from "node:fs";
import {pathToFileURL} from "node:url";
import path from "node:path";
import { rpc, stopDaemon, ensureDaemon, daemonFile, readInfo, installedHosts } from "../src/client.mjs";
import { VERSION, dirs, home } from "../src/util.mjs";
import { parseCommand } from "../src/run.mjs";
import { SPEC, buildArgs } from "../src/args.mjs";

const HELP = `ph —— 浏览器之手（常驻守护进程 + 瘦 CLI）

用法： ph <命令> [参数...] [--选项]
  ph run <步骤> :: <步骤> ...    单次请求按序执行，失败停在 failedStep，已成功的步骤保留在 results
  ph run fill "#kw" 1001 :: click "#search" :: wait --text 1001 :: snap --limit 12
第一次：ph open https://某个站    （守护进程会自动起来，窗口会自己冒出来）

本地练习（各用独立身份，无需账号）
  ph demo                                列出练习和对应身份
  ph demo handoff | record | team | member | verify | monitor

浏览器验收与本机经验
  ph verify [用例.json] [--url 测试页] [--out 新报告.json] [--evidence]   --evidence 附本机截图
  ph assert "#result" --expect "通过" [--timeout 4000]  唯一可见区域文字相等，也可作为 run 最后一步
  ph memory list | search [词] | show <id> | on | off
  ph memory use <id> [--params 本次参数.json --execute]   同地址已核验查询，默认只预览
  ph memory forget <id> [--execute]    只移除这一条经验

看页面
  ph snap [--limit 150] [--no-text] [--budget 900]
                                        把页面读成可点清单，每个元素一个 @e7 编号
                                        穿透开放影子树与子 frame（frame 里的 ref 是 @f1:e7）
                                        默认压到 900 token 内：重复元素折叠、正文只给 300 字
  ph snap --text-limit 3000             想要更多正文时用
  ph find <文字>                        按文字找按钮/链接，返回编号
  ph snap --page p2 / ph text "#receipt" --page p2   接管中也能直接核对后台标签，不切换页面
  ph pages / ph use <pageId> / ph tab   看标签页、切标签页、开新标签页
  ph close-page [pageId]                关闭指定标签，默认关闭当前标签
  ph back / ph forward / ph reload     后退、前进、刷新
  ph text <@e7|选择器>                  取文字
  ph attr <@e7|选择器> <属性>           取属性
  ph count <选择器>                     数个数
  ph shot [--full] [--out 名字.png]      截图，返回文件路径

动手
  ph open <url> [--new] [--wait-until load|domcontentloaded|networkidle]
     内网可填 主机名 或 IP:端口/路径（默认 HTTP）。HTTPS 需写明 https://。
     ph status 的 fullTrust 为 true 时，对所有站点跳过证书校验，仅限隔离内网。
     scripts/network.json 配置 fullTrust，PAGEHAND_FULL_TRUST=0 或 1 可覆盖。切换前请保存并退出该身份。
  ph click <@e7|@f1:e7|选择器> [--index 1] [--force]     @f1:e7 = 第 1 个子 frame 里的 e7
  ph fill  <@e7|选择器> <内容> [--submit]   覆盖填（看不见的控件会拒；确知要写才加 --force）
  ph type  <@e7|选择器> <内容>              逐字打（联想框、搜索建议用这个）
  ph press Enter|Escape|PageDown|Control+A
  ph hover <@e7|选择器>
  ph select <选择器> <值>
  ph check <@e7|选择器> [--off]
  ph scroll [--by 800] | ph scroll --to <@e7>
  ph eval "<js>"                        在页面里跑一段 JS，返回它的值
  ph wait <@e7|选择器> | --text 文字 | --url 片段 | --idle [--timeout 15000]

人工接管和示范（默认 Electron）
  ph context [--snap] [--since <cursor>] [--limit 30]  查看交接状态，加 --snap 看当前页控件
  ph context on | off | clear --execute       开启、暂停记录或确认清空
  --agent <名称>                      用独立游标读新变化，重启后用 --since 续读
  --if-version <版本>                 仅当时间线仍是此版本时执行
  ph events [--since <cursor>]        查看最近的人工操作与 AI 请求类型
  ph resume [--since <revision>]      核对页面后允许新的动作，不重做中断的步骤
  ph record start [名称]              开始示范，自动化暂停，输入值替换为参数
  ph record stop [名称] / cancel / undo / status / list / show [名称]
  ph record verify [CSS选择器]         录制时指定结果区域，省略则取消指定
  ph record trim <名称> [--to 新名称]  另存第一个人工步骤之前的动作，不改原件
  ph kb list | search <业务词> | inspect | show <名称> | check <名称>
  ph kb capture <页面名> [--tags 词1,词2] [--execute]
  ph kb export <名称> --out <分享.json> | import <分享.json> [--as 名称] [--execute]
  ph task teach <名称> --from <示范> [--tags 词1,词2] [--rules 文件.json] [--execute]
  ph task allow|revoke <名称> [--execute]  仅本身份当前版本
  ph task run <名称> --value 编号 | --input 文件.csv [--field 状态 --expect 已完成] [--limit 1] [--execute]
  ph task pause | jobs | results <批次> [--out 结果.csv] | resume <批次> [--retry] [--execute]
  ph flow start <目标> | flow finish      为不确定步数的多轮操作标明目标
  --goal <业务目标>    用于 run、replay、task run 和单次操作的进度面板
  --step <本步说明>    为单个操作提供简短说明，不要写入真实参数或凭据
  ph replay [名称]                     预览步骤和字段，默认本身份最近可执行示范
  ph replay [名称] --params <JSON文件> --execute [--verify 结果区域] [--expect 文字]
  查看 receipt.state 和 receipt.verified 以核对本次结果，动作完成不保证业务成功
  ph upload <目标> <文件> [文件...]   给文件框或选择文件按钮指定文件
  ph download <目标> [--out 文件 | --dir 目录]    等下载完成，禁止覆盖同名文件
  上传可用 --verify 和 --expect 等待回执。允许交付空文件才加 --allow-empty
  --retry 仅用于确认需要主动重试的操作，无法跳过网页确认或同名保护

登录态（先登录一次，之后一直留着）
  ph login check                        现在登录了吗（只看 cookie 名，不看值）
  ph login open                         打开登录页，让你自己登录
  ph login done                         登录完了，确认一下

兜底
  ph diag [原目标]                      现场诊断：在哪个页面、弹过什么、相近元素、建议改成什么
  ph net [--filter 关键字]              失败的请求 / 4xx5xx
  ph console [--errors]                 页面报错
  ph show                                打开或唤回当前身份的可见窗口，保留已有标签
  ph status / ph start / ph stop / ph restart
  ph status --all                       列出当前安装目录运行中的 Electron 身份，不启动浏览器
  ph stop --all                         退出上述所有身份，包括后台任务，请先保存工作
  ph close-browser                      关闭指定身份的浏览器。Electron 也可用 ph stop
  ph doctor

全局选项
  --profile <名>    会话目录名，默认 default（登录态按它隔离）
  --headless        无头（看不到窗口，适合纯抓取）
  --engine <名>     electron（默认，自带内核、独立 profile、不开调试端口）
                    edge（起本机 Edge + CDP；--attach 时自动用它）
  --channel <名>    仅 edge：msedge / chrome
  --attach <端口>   仅 edge：挂到已经开着的 Edge（--remote-debugging-port=9222）
  --compact         单行 JSON（默认缩进）
  --raw             打印完整信封 {ok,data}

退出码： 0 成功 / 1 失败 / 2 需要登录 / 3 需要确认 / 4 需要用户自己输入口令 / 5 人工接管
`;

function emit(result, flags) {
  var pretty = flags.compact ? 0 : 2;
  var payload = result;
  if (!flags.raw && result && result.ok === true && result.data !== undefined) payload = result.data;
  process.stdout.write(JSON.stringify(payload, null, pretty) + "\n");
  if (result && result.ok === false) {
    process.exitCode = result.error === "need-login" || result.needLogin ? 2
      : result.needConfirm || result.error === "needs-confirm" ? 3
      : result.error === "password-field" ? 4 : result.error === "human-intervention" ? 5 : 1;
  }
}

async function main() {
  var argv = process.argv.slice(2);
  if (!argv.length) {
    process.stdout.write(HELP);
    process.exit(0);
  }

  var parsed;
  try {
    parsed = parseCommand(argv);
    if (parsed.pos[0] === "demo") {
      const { demoCommand, exercises } = await import("../src/demo.mjs");
      if (parsed.pos.length === 1 || parsed.flags.help) {
        emit({ok:true,data:{usage:"ph demo <name> [--headless]",exercises}}, parsed.flags);
        return;
      }
      parsed = demoCommand(parsed);
    }
  } catch (error) {
    emit({ ok: false, error: "bad-args", message: error.message }, {});
    return;
  }
  var cmd = parsed.pos[0];
  var profile = String(parsed.flags.profile || "default");

  if (cmd === "help" || parsed.flags.help) {
    process.stdout.write(HELP);
    process.exit(0);
  }
  if (!SPEC[cmd]) {
    emit({ ok: false, error: "unknown-command", message: "没有这个命令： " + cmd + "（ph help 看清单）" }, {});
    return;
  }
  if(parsed.flags.snap && (cmd!=="context" || parsed.flags.page!==undefined || (parsed.pos[1] && parsed.pos[1]!=="list"))){
    emit({ok:false,error:"bad-args",message:"--snap 仅用于 ph context 查看当前标签。"},parsed.flags);
    return;
  }
  if(parsed.flags.all){
    if(!["status","stop"].includes(cmd) || parsed.pos.length!==1 ||
        Object.keys(parsed.flags).some(k=>!["all","raw","compact","pretty"].includes(k))){
      emit({ok:false,error:"bad-args",message:"请单独使用 ph status --all 或 ph stop --all。"},parsed.flags);
      return;
    }
    emit(await installedHosts(cmd==="stop"),parsed.flags);
    return;
  }

  // --attach 本质是"挂到已有 Edge"，只能走 edge 引擎；
  // 没显式指定就留空，让 client 沿用这个 profile 上次用的引擎
  var engine = parsed.flags.engine ? String(parsed.flags.engine) : parsed.flags.attach ? "edge" : "";
  if (engine && engine !== "electron" && engine !== "edge") {
    emit({ ok: false, error: "bad-args", message: "--engine 只能是 electron 或 edge" }, parsed.flags);
    return;
  }
  if(cmd==="show" && (parsed.flags.headless || parsed.flags.attach || engine==="edge" || parsed.pos.length!==1)) {
    emit({ok:false,error:"bad-args",message:"ph show 只用于唤回可见的 PageHand 窗口。"},parsed.flags);
    return;
  }
  var boot = {
    version: ["status","stop","close-browser"].includes(cmd) ? null : VERSION,
    engine: engine,
    headless: parsed.flags.headless,
    channel: parsed.flags.channel,
    attach: parsed.flags.attach,
  };

  if (cmd === "start") {
    var info = await ensureDaemon(profile, boot);
    emit(
      {
        ok: true,
        port: info.port,
        pid: info.pid,
        fullTrust: info.fullTrust,
        profile: profile,
        profileDir: dirs.profile(profile),
        home: home(),
        state: daemonFile(profile),
      },
      parsed.flags
    );
    return;
  }

  if (cmd === "stop") {
    emit(await stopDaemon(profile), parsed.flags);
    return;
  }

  // 关浏览器：electron 宿主必须自己退（退之前要保存会话 cookie），
  // 只有 edge 引擎才按 pid 去杀。
  if (cmd === "close-browser") {
    var alive = await readInfo(profile);
    if (alive) {
      if (alive.engine === "electron") {
        emit(await stopDaemon(profile,alive,"close-browser"), parsed.flags);
        return;
      }
    }
    var proc = await import("../src/proc.mjs");
    emit(await proc.closeBrowser(profile), parsed.flags);
    return;
  }

  if (cmd === "restart") {
    const stopped=await stopDaemon(profile);
    if(!stopped.ok){emit(stopped,parsed.flags);return;}
    var ni = await ensureDaemon(profile, boot);
    emit({ ok: true, port: ni.port, pid: ni.pid, profile: profile, fullTrust:ni.fullTrust }, parsed.flags);
    return;
  }

  var args;
  try {
    args = parsed.steps ? { steps: parsed.steps,goal:parsed.flags.goal,agent:parsed.flags.agent,ifVersion:parsed.flags["if-version"] } : buildArgs(cmd, parsed);
    for(const key of ["if-version",...(cmd==="context"?["since","limit"]:[])]) {
      const n=parsed.flags[key];
      if(n!==undefined && (!Number.isSafeInteger(n) || n<0))throw Error("--"+key+" 需要非负整数。");
    }
    // Relative paths belong to the caller, not the long-lived browser process.
    for (const step of parsed.steps || [{cmd,args}]) {
      const a = step.args;
      if(step.cmd==="verify" || step.cmd==="memory"){
        const json=file=>{
          if(!file || fs.statSync(file).size>512000)throw Error("需要 500 KB 以内的 JSON 文件。");
          return JSON.parse(fs.readFileSync(file,"utf8").replace(/^\uFEFF/,""));
        };
        if(step.cmd==="verify"){
          a.file??=".pagehand/verify.json";
          a.data=json(a.file);
          if(!a.url && /^\.\.?\//.test(a.data.url))a.url=pathToFileURL(path.resolve(path.dirname(a.file),a.data.url)).href;
          if(a.out){
            if(!/\.json$/i.test(a.out) || fs.existsSync(a.out) || !fs.statSync(path.dirname(a.out)).isDirectory())throw Error("请指定新的报告 .json 文件。");
            a.out=path.resolve(a.out);
          }
        }else if(a.params)a.values=json(a.params);
      }
      if (["kb","task"].includes(step.cmd)) {
        const read=(file)=>{
          if(!file || fs.statSync(file).size>512000)throw Error("输入文件缺失或超过 500 KB。");
          return fs.readFileSync(file,"utf8").replace(/^\uFEFF/,"");
        };
        if(a.rules)a.rules=JSON.parse(read(a.rules));
        if(step.cmd==="kb" && a.action==="import"){a.source=read(a.name);delete a.name;}
        if(a.input){a.source=read(a.input);delete a.input;}
        if(a.params){a.values=JSON.parse(read(a.params));delete a.params;}
        if(a.out || step.cmd==="kb" && a.action==="export"){
          const ext=step.cmd==="kb" && a.action==="export"?".json":step.cmd==="task" && a.action==="results"?".csv":"";
          if(!ext || !a.out?.toLowerCase().endsWith(ext))throw Error("请用 --out 指定新的分享 .json 或结果 .csv 文件。");
          a.out=path.resolve(a.out);
          if(fs.existsSync(a.out))throw Error("文件已存在，请换名导出。");
        }
      }
      if (step.cmd === "upload" && a.files) a.files = a.files.map(f => path.resolve(f));
      if (step.cmd === "download") {
        if (a.out) a.out = path.resolve(a.out);
        if (a.dir) a.dir = path.resolve(a.dir);
      }
      if (step.cmd === "replay" && a.params && a.execute) {
        let raw;
        try { raw=fs.readFileSync(a.params,"utf8").replace(/^\uFEFF/,""); }
        catch { throw new Error("找不到参数文件或没有读取权限，也可在「更多 → 我的示范」直接填入本次参数。"); }
        try { a.values = JSON.parse(raw); } catch { throw new Error("参数文件需要有效的 UTF-8 JSON。"); }
        delete a.params;
      }
    }
  } catch (error) {
    emit({ ok: false, error: "bad-args", message: error.message }, parsed.flags);
    return;
  }

  if(["verify","memory","task","run","replay","wait","upload","download"].includes(cmd))boot.timeoutMs=18000000;
  var result = await rpc(profile, cmd, args, boot);
  if(cmd==="verify" && args.out){
    const report=result.ok?result.data:result;
    try{
      fs.writeFileSync(args.out,JSON.stringify(report,null,2)+"\n",{flag:"wx",mode:0o600});
      report.report=args.out;
    }catch(e){result={ok:false,error:"save-failed",message:"验收后保存报告失败，勿重复触发页面动作。"+e.message,report};}
  }
  if(["kb","task"].includes(cmd) && args.out && result.ok && typeof result.data?.content==="string") {
    try{
      fs.writeFileSync(args.out,result.data.content,{flag:"wx",mode:0o600});
      delete result.data.content;
      result.data.path=args.out;
    }catch(e){result={ok:false,error:"save-failed",message:"导出失败，请检查目录权限与文件名。"+e.message};}
  }
  emit(result, parsed.flags);
}

main().catch(function (error) {
  process.stdout.write(
    JSON.stringify({ ok: false, error: error.code==="mode-conflict" ? error.code : "cli-crashed", message: String((error && error.message) || error) }, null, 2) + "\n"
  );
  process.exit(1);
});
