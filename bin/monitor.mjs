import {rpc} from "../src/client.mjs";
import {readFileSync} from "node:fs";
// Only the bundled fixture has simulated network delay. The regular run path
// never delays input for an animation or waits for the toolbar to paint.
const version=JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8")).version;
const steps=[
  {cmd:"open",args:{url:new URL("../tests/monitor.html",import.meta.url).href,step:"打开东区工单台"}},
  {cmd:"fill",args:{target:"#ticket",text:"1002",step:"填写工单号"}},
  {cmd:"click",args:{target:"#lookup",step:"查询工单"}},
  {cmd:"wait",args:{selector:"#found",step:"等待工单记录",timeout:20000}},
  {cmd:"click",args:{target:"#history",step:"查看处理记录"}},
  {cmd:"wait",args:{selector:"#arrived",step:"等待读取处理记录",timeout:20000}},
  {cmd:"click",args:{target:"#report",step:"生成本地摘要"}},
  {cmd:"wait",args:{selector:"#summary",step:"等待摘要生成",timeout:20000}},
  {cmd:"text",args:{target:"#summary",step:"读取工单摘要"}}
];
const result=await rpc("watch07","run",{goal:"查看东区工单的处理进度",steps},
  {version,engine:"electron",headless:process.argv.includes("--headless"),timeoutMs:18000000});
if(result.ok){
  console.log(result.data.results.at(-1).text);
}else{
  console.log(result.message || result.error);
  if(result.error==="human-intervention")console.log("已保留当前页面。要重新演示，请在窗口恢复自动化，再打开 monitor.cmd。");
  process.exitCode=1;
}
