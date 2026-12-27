import {learn,inspectPage,bindPage} from "./kb-page.mjs";
import {check,normalize,saveCard,getCard,info,search,grant,routeOf} from "./knowledge.mjs";
import {readJob,runJob,describeJob,listJobs,csv} from "./jobs.mjs";
export async function workbench(s,cmd,a,dispatch){
  const profile=s.cfg.profile;
  const page=s.pages.get(s.active)?.page;
  const key=cmd+" "+(a.action || "list");
  const same=card=>{
    check(!a.revision || a.revision===card.revision,"版本与预览不同，请重新核对。","stale-state");
    return card;
  };
  switch(key){
    case "kb search":case "kb list":case "task list":{
      let route="";
      try{route=routeOf(page?.url());}catch{}
      return {profile,route,...search(profile,a.text||a.name,a.limit,route,cmd==="task"?"task":undefined)};
    }
    case "kb inspect":return {...await inspectPage(page,a.rules),demos:s.activity.catalog().items.filter(x=>x.ready)};
    case "kb show":case "task show":return getCard(profile,a.name);
    case "kb check":{
      const card=getCard(profile,a.name);
      const {repairs,missing}=await bindPage(page,card.data);
      return {name:a.name,summary:card.summary,repairs,missing,allowed:card.allowed};
    }
    case "kb export":{
      const card=same(getCard(profile,a.name));
      return {name:a.name,revision:card.revision,content:JSON.stringify(card.data,null,2)+"\n",message:"请检查内网地址、业务标签和范围，再分享给有权使用的同事。"};
    }
    case "kb import":case "kb capture":case "task teach":{
      let data;
      if(key==="kb import"){
        check(typeof a.source==="string" && a.source.length<=512000,"请选择小于 500 KB 的知识文件。");
        let doc;
        try{doc=JSON.parse(a.source.replace(/^\uFEFF/,""));}catch{check(false,"知识文件需要有效的 UTF-8 JSON。");}
        data=normalize(doc);
        if(a.as)data=normalize({...data,name:a.as});
      }else{
        check(!s.activity.demo,"请先点「完成」。","recording");
        data=await learn(s,page,a,key==="kb capture"?"page":"task");
      }
      const card=same(info(profile,data));
      if(!a.execute)return {...card,preview:true,next:"核对名称、地址、控件、范围和规则。保存后需要在本身份单独启用查询。"};
      return {...saveCard(profile,data),stored:true};
    }
    case "task allow":case "task revoke":{
      const card=same(getCard(profile,a.name));
      if(a.action==="allow")await bindPage(page,card.data);
      if(!a.execute)return {...card,preview:true,next:"请本人核对站点、部门及查询用途。仅对当前身份和这个版本生效。"};
      return grant(profile,card,a.action==="allow");
    }
    case "task jobs":return listJobs(profile,a.limit);
    case "task results":{
      const job=readJob(profile,a.name);
      return a.out?{name:job.id,content:csv(job)}:describeJob(job);
    }
    case "task run":case "task resume":return runJob(s,a,dispatch);
    case "task pause":return {message:"当前没有执行中的批次。"};
    default:check(false,"请使用 kb list、kb search、kb inspect、kb capture、kb show、kb check、kb export、kb import，或 task teach、allow、revoke、run、resume、jobs、pause、results。","bad-action");
  }
}
