import {startReplay,enterStep} from "./progress.mjs";
import { startWatch, finishWatch, stopWatch } from "./outcome.mjs";
import { pageKey, atDemoStart, failWith, requiresReview, describeDemo, portableDemo } from "./activity.mjs";
import { ensurePage } from "./session.mjs";

const supported = new Set(["fill","select","check","click"]);

// Rebuild arguments from the small allowlist. Never execute arbitrary recorded
// commands, javascript, --force, paths, or the original values of form fields.
export async function replay(s,args,dispatch,plan) {
  const data = plan?.data || portableDemo(s.activity.read(args.name),s.pages.get(s.active)?.page.url());
  const params = [...new Set(data.steps.map(step=>step.param).filter(Boolean))];
  const review = data.steps.findIndex(step=>!supported.has(step.action));
  const summary={ ...describeDemo(data),params };
  if(!data.steps.length) throw failWith("empty-recording","这份示范没有动作，请打开「更多 → 我的示范」选择可用记录。");
  if (!args.execute) {
    const onStartPage=atDemoStart(data,s.pages.get(s.active)?.page.url());
    return {...summary,preview:true,steps:data.steps,onStartPage,route:data.hash || undefined,
      next:onStartPage?undefined:"当前不在起始页。先核对授权和已有标签，回到示范页面并核对控件后再执行。"};
  }
  s.activity.assertFree();
  if(!plan)startReplay(s.activity,data,args.goal);
  if (review>=0 || summary.manualAt) throw failWith("review-required","第 "+(summary.manualAt || review+1)+" 步需人工处理。请按预览分段操作，未执行本流程。");
  const values=Object.create(null);
  const supplied=args.values || {};
  for(const {key,label} of summary.fields) {
    const unique=summary.fields.filter(f=>f.label===label).length===1;
    const value=Object.hasOwn(supplied,key)?supplied[key]:unique && Object.hasOwn(supplied,label)?supplied[label]:undefined;
    if(typeof value!=="string" || !value.trim()) throw failWith("missing-param","请填写「"+label+"」("+key+")。可在「更多 → 我的示范」直接输入，或用 --params 提供字符串。");
    values[key]=value;
  }
  const {page} = await ensurePage(s);
  if (!atDemoStart(data,page.url())) throw failWith("wrong-page","请先打开示范的起始页并核对内容。");
  const wc = page.wc;
  const dbg = wc.debugger;
  if (!dbg.isAttached()) throw failWith("no-debugger","无法保护回放过程，请关闭开发者工具后重试。");
  let blocked = "";
  const chooser = (_,method) => { if (method === "Page.fileChooserOpened") blocked = "选择文件"; };
  const download = (event,item,source) => {
    if (source === wc) { event.preventDefault(); blocked = "下载"; }
  };
  const ses = wc.session;
  await dbg.sendCommand("Page.setInterceptFileChooserDialog",{enabled:true});
  dbg.on("message",chooser);
  ses.on("will-download",download);
  try {
    const result=await executeSteps(s,args,data,summary,params,values,page,dispatch,()=>blocked,plan);
    if(plan && result.ok!==false)return {...result,...await plan.finish()};
    if(result.ok===false) return result;
    const watch=page.replayWatch;
    if(!watch) return result;
    const keys=summary.fields.filter(f=>/编号|工单号|单号|号码|编码|id\b|ticket|order|code|number/i.test(f.label+" "+f.target));
    const identity=keys.length===1?keys[0]:summary.fields[0];
    s.activity.setProgress({...s.activity.progress,waiting:true,active:null,message:"核对本次网页返回的文字"});
    const outcome=await finishWatch(page,watch,{values:identity?[values[identity.key]]:[]});
    return {...result,...outcome};
  } finally {
    await plan?.cleanup();
    if (page.replayWatch) {page.replayWatch=null; await stopWatch(page);}
    ses.off("will-download",download);
    dbg.removeListener("message",chooser);
    if (!wc.isDestroyed()) {
      if (dbg.isAttached()) await dbg.sendCommand("Page.setInterceptFileChooserDialog",{enabled:false});
      await page.evaluate(()=>{ delete window.__phPlayback; }).catch(()=>{});
    }
  }
}

