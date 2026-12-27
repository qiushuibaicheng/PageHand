import {fileURLToPath} from "node:url";
import {assetURL} from "./assets.mjs";

const monitorSteps=[
  {cmd:"open",args:{url:assetURL("monitor.html").href,step:"打开东区工单台"}},
  {cmd:"fill",args:{target:"#ticket",text:"1002",step:"填写工单号"}},
  {cmd:"click",args:{target:"#lookup",step:"查询工单"}},
  {cmd:"wait",args:{selector:"#found",step:"等待工单记录",timeout:20000}},
  {cmd:"click",args:{target:"#history",step:"查看处理记录"}},
  {cmd:"wait",args:{selector:"#arrived",step:"等待读取处理记录",timeout:20000}},
  {cmd:"click",args:{target:"#report",step:"生成本地摘要"}},
  {cmd:"wait",args:{selector:"#summary",step:"等待摘要生成",timeout:20000}},
  {cmd:"text",args:{target:"#summary",step:"读取工单摘要"}}
];

export const exercises = [
  {name:"handoff", profile:"handoff09", title:"跨标签接管，查看人工修改和回执"},
  {name:"record", profile:"demo05", title:"录制并复用单次工单查询"},
  {name:"team", profile:"coach06", title:"创建团队示范"},
  {name:"member", profile:"member06", title:"审查并复用团队任务"},
  {name:"verify", profile:"practice08", title:"自动验收本地工单页"},
  {name:"monitor", profile:"watch07", title:"跟踪九步操作，练习暂停和接管"}
];

export function demoCommand({pos, flags}) {
  const item = exercises.find(x => x.name === pos[1]);
  if (!item || pos.length !== 2) throw Error("请用 ph demo 查看可用的本地练习。");
  for (const key of Object.keys(flags)) {
    if (!["headless","raw","compact","pretty"].includes(key))
      throw Error("练习使用固定的独立身份，不支持 --" + key + "。");
  }
  const options = {...flags, profile:item.profile, engine:"electron"};
  if (item.name === "monitor")
    return {pos:["run"], steps:structuredClone(monitorSteps), flags:{...options, goal:"查看东区工单的处理进度"}};
  if (item.name === "verify")
    return {pos:["verify",fileURLToPath(assetURL("verify.example.json"))], flags:options};
  const page = {handoff:"handoff",record:"demo",team:"team",member:"team"}[item.name];
  return {pos:["open",assetURL(page+".html").href], flags:options};
}
