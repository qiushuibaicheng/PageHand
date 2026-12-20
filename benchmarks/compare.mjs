// Run at the repository root. No accounts or external sites are needed.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";

const exec = promisify(execFile);
const html = await readFile("tests/team.html");
const sample = "skill/pagehand/";
const ids = (await readFile(sample+"team-list.csv","utf8")).trim().split(/\r?\n/).slice(1);
assert.deepEqual(ids, [...Array.from({length:15}, (_,n)=>String(1001+n)), "0017","1002","9999","8888","7777"]);
const card = JSON.parse(await readFile(sample+"team-sample.json","utf8"));
const work = await mkdtemp(path.join(os.tmpdir(),"pagehand-compare-"));
const space = "PageHand comparison " + Date.now();
const server = http.createServer((req,res)=>{
  if (req.url !== "/team.html") return res.writeHead(404).end();
  res.writeHead(200,{"Content-Type":"text/html; charset=utf-8"}).end(html);
});
await new Promise((resolve,reject)=>server.once("error",reject).listen(0,"127.0.0.1",resolve));
const url = "http://127.0.0.1:"+server.address().port+"/team.html";
const options = {windowsHide:true, maxBuffer:2**20};
let number = 0;
async function ph(...args) {
  const config = {...options, env:{...process.env,PH_HOME:path.join(work,"ph")}};
  const argv = ["bin/ph.mjs",...args,"--profile","bench","--compact","--raw"];
  const t = performance.now();
  const {stdout} = await exec(process.execPath,argv,config);
  const ms = Math.round(performance.now()-t);
  const {ok,data} = JSON.parse(stdout);
  assert.equal(ok,true);
  return {ms,data};
}
async function ego(code, mode="use") {
  const file = path.join(work,"round-"+(++number)+".mjs");
  const header = "const task = await "+(mode==="create"?"create":"use")+"TaskSpace("+JSON.stringify(space)+");\n";
  const guard = "if (await page.url() !== "+JSON.stringify(url)+") throw Error('Unexpected URL');\n";
  const setup = mode==="finish" ? "" : 'const page=task.page("p1");\n'+(mode==="use"?guard:"");
  await writeFile(file,header+setup+code);
  const argv = ["nodejs","-e","await import('"+pathToFileURL(file).href.replaceAll("'","%27")+"')"];
  const t = performance.now();
  const {stdout,stderr} = await exec("ego-browser",argv,options);
  const ms = Math.round(performance.now()-t);
  if ((stdout+stderr).includes("user_control")) throw Error("User took over Ego Lite");
  const line = (stdout+'\n'+stderr).split(/\r?\n/).find(x=>x.startsWith("DATA="));
  if (!line && mode!=="finish") throw Error("Check Ego Lite task space "+space);
  return {ms,data:line && JSON.parse(line.slice(5))};
}
const report = expr=>'console.log("DATA="+JSON.stringify('+expr+'));';
const snap = report('await page.snapshot({scope:"full_page"})');
const query = id => 'await page.fill("loc=css:#ticket",'+JSON.stringify(id)+');await page.click("loc=css:#search");\n';
const cells = 'await page.evaluate(()=>[...document.querySelectorAll("#grid tbody tr")].map(tr=>[...tr.cells].map(c=>c.innerText)))';
const results = {snap:{pagehand:[],ego:[]},query:{pagehand:[],ego:[]}};
const expected = {"1001":"处理中","0017":"已完成","1002":"待处理"};
async function trial(test, tool, id) {
  const first = "#grid tbody tr:first-child td:";
  const {ms,data} = tool==="pagehand"
    ? test==="snap" ? await ph("snap") : await ph("run","fill","#ticket",id,"::","click","#search",
        "::","text",first+"first-child","::","text",first+"last-child")
    : await ego(test==="snap" ? snap : query(id)+report('await page.evaluate(()=>["first-child","last-child"].map(s=>document.querySelector("#grid tbody tr:first-child td:"+s).innerText))'));
  if (test==="snap") {
    const text = typeof data==="string" ? data : JSON.stringify(data);
    for (const needle of ["工单号","查询","待处理","9001"]) assert.ok(text.includes(needle), tool+' snapshot missing '+needle+' / '+text.slice(0,300));
  } else {
    assert.deepEqual(tool==="pagehand" ? data.results.slice(-2).map(x=>x.text) : data,[id,expected[id]]);
  }
  return ms;
}

