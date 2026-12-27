// Repeatable CLI benchmark. Only uses our offline fixture and an isolated profile.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';

const cli = fileURLToPath(new URL('../bin/ph.mjs', import.meta.url));
const page = new URL('../tests/fixture.html', import.meta.url).href;
const env = { ...process.env, PH_HOME: fs.mkdtempSync(path.join(os.tmpdir(), 'ph-bench-')) };
const samples = Math.max(3, Number(process.argv[2]) || 10);
const ph = (...args) => JSON.parse(execFileSync(process.execPath, [cli, ...args, '--compact', '--profile', 'bench', '--headless'], {
  env, windowsHide: true, timeout: 60000, encoding: 'utf8'
}));
function stats(values) {
  const sorted = values.slice().sort((a,b) => a-b);
  const mid = Math.floor(sorted.length / 2);
  return {medianMs:Math.round((sorted[mid]+sorted[sorted.length-1-mid])/2),p95Ms:Math.round(sorted[Math.ceil(sorted.length*.95)-1])};
}
function bench(batched) {
  const times = [], split = [[],[],[],[]];
  for (let i = -1; i < samples; ++i) {
    const term = '工单' + i;
    const actions = [['fill','#kw',term],['click','#do-search'],['wait','--text','已按「'+term+'」搜索','--timeout','2000'],['snap','--limit','12']];
    let result;
    const start = performance.now();
    if (batched) {
      const data=ph('run', ...actions.flatMap((step,n)=>n?['::',...step]:step));
      result=data.results.at(-1);
    } else {
      for (const [n,step] of actions.entries()) {
        const at = performance.now();
        result=ph(...step);
        if(i>=0) split[n].push(performance.now()-at);
      }
    }
    const duration = performance.now()-start;
    assert.ok(result.text.includes('已按「'+term+'」搜索'), '未观察到本轮查询结果');
    if(i>=0)times.push(duration);
  }
  return {samples, ...stats(times), ...(!batched?{stepMedianMs:split.map(s=>stats(s).medianMs)}:{})};
}
try {
  ph('open',page);
  console.log('single',JSON.stringify(bench(false)));
  if (!process.argv.includes('--single')) console.log('batch', JSON.stringify(bench(true)));
} finally {
  ph('stop');
  if (path.dirname(env.PH_HOME)===path.resolve(os.tmpdir()) && path.basename(env.PH_HOME).startsWith('ph-bench-')) {
    fs.rmSync(env.PH_HOME,{recursive:true,force:true,maxRetries:8,retryDelay:130});
  }
}
