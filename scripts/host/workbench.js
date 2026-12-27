(() => {
  const desk=$("desk"),view=$("kb-view"),list=$("kb-list"),flash=$("kb-flash");
  let chosen,searchId=0,working=false;
  function note(msg,good=false){
    flash.hidden=!msg;flash.replaceChildren();
    flash.classList.toggle("good",good);flash.textContent=msg;
  }
  async function work(cmd,action,args={}){
    const reply=await api.work(cmd,{action,...args});
    if(reply?.ok===false)throw Error(reply.message || reply.error);
    return reply;
  }
  const safely=fn=>async event=>{
    const button=event?.currentTarget;
    if(button?.tagName==="BUTTON")button.disabled=true;
    note("");
    try{await fn(event);}
    catch(e){note(e.message);}
    finally{if(button?.tagName==="BUTTON")button.disabled=false;}
  };
  const go=(parent,text,fn,primary=false,id)=>{
    const b=button(parent,text,safely(fn),id);
    if(primary)b.className="go";
    return b;
  };
  const box=()=>add(view,"div",null,"kb-card");
  const buttons=p=>add(p,"div",null,"kb-actions");
  function title(tag,text,sub){
    view.replaceChildren();view.scrollTop=0;
    add(view,"div",tag,"kb-mark");add(view,"h1",text);
    if(sub)add(view,"p",sub);
  }
  const line=(p,k,v,warn=false)=>{
    const row=add(p,"div",null,"kb-row");
    add(row,"span",k);add(row,"span",v,warn?"warn":"");
  };
  const choose=(p,id,label,options)=>{
    const l=add(p,"label",label);l.htmlFor=id;
    const select=add(p,"select");select.id=id;
    for(const [text,value] of options)add(select,"option",text).value=value;
    return select;
  };
  function highlight(){
    for(const b of list.querySelectorAll("button"))b.classList.toggle("active",b.dataset.name===chosen);
  }
  async function refresh(){
    const seq=++searchId;
    const result=await work("kb","search",{name:$("kb-search").value,limit:200});
    if(searchId!==seq)return;
    list.replaceChildren();
    $("kb-profile").textContent="本机身份　"+result.profile;
    add(list,"small",result.total?"匹配 "+result.total+" 条"+(result.total>200?" · 仅显示前 200 条":""):"没有匹配的条目");
    if(result.invalid)add(list,"p",result.invalid+" 个条目格式异常，已跳过。","warn");
    for(const item of result.items){
      const b=go(list,item.name,()=>show(item.name));
      b.dataset.name=item.name;
      add(b,"small",(item.kind==="page"?"页面":item.allowed?"查询 · 已启用":"查询 · 待启用")+(item.here?"　当前页":""));
      if(item.matched.length)add(b,"small","匹配　"+item.matched.join("、"));
    }
    highlight();
  }
  async function open(showContext=false){
    await work("desk","open",{open:true});
    desk.hidden=false;note("");chosen=null;
    $("kb-search").value="";
    if(showContext===true)return Promise.all([refresh(),timeline()]);
    title("团队复用","找到同事教过的操作","按业务名、常用说法或控件名搜索。每个身份有自己的知识库。");
    const intro=box();
    add(intro,"h2","第一次使用");
    add(intro,"p","收到同事的 JSON 文件？先点「导入文件」，核对业务地址和范围，再用自己的账号启用查询。");
    add(intro,"p","要教给同事？先回网页录制一次输入和查询，停止后选「从示范创建」。也可以单独收录页面，让 AI 知道去哪里找控件。");
    add(intro,"p","分享前检查地址、定位、字段名和部门信息。自己的查询参数、结果和授权留在当前身份下。");
    await refresh();
  }
  async function close(){await work("desk","close",{open:false});desk.hidden=true;}
  function explain(card){
    const d=card.data;
    title((d.kind==="page"?"页面索引":"查询任务")+"　/　"+(card.preview?"预览":card.allowed?"本身份已启用":d.kind==="task"?"尚未启用":"仅供查找"),d.name,card.summary);
    const spec=box();
    line(spec,"限定页面",d.route);
    if(d.tags.length)line(spec,"业务别名",d.tags.join("、"));
    if(d.rules){
      line(spec,"范围",d.rules.scope+"　=　"+d.rules.equals);
      line(spec,"输入 → 编号列",d.rules.key+" → "+d.rules.id);
      line(spec,"结果区域",d.rules.root+"　"+d.rules.columns.join("、"));
      if(d.rules.constraints)line(spec,"参数规则",JSON.stringify(d.rules.constraints));
    }
    for(const c of d.controls)line(spec,c.label+(c.blocked?" · 仅人工":""),c.target || "需现场定位",c.blocked);
    line(spec,"版本",card.revision.slice(0,12));
    const details=add(spec,"details");add(details,"summary","查看完整分享内容");
    add(details,"pre",JSON.stringify(d,null,2));
    return spec;
  }
  async function create(task){
    const v=await work("kb","inspect");
    chosen=null;highlight();
    title("添加知识",task?"从示范创建查询":"收录当前页面",v.route);
    const f=box();
    if(task && !v.demos.length){
      add(f,"h2","这里还没有可用的示范");
      add(f,"p","请返回网页，点「教 AI」，填写查询条件并点击查询，再点「完成」。");
      go(f,"返回网页",close,true);return;
    }
    const demos=task?choose(f,"kb-demo","查询示范",v.demos.map(x=>[x.name+" · "+x.count+" 步",x.name])):null;
    const name=field(f,"kb-name",task?"任务名":"页面名");
    name.placeholder=task?"例如 东区工单进度":"例如 服务台";
    const tags=field(f,"kb-tags","业务别名（可选，用逗号分隔）");
    tags.placeholder="例如 查工单，派单进度";
    const r=v.rules;
    let read=()=>undefined;
    if(task){
      add(f,"p","核对范围标记和结果列。选择准确、稳定的部门或租户文字，不能使用个人姓名。");
      const pair=add(f,"div",null,"kb-pair");
      const input=(id,label,key)=>field(add(pair,"div"),"kb-"+id,label,r[key] || "");
      const scope=input("scope","范围定位（如 #team）","scope"),equals=input("equals","要求显示的范围","equals");
      const root=input("root","结果区域（如 #grid）","root");
      const format=choose(add(pair,"div"),"kb-format","结果类型",[["表格","table"],["分隔文本","parts"]]);
      format.value=r.format;
      const key=input("key","作为主键的输入名","key"),id=input("id","编号列名","id");
      const columns=field(f,"kb-columns","要核对的列（含编号，逗号分隔）",r.columns.join("，"));
      const empty=field(f,"kb-empty","空结果提示",r.empty);
      const more=add(f,"details");add(more,"summary","参数规则与分隔符");
      const type=choose(more,"kb-type","主键格式",[["非空文本","text"],["纯数字，保留前导零","digits"],["字母、数字、下划线或短横线","code"]]);
      const digits=field(more,"kb-size","固定长度（可选）");
      const sep=field(more,"kb-sep","分隔文本使用的符号",r.separator || "·");
      read=()=>({scope:scope.value,equals:equals.value,root:root.value,format:format.value,key:key.value,id:id.value,empty:empty.value,
        columns:columns.value.split(/[,，]/).map(s=>s.trim()),separator:sep.value,
        constraints:{[key.value]:{type:type.value,...(digits.value?{min:Number(digits.value),max:Number(digits.value)}:{})}}});
    }else add(f,"p","将收录 "+v.controls.length+" 个控件。请先预览并检查，确认内容适合保存。");
    go(buttons(f),"预览内容",async()=>{
      const args={name:name.value.trim(),tags:tags.value,from:demos?.value,rules:read()};
      await previewSave(task?"task":"kb",task?"teach":"capture",args,()=>create(task));
    },true,"kb-preview");
  }
  async function previewSave(cmd,action,args,back){
    const card=await work(cmd,action,args);
    explain(card);
    const confirm=box();
    let rename;
    if(action==="import"){
      rename=field(confirm,"kb-rename","本地名称（重名时可改）",card.data.name);
      rename.maxLength=40;
      add(confirm,"small","修改名称后，点击确认将先刷新预览。");
    }
    const actions=buttons(confirm);
    if(back)go(actions,"返回",back);
    go(actions,action==="import"?"确认导入":"保存到本机",async()=>{
      if(rename && rename.value.trim()!==card.data.name)return previewSave(cmd,action,{...args,as:rename.value.trim()},back);
      const saved=await work(cmd,action,{...args,revision:card.revision,execute:true});
      $("kb-search").value="";
      await refresh();await show(saved.data.name);
      note(saved.data.kind==="task"?"已保存。本身份需要单独启用，启用前请检查页面和查询用途。":"已收录，现可按业务词查找。",true);
    },true,"kb-save");
  }
  async function exportFile(cmd,action,args){
    const result=await work(cmd,action,args);
    note("已保存　"+result.path+"　",true);go(flash,"打开所在位置",()=>work("reveal"));
  }
  async function show(name){
    const card=await work("kb","show",{name});
    const d=card.data;
    chosen=name;highlight();explain(card);
    if(card.allowed){
      const shortcut=buttons(view);
      go(shortcut,"填写查询清单",()=>{$("kb-entries").scrollIntoView({block:"center"});$("kb-entries").focus();},true);
      const spec=view.querySelector(".kb-card");view.insertBefore(shortcut,spec);
    }
    const tools=box(),actions=buttons(tools);
    go(actions,"核对当前页",async()=>{
      const r=await work("kb","check",{name});
      note("未匹配 "+r.missing.length+" 项 "+r.missing.join("、")+"　可恢复定位 "+r.repairs.length+" 项 "+r.repairs.map(x=>x.from+" → "+x.to).join("，"),!r.missing.length);
    });
    go(actions,"导出分享文件",()=>exportFile("kb","export",{name,revision:card.revision}),false,"kb-export");
    if(d.kind==="task"){
      go(actions,card.allowed?"停用任务":"核对并启用",async()=>{
        await work("task",card.allowed?"revoke":"allow",{name,execute:true,revision:card.revision});
        await refresh();await show(name);note(card.allowed?"本身份已停用。":"已为本身份启用当前版本。",true);
      },!card.allowed,"kb-grant");
      if(!card.allowed)add(tools,"p","请确认当前账号和部门正确，且这些控件只用于查询。启用仅在本身份生效，不会发起查询。");
      else runForm(card);
    }
    add(tools,"small","分享前请展开完整内容，检查内网地址、控件和业务范围。");
  }

function runForm(card,seed={}){
    const d=card.data,fields=d.inputs.map(x=>x.field);
    const f=box();
    add(f,"h2","查询清单");
    add(f,"p",fields.length===1?"每行填一个"+fields[0]+"，也可选择 UTF-8 CSV。":"请粘贴或选择带表头的 UTF-8 CSV。表头为 "+fields.join(","));
    const picker=add(f,"input");picker.type="file";picker.accept=".csv,.json,.txt";picker.id="kb-sheet";
    const entries=add(f,"textarea");entries.id="kb-entries";entries.setAttribute("aria-label","查询输入");
    entries.value=seed.source || "";entries.placeholder=fields.join(",");
    picker.onchange=safely(async()=>{
      const file=picker.files[0];if(!file)return;
      entries.value="";
      if(file.size>512000)throw Error("请选择小于 500 KB 的列表。");
      entries.value=await file.text();
    });
    const pair=add(f,"div",null,"kb-pair");
    const column=choose(add(pair,"div"),"kb-field","还要检查哪个字段",[["只读出实际值",""],...d.rules.columns.map(x=>[x,x])]);
    column.value=seed.field || "";
    const expected=field(add(pair,"div"),"kb-expect","要求等于（可选）",seed.expect || "");
    go(buttons(f),"预览查询",()=>previewRun("run",{name:d.name,revision:card.revision,source:entries.value,field:column.value||undefined,expect:expected.value||undefined},card),true,"kb-run-preview");
    add(f,"small","最多 200 项。批次输入和结果明文保存在本人电脑，请按单位要求保管。");
  }
  async function previewRun(action,args,card){
    const x=await work("task",action,args);
    if(x.skipped)return resultView(x);
    title("执行前核对",x.task,x.summary);
    const f=box();
    line(f,"当前身份与范围",x.profile+" · "+x.scope);
    line(f,"目标页面",x.route);
    line(f,"输入总数",x.total+" 项，其中 "+x.duplicates+" 项重复");
    line(f,"本次待查",x.planned+" 项");
    line(f,"第一项",JSON.stringify(x.first));
    if(x.expect)line(f,"要求",x.expect.field+" = "+x.expect.value);
    if(x.repairs.length)line(f,"临时定位",x.repairs.map(r=>r.label+"　"+r.from+" → "+r.to).join("、"),true);
    add(f,"p","确认后交还控制并执行查询。点击网页或点「暂停查询」可中断，已完成的结果会保留。");
    const revision=latest.activity.revision,tab=latest.active;
    const launch=async limit=>{
      if(working)return;
      working=true;
      try{
        const result=await work("task",action,{...args,execute:true,limit,tab,humanRevision:revision,revision:x.revision});
        if(!result.stop || !latest.activity.paused){
          await open();resultView(result);
        }
      }catch(e){if(desk.hidden)await open();throw e;}
      finally{working=false;}
    };
    const actions=buttons(f);
    go(actions,"返回",async()=>{
      if(card){await show(card.data.name);$("kb-entries").value=args.source;$("kb-field").value=args.field||"";$("kb-expect").value=args.expect||"";}
      else await showBatch(x.id);
    });
    if(x.planned>1)go(actions,"只试 1 项",()=>launch(1),true,"kb-pilot");
    go(actions,"确认查询 "+x.planned+" 项",()=>launch(x.planned),x.planned===1,"kb-execute");
  }
  async function jobs(){
    const x=await work("task","jobs",{limit:200});chosen=null;highlight();
    title("本机记录","批次与异常","按新建顺序显示最近 200 批。续跑保留已核实的结果。");
    if(!x.items.length)add(box(),"p","还没有执行过查询。预览不会创建批次。");
    for(const j of x.items){
      const f=box();
      add(f,"h2",j.task+"　·　"+j.scope);
      add(f,"small",new Date(j.updated).toLocaleString()+"　"+j.id);
      add(f,"p",j.message);
      go(f,"查看结果",()=>showBatch(j.id));
    }
  }
  async function showBatch(name){resultView(await work("task","results",{name}));}
  function resultView(x){
    title("批次结果　/　"+x.profile+"　·　"+x.scope,x.task,x.message);
    const f=box();
    add(f,"small",x.id+"　·　版本 "+x.revision.slice(0,12)+"　·　"+new Date(x.updated).toLocaleString());
    if(x.expect)add(f,"p","要求　"+x.expect.field+" = "+x.expect.value);
    if(x.stop)add(f,"p","已停下，请先检查网页和对应项。"+(x.rows.find(r=>r.state===x.stop)?.message || x.stop),"warn");
    const actions=buttons(f);
    if(x.remaining)go(actions,"预览续跑",()=>previewRun("resume",{name:x.id}),true,"kb-continue");
    if(x.retry)go(actions,"预览重试及待查项",()=>previewRun("resume",{name:x.id,retry:true}));
    go(actions,"导出结果 CSV",()=>exportFile("task","results",{name:x.id,out:true}),false,"kb-report");
    const rows=box();rows.classList.add("kb-items");
    const table=add(rows,"table");table.id="kb-results";
    const head=add(table,"tr");
    for(const label of ["序号","参数","结果","返回值","说明"])add(head,"th",label);
    const states={verified:"已核实",duplicate:"重复",empty:"无记录",mismatch:"不符",ambiguous:"多条",pending:"待查",interrupted:"中断",timeout:"超时",denied:"权限不足",offline:"连接中断",failed:"页面失败",changed:"页面变化",scope:"范围变化"};
    const print=obj=>Object.entries(obj||{}).map(([k,v])=>k+" "+v).join(" · ");
    for(const r of x.rows){
      const tr=add(table,"tr",null,x.exceptions.includes(r.index)?"warn":"");
      for(const value of [r.index,print(r.input),states[r.state]||r.state,print(r.values)||"—",r.message || ""])add(tr,"td",value);
      if(r.at)add(tr.lastChild,"div",new Date(r.at).toLocaleString());
      if(r.repairs?.length)add(tr.lastChild,"div","临时定位　"+r.repairs.map(x=>x.from+" → "+x.to).join("、"));
    }
    if(x.exceptions.length){
      const toggle=go(actions,"只看异常",()=>{
        const active=toggle.textContent==="只看异常";
        for(const tr of [...table.rows].slice(1))tr.hidden=active && !tr.classList.contains("warn");
        toggle.textContent=active?"显示全部":"只看异常";
      },false,"kb-filter");
    }
  }
  window.showBatch=safely(async name=>{await open();await showBatch(name);});
  $("kb-search").oninput=safely(refresh);
  $("kb-teach").onclick=safely(()=>create(true));
  $("kb-capture").onclick=safely(()=>create(false));
  async function memories(){
    const data=await work("memory","list",{limit:150});
    const label=x=>x.level==="review"?"需要复核":x.level==="draft"?"草稿":x.reusable?"已核验 · 可带新参数复用":"已核验 · 仅供参考";
    title("本机经验　/　"+data.total+" 条",data.enabled?"自动学习已开启":"自动学习已关闭",
      "仅在当前身份保存。自动学习记录控件与核对方法，输入值和预期值每次重新提供。不会自动点击、共享或启用任务。");
    const top=box();
    const actions=buttons(top);
    go(actions,data.enabled?"关闭学习":"开启学习",async()=>{
      await work("memory",data.enabled?"off":"on");await memories();
    },false,"memory-toggle");
    go(actions,"刷新",memories);
    add(top,"small",data.folder);
    if(!data.items.length)add(top,"p","还没有经验。让 Agent 在查询后核对结果，或让 Agent 运行 ph demo verify 体验。");
    for(const item of data.items){
      const panel=box();
      add(panel,"div",label(item),"kb-mark");
      add(panel,"h2",item.name);
      add(panel,"small",item.site+"　·　记录成功 "+item.uses+" 次　·　"+new Date(item.updated).toLocaleString());
      const bar=buttons(panel);
      const detail=add(panel,"div");detail.hidden=true;
      go(bar,"查看方法",async()=>{
        if(!detail.hidden){detail.hidden=true;return;}
        const x=await work("memory","show",{name:item.id});
        detail.hidden=false;detail.replaceChildren();
        line(detail,"经验编号",item.id);
        line(detail,"当前页",x.samePage?"与来源地址一致":"与来源地址不同",!x.samePage);
        if(x.reference)line(detail,x.kind==="task"?"知识库任务":"示范",x.reference);
        const names={click:"点击",fill:"输入",check:"勾选",select:"选择",assert:"核对",count:"计数",text:"读取"};
        for(const [i,step] of x.steps.entries()){
          line(detail,(i+1)+"　"+(names[step.cmd] || step.cmd),step.target || step.checks.map(c=>c.target+" · "+Object.keys(c)[1]).join("，"));
        }
        add(detail,"p",x.next);
      },true);
      go(bar,"忘记",async()=>{
        bar.replaceChildren();
        go(bar,"确认忘记这条经验",async()=>{
          await work("memory","forget",{name:item.id,execute:true});await memories();note("已移除，未改动示范或团队任务。",true);
        });
        go(bar,"取消",memories);
      });
    }
  }
  $("kb-memory").onclick=safely(memories);
  function contextState(enabled,warning){
    if(typeof enabled!=="boolean")return;
    const icon=$("context-status"),entry=$("context-open"),toggle=$("context-toggle");
    const label=(enabled?"开":"关")+(warning?"!":"");
    const hint="操作记录已"+(enabled?"开启":"关闭")+"，点击查看时间线和管理记录"+(warning?"。"+warning:"");
    if(entry.title!==hint){
      icon.hidden=false;icon.textContent=label;
      icon.classList.toggle("warn",!!warning);
      entry.dataset.enabled=String(enabled);
      entry.title=hint;
      entry.setAttribute("aria-label",entry.title);
    }
    if(toggle && !toggle.hidden && toggle.dataset.enabled!==String(enabled)){
      toggle.dataset.enabled=String(enabled);
      toggle.textContent=enabled?"暂停记录":"开启记录";
      $("context-mode").textContent=enabled?"正在记录操作":"操作记录已关闭";
    }
  }
  async function timeline(){
    chosen=null;highlight();
    title("","操作时间线","Agent 接手时可查看当前身份的近期操作。页面提示仅供参考，请核对实际业务结果。");
    const state=view.querySelector(".kb-mark"),panel=add(view,"div"),bar=buttons(panel);
    state.id="context-mode";
    let data,filter="all",pending=false,limit=80;
    const reload=go(bar,"刷新",()=>load(),false,"context-refresh");
    const toggle=go(bar,"",()=>load(toggle.dataset.enabled==="true"?"off":"on"),false,"context-toggle");
    const clear=go(bar,"清空记录",()=>{confirm.hidden=false;cancel.focus();},false,"context-clear");
    const more=go(bar,"查看更早记录",()=>{limit=400;return load();},false,"context-more");
    const warning=add(panel,"div",null,"warn");
    const confirm=add(panel,"div",null,"context-confirm");
    add(confirm,"strong","清空当前身份的全部时间线？");
    add(confirm,"div","包括筛选之外的记录。清空后无法找回，网页操作不会撤销。");
    const actions=buttons(confirm);
    const cancel=go(actions,"取消",()=>{confirm.hidden=true;clear.focus();},false,"context-cancel");
    go(actions,"确认清空",()=>load("clear"),false,"context-confirm");
    const labels=new Map([["all","全部"],["human","人工"],["agent","Agent"],["page","页面"],["system","系统"]]);
    const filters=buttons(view),info=add(view,"small"),items=box();
    filters.id="context-filters";items.id="context-items";info.setAttribute("role","status");
    for(const [key,label] of labels){
      const b=go(filters,label,()=>{filter=key;draw();},false,"context-"+key);
      b.dataset.source=key;
    }
    function draw(){
      for(const b of filters.children)b.setAttribute("aria-pressed",String(b.dataset.source===filter));
      const rows=data.items.filter(x=>filter==="all" || x.source===filter).reverse();
      info.textContent="最近 "+data.items.length+" 条中显示 "+rows.length+" 条 · 最新在前"+
        (data.truncated || data.hasMore?" · 还有更早的记录":"")+(data.gap?" · 部分记录缺失，请重新核对页面":"");
      info.classList.toggle("warn",!!data.gap);
      items.replaceChildren();
      if(!rows.length)add(items,"div",data.items.length?"近期没有这类记录。":data.enabled?"还没有操作记录。":"记录已关闭，开启后会记录新的操作。");
      let session=data.session;
      for(const x of rows){
        if(session && x.session && x.session!==session)add(items,"div","更早的浏览器会话 · 标签编号可能重复","context-break");
        session=x.session;
        const row=add(items,"div",null,"context-item");
        const meta=add(row,"div",null,"context-meta");
        const source=labels.has(x.source)?x.source:"system";
        add(meta,"b",labels.get(source)).dataset.source=source;
        if(x.page)add(meta,"span","标签 "+x.page);
        add(meta,"small",new Date(x.at).toLocaleString("zh-CN",{hour12:false})+" · #"+x.version);
        add(row,"div",x.summary || x.action);
      }
    }
    async function load(action="list"){
      if(pending)return;
      pending=true;confirm.hidden=true;reload.disabled=true;
      toggle.hidden=clear.hidden=more.hidden=filters.hidden=items.hidden=true;
      delete toggle.dataset.enabled;
      state.textContent="正在读取记录…";info.textContent="";items.replaceChildren();
      try{
        let mutationError;
        if(action!=="list"){
          try{await work("context",action,action==="clear"?{execute:true}:{});}
          catch(err){mutationError=err.message;}
        }
        const result=await work("context","list",{limit});
        if(!panel.isConnected || desk.hidden)return;
        data=result;
        warning.textContent=data.warning || "";
        reload.dataset.version=String(data.version);reload.textContent="刷新";
        toggle.hidden=filters.hidden=items.hidden=false;clear.hidden=!data.items.length && !data.warning;
        more.hidden=!data.truncated || limit===400;
        contextState(data.enabled,data.warning);
        draw();
        if(mutationError)note(mutationError);
        else if(action==="clear")note("已清空时间线。",true);
      }catch(err){
        if(panel.isConnected){state.textContent="读取失败，请刷新重试。";throw err;}
      }finally{reload.disabled=false;pending=false;}
    }
    await load();
  }
  $("context-open").onclick=safely(()=>desk.hidden?open(true):timeline());
  $("kb-context").onclick=safely(timeline);
  $("kb-jobs").onclick=safely(jobs);
  $("kb-import").onclick=()=>{$("kb-file").value="";$("kb-file").click();};
  $("kb-file").onchange=safely(async()=>{
    const file=$("kb-file").files[0];
    if(!file)return;
    if(file.size>512000)throw Error("请选择小于 500 KB 的知识文件。");
    await previewSave("kb","import",{source:await file.text()},open);
  });
  $("kb-close").onclick=safely(close);
  $("knowledge").onclick=safely(()=>desk.hidden?open():close());
  desk.onkeydown=e=>{if(e.key==="Escape")safely(close)();};
  api.onState(state=>{
    desk.hidden=!state.desk;
    const live=state.activity.progress && !state.activity.progress.finished;
    $("knowledge").disabled=!!state.activity.recording || state.busy || (live && !state.desk);
    $("context-open").disabled=$("knowledge").disabled;
    contextState(state.activity.contextEnabled,state.activity.contextWarning);
    const reload=$("context-refresh"),version=state.activity.contextVersion;
    if(state.desk && reload?.dataset.version && version!=null && reload.dataset.version!==String(version))reload.textContent="有变化，刷新";
    if(live)$("record").disabled=true;
  });
})();