console.error("Synthetic task:",space,"| Temporary files:",work);
try {
  await ph("open",url);
  const first = await ego("await page.goto("+JSON.stringify(url)+");\n"+snap,"create");
  assert.match(first.data,/工单号/);
  assert.match(first.data,/查询/);
  const verified = (await ph("verify",sample+"verify.example.json","--url",url)).data;
  assert.equal(verified.passed,true);
  assert.equal(verified.results.flatMap(x=>x.checks??[]).filter(x=>x.pass).length,5);
  const receipt = (await ego(query("1002")+report('[await page.evaluate(()=>document.querySelector("#team").innerText),'+cells+']'))).data;
  assert.deepEqual(receipt,["东区",[["1002","安装打印机","待处理"],["9001","硬盘扩容","已完成"]]]);
  for (const test of ["snap","query"]) {
    for (const tool of ["pagehand","ego"]) await trial(test,tool,"1002"); // discarded warm-up
    for (let i=0;i<10;i++) {
      const pair = i%2 ? ["ego","pagehand"] : ["pagehand","ego"];
      for (const tool of pair) results[test][tool].push(await trial(test,tool,i%2?"0017":"1001"));
    }
    console.error(test,JSON.stringify(results[test]));
  }
  card.route=url;
  const file=path.join(work,"card.json");
  await writeFile(file,JSON.stringify(card));
  await ph("kb","import",file,"--execute");
  await ph("task","allow",card.name,"--execute");
  const preview = (await ph("task","run",card.name,"--input",sample+"team-list.csv","--limit","1","--execute")).data;
  assert.equal(preview.remaining,18);
  const job = (await ph("task","resume",preview.id,"--execute")).data;
  assert.equal(job.remaining,0);
  assert.deepEqual(job.counts,{verified:16,duplicate:1,empty:1,ambiguous:1,mismatch:1});
  // Custom Ego adapter for a synchronous fixture. No retry or persistent checkpoint.
  const batch = (await ego('const ids='+JSON.stringify(ids)+';\n'+`
    const seen=new Set(), out=[];
    for(const id of ids) {
      if(seen.has(id)){out.push([id,"duplicate",null]);continue;}
      seen.add(id);
      if(await page.evaluate(()=>document.querySelector("#team").innerText)!=="东区") throw Error("Unexpected region");
      await page.fill("loc=css:#ticket",id);
      await page.click("loc=css:#search");
      const rows=`+cells+`;
      const match=rows.filter(row=>row[0]===id);
      if(rows.length===1 && rows[0][0]==="未找到记录") out.push([id,"empty",null]);
      else if(match.length!==1) out.push([id,match.length?"ambiguous":"mismatch",null]);
      else out.push([id,"verified",match[0].slice(1)]);
    }
  `+report("out"))).data;
  assert.deepEqual(batch,job.rows.map(x=>[x.input.工单号,x.state,x.state==="verified"?[x.values.事项,x.values.状态]:null]));
  assert.deepEqual(batch[1],["1002","verified",["安装打印机","待处理"]]);
  assert.deepEqual(batch[15],["0017","verified",["会议室投屏","已完成"]]);
  await ego("await task.finish({keep:[]});","finish");
  console.log(JSON.stringify({milliseconds:results,rows:batch},null,2));
} finally {
  server.close();
  server.closeAllConnections();
  await ph("stop");
}