async function executeSteps(s,args,data,summary,params,values,page,dispatch,blocked,plan) {
  const results = [];
  for (const [index,step] of data.steps.entries()) {
    const target = step.target;
    try {
      await s.activity.checkpoint();
      if(!plan)enterStep(s.activity,index);
      else s.activity.setProgress({...s.activity.progress,phase:step.action==="click"?"点击查询":"填写查询条件",substep:index+1,subcount:data.steps.length});
      if (s.active !== page.id || pageKey(page.url()) !== step.page || new URL(step.page).origin !== new URL(data.start).origin) {
        throw failWith("wrong-page","当前站点、路径或标签不符合示范。");
      }
      if (typeof target !== "string" || !target || target.length>250 || /^(@|text=|e\d+$|f\d+:)/.test(target)) throw failWith("bad-target","录制目标无效。");
      if (["fill","select"].includes(step.action) && !params.includes(step.param)) throw failWith("missing-param","缺少字段参数。");
      await page.waitForSelector(target,{timeout:args.timeout || 4000, interrupt:true});
      const field = await page.evaluate(sel => {
        window.__phPlayback ||= {active:true};
        const nodes = document.querySelectorAll(sel);
        if (nodes.length !== 1) return null;
        const el = nodes[0];
        return {
          type:el.type || "", tag:el.localName,
          sensitive:/password|passcode|passwd|one-time|otp|credit|cc-|token|验证码|口令|密码|密钥|短信|cvv|pin\b/i
            .test([el.type,el.name,el.id,el.autocomplete,el.placeholder,el.getAttribute("aria-label")].join(" ")),
          label:(el.getAttribute("aria-label") || el.title || (el.localName === "input" ? "" : el.innerText) || "")
            .replace(/\s+/g," ").trim().slice(0,70),
          submit:(!!el.form && el.type === "submit") || el.hasAttribute("download") || el.target === "_blank",
          disabled:el.disabled || el.getAttribute("aria-disabled") === "true"
        };
      },target);
      if (!field || field.disabled || field.tag !== step.tag || field.type !== step.type || field.sensitive ||
          field.type === "file" || field.submit || (step.action === "check" && field.type !== "checkbox") ||
          (step.action === "select" && field.tag !== "select") ||
          (step.action === "fill" && !["text","search","email","tel","url","number","textarea"].includes(field.type)) ||
          (step.action === "click" && (!field.label || field.label !== step.label || requiresReview(field.label)))) {
        throw failWith("review-required","页面控件不唯一、已变化或需要人工确认。请重新读取页面。");
      }
      if (s.active !== page.id || pageKey(page.url()) !== step.page) throw failWith("wrong-page","页面已变化。");
      const stepArgs = { target };
      if (step.action === "fill") stepArgs.text = values[step.param];
      if (step.action === "select") stepArgs.value = values[step.param];
      if (step.action === "check") stepArgs.off = !step.checked;
      if (blocked()) throw failWith("review-required","回放需要人工确认文件操作。");
      if(s.activity.hold)await s.activity.checkpoint();
      if(plan)await plan.before(index);
      else if(index===data.steps.length-1) page.replayWatch=await startWatch(page,{...args,verify:args.verify || data.verify});
      s.activity.assertFree();
      const result = await dispatch(step.action,stepArgs);
      const dialog = await page.evaluate(()=>window.__phPlayback?.requested) || blocked();
      if (dialog) throw failWith("review-required","回放遇到 " + dialog + "，已停止，未授权文件操作或确认弹窗。");
      if (result?.ok === false) return { ...result,failedStep:index+1,results };
      results.push({step:index+1,action:step.action});
      if(!plan)s.activity.setProgress({...s.activity.progress,done:index+1});
    } catch (e) {
      return {ok:false, error:e.code==="confirmation-declined"?"review-required":e.code || "replay-failed",failedStep:index+1,results,message:e.message};
    }
  }
  return {...summary,results,completed:results.length,next:"请用 snap、text 或 count 核对业务结果。"};
}
