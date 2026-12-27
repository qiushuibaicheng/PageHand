import { fileURLToPath } from "node:url";
import electronMain from "electron/main";
import {assetURL} from "./assets.mjs";
import {ensureRecordable} from "./outcome.mjs";
import {pageKey,portableDemo,atDemoStart} from "./activity.mjs";
import {ensureDir,home} from "./util.mjs";
import path from "node:path";
import fs from "node:fs";
import {rootOf} from "./knowledge.mjs";
import {address} from "./navigation.mjs";
const { BrowserWindow, WebContentsView, shell } = electronMain;
const asset = name => fileURLToPath(new URL("../host/" + name, import.meta.url));
const barHeight = 86;
const errorHeight = 106;
const welcomeURL=assetURL("start.html").href;
const practiceURL=assetURL("demo.html").href;
const appIcon=fileURLToPath(assetURL("pagehand.ico"));

// The local toolbar is the window renderer. Each site gets a separate Chromium
// WebContents without the toolbar preload. Only the toolbar's IPC receives commands.
export class TabWindow {
  constructor(session, partition, makePage) {
    this.session = session;
    this.partition = partition;
    this.makePage = makePage;
    this.tabs = [];
    const { headless, profile } = session.cfg;
    this.profile = profile || "default";
    const win = this.win = new BrowserWindow({
      width: 1280, height: 950, minWidth: 520, minHeight: 320, show: false,
      icon: appIcon, autoHideMenuBar: true, backgroundColor: "#f7f9fc", title: "PageHand",
      webPreferences: { preload: asset("shell-preload.cjs"), sandbox: true,
        contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false }
    });
    win.setMenu(null);
    if (headless) win.setSkipTaskbar(true);
    else win.once("ready-to-show", () => { if (!win.isDestroyed()) win.show(); });
    // A new task never changes the page viewport. Show details only on request.
    const update = () => this.update();
    session.activity.on("update", update);
    const bar = win.webContents;
    bar.on("before-input-event", (_,e) => {
      if (!this.approval && !this.panel && e.type === "keyDown" && !e.isAutoRepeat) session.activity.human("toolbar-key",session.active);
    });
    bar.setWindowOpenHandler(() => ({action:"deny"}));
    bar.on("will-navigate", event => event.preventDefault());
    bar.on("did-finish-load", () => { this.ready = true; this.update(); });
    bar.ipc.on("ph:command", (event, command, arg) => {
      if (event.senderFrame === bar.mainFrame) this.command(command, arg);
    });
    bar.ipc.handle("ph:knowledge",async(event,cmd,args={})=>{
      if(event.senderFrame!==bar.mainFrame || this.approval)return {ok:false,message:"请先处理当前弹窗。"};
      try{
        const s=this.session,a=s.activity;
        if(cmd==="context" && ["list","clear","on","off"].includes(args.action||"list"))return s.uiWork(cmd,args);
        if(cmd==="desk"){
          if(args.open && (this.busy || s.activeJob || a.demo))throw Error("请先结束当前录制或等待正在执行的任务。");
          this.desk=!!args.open;
          this.setPanel(null);
          if(this.desk)bar.focus();
          return {profile:this.profile};
        }
        if(cmd==="reveal"){
          if(this.lastFile)shell.showItemInFolder(this.lastFile);
          return {};
        }
        if(!["kb","task"].includes(cmd) && !(cmd==="memory" && ["list","show","on","off","forget"].includes(args.action)))throw Error("未知命令。");
        if(cmd==="task" && args.action==="pause")return s.uiWork(cmd,args);
        const execute=cmd==="task" && ["run","resume"].includes(args.action) && args.execute;
        if(!this.desk || this.busy || s.activeJob || a.demo)throw Error("请先等待当前操作结束。");
        if(execute){
          if(a.running!==undefined || args.tab!==s.active || args.humanRevision!==a.revision)throw Error("当前页面或控制状态已变化，请再次预览。");
          this.busy=true;
          a.resume(args.humanRevision);
          this.desk=false;
          this.setPanel(null);
        }
        let result;
        try{result=await s.uiWork(cmd,args,execute?args.humanRevision:undefined);}
        finally{if(execute){this.busy=false;this.update();}}
        if(typeof result?.content==="string"){
          const share=cmd==="kb";
          const folder=ensureDir(share?path.join(home(),"shares"):path.join(rootOf(this.profile),"reports"));
          const name=result.name+"-"+Date.now()+(share?".json":".csv");
          const file=path.join(folder,name);
          fs.writeFileSync(file,result.content,{flag:"wx",mode:0o600});
          this.lastFile=file;
          return {path:file};
        }
        return result;
      }catch(err){return {ok:false,message:err.message};}
    });
    this.shortcuts(bar);
    win.on("resize", () => this.layout());
    // A real desktop close still has tabs. remove() also closes the empty
    // shell after an automatic teardown, which must remain recoverable.
    let desktopClose=false;
    win.on("close",()=>{ desktopClose=!headless && this.tabs.length>0; });
    win.on("closed", () => {
      if(desktopClose && session.win===win) electronMain.app.__phExplicitQuit=true;
      this.approval?.finish(false);
      if(session.activity.hold)session.activity.human("window-closed",session.active);
      session.activity.off("update",update);
      if (session.win === win) session.win = session.wc = null;
      for (const {wc} of [...this.tabs]) if (!wc.isDestroyed()) wc.close();
    });
    this.loaded = win.loadFile(asset("shell.html"));
  }

  add(popup) {
    const view = new WebContentsView({
      ...popup,
      webPreferences: { ...popup?.webPreferences, preload: asset("demo-preload.cjs"), partition: this.partition, sandbox: true,
        allowRunningInsecureContent:this.session.cfg.fullTrust,
        contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false }
    });
    const wc = view.webContents;
    const page = this.makePage(this.win, wc);
    const tab = { page, view, wc };
    wc.on("did-start-navigation",details=>{
      if(details.isMainFrame && !details.isSameDocument) tab.certificate=null;
    });
    page.refreshNavigation = () => {
      if (this.active !== tab || this.win.isDestroyed() || wc.isDestroyed()) return;
      this.layout();
      this.update();
    };
    wc.ipc.on("ph:confirm",(event,text)=>this.confirm(tab,event,text));
    wc.once("destroyed",()=>{if(this.approval?.tab===tab)this.approval.finish(false);});
    this.tabs.push(tab);
    page.activate = () => this.activate(tab);
    this.win.contentView.addChildView(view);
    wc.once("destroyed", () => this.remove(tab));
    for (const event of ["page-title-updated","did-start-loading","did-stop-loading","did-navigate","did-navigate-in-page"]) {
      wc.on(event, () => this.update());
    }
    // Chromium creates the popup contents and retains window.opener / postMessage.
    wc.setWindowOpenHandler(() => this.session.activeJob ? (this.session.activity.human("batch-popup",page.id), {action:"deny"}) : ({
      action: "allow", createWindow: options => this.add(options).wc
    }));
    this.shortcuts(wc);
    page.blankReady = popup ? Promise.resolve() : wc.loadURL("about:blank").catch(() => {});
    this.onPage?.(page);
    this.activate(tab);
    return page;
  }

  remove(tab) {
    const index = this.tabs.indexOf(tab);
    if (index === -1) return;
    this.tabs.splice(index, 1);
    tab.page.emit("close", {});
    if (this.win.isDestroyed()) return;
    this.win.contentView.removeChildView(tab.view);
    if (!this.tabs.length) { this.active = null; this.win.close(); return; }
    if (tab === this.active) this.activate(this.tabs[Math.min(index, this.tabs.length - 1)]);
    else this.update();
  }

  layout() {
    if (!this.active || this.win.isDestroyed()) return;
    const [width, height] = this.win.getContentSize();
    const side=this.panel? (width>=920?380:width):0;
    const cover=!!this.approval || !!this.desk || side===width || !!this.certificates?.review(this.active);
    this.active.view.setVisible(!cover);
    if(!cover){
      const previous=this.active.view.getBounds();
      const top = barHeight + (this.active.page.navigationIssue ? errorHeight : 0);
      const bounds={ x: 0, y: top, width:width-side, height: Math.max(1, height - top) };
      if(previous.width!==bounds.width || previous.height!==bounds.height)this.active.page.sizeRevision=(this.active.page.sizeRevision||0)+1;
      this.active.view.setBounds(bounds);
    }
  }

  activate(tab) {
    if (!tab || tab.wc.isDestroyed() || this.win.isDestroyed()) return;
    if (this.active !== tab && this.active && !this.active.wc.isDestroyed()) {
      this.active.view.setVisible(false);
    }
    if (this.approval && this.active!==tab) this.approval.finish(false);
    if(this.active!==tab && this.active && tab.page.id)this.session.activity.journal?.add("page","tab-active",tab.page.id,"当前标签为 "+tab.page.id);
    this.active = tab;
    this.session.active = tab.page.id;
    this.session.wc = tab.wc;
    this.layout();
    if(tab.view.getVisible()) tab.wc.focus();
    this.update();
  }

  update() {
    if (this.pending || !this.ready) return;
    this.pending = setImmediate(() => {
      this.pending = null;
      if (this.win.isDestroyed() || !this.active || this.active.wc.isDestroyed()) return;
      const { wc, page } = this.active;
      if(this.panel?.type==="library" && this.panel.detail){
        this.panel.onStartPage=atDemoStart(this.panel.detail,wc.getURL());
      }
      if (this.panel?.type==="progress" && !this.session.activity.progress) {
        this.panel=null;
        this.layout();
      }
      const history = wc.navigationHistory;
      const tabs = this.tabs.filter(t => !t.wc.isDestroyed()).map(t => ({
        id: t.page.id, title: t.wc.getTitle(), url: t.wc.getURL(), welcome: t.wc.getURL()===welcomeURL, loading: t.wc.isLoading()
      }));
      const title = wc.getTitle() || wc.getURL();
      const {fullTrust}=this.session.cfg;
      this.win.setTitle("PageHand · " + (fullTrust ? "内网全信任 · " : "") + this.profile + (title ? " — " + title : ""));
      this.win.webContents.send("ph:state", { tabs, active: page.id, profile: this.profile, activity: this.session.activity.status(),
        navigation:page.navigationIssue, errorHeight, certificate:this.certificates?.review(this.active),
        fullTrust, trustedInWindow:this.certificates?.pinned(wc.getURL()),
        desk:!!this.desk,panel:this.panel,approval:this.approval?.details,busy:!!this.busy,
        back: history.canGoBack(), forward: history.canGoForward() });
    });
  }

  confirm(tab,event,text) {
    const activity=this.session.activity;
    const deny=()=>{activity.denials++;event.returnValue=false;};
    if (this.session.activeJob || this.session.cfg.headless || this.win.isDestroyed() || this.approval || this.active!==tab ||
        event.senderFrame!==tab.wc.mainFrame || !this.win.isVisible()) return deny();
    const id=this.serial=(this.serial||0)+1;
    const details={id,text:String(text).slice(0,1200),url:pageKey(tab.wc.getURL()),title:tab.wc.getTitle().slice(0,120)};
    let settled;
    activity.pendingConsent=new Promise(resolve=>{settled=resolve;});
    const timer=setTimeout(()=>this.approval?.finish(false),45000);
    const finish=allow=>{
      if(this.approval?.details.id!==id)return;
      clearTimeout(timer);
      this.approval=null;
      activity.pendingConsent=null;
      settled();
      if(allow && this.active===tab && !tab.wc.isDestroyed() && !this.win.isDestroyed()) {
        activity.log("human","approved-once",tab.page.id);
        event.returnValue=true;
      } else {
        activity.log("human","declined",tab.page.id);
        activity.notice="已取消网页确认";
        deny();
      }
      this.layout();
      this.update();
    };
    this.approval={tab,details,finish};
    this.layout();
    this.win.webContents.focus();
    this.update();
  }

  setPanel(panel) {
    this.panel=panel;
    this.layout();
    this.update();
    if(!this.win.isDestroyed() && panel) this.win.webContents.focus();
  }

  library(name) {
    const a=this.session.activity;
    const list=a.catalog();
    const chosen=name || a.recent || list.latest || list.names[0];
    const detail=chosen && list.items.some(r=>r.name===chosen && !r.invalid) ? portableDemo(a.read(chosen),this.active.wc.getURL()) : undefined;
    const practice=!!detail && atDemoStart(portableDemo(detail,practiceURL),practiceURL);
    this.setPanel({type:"library",...list,chosen,detail,practice});
  }

  command(command, arg) {
    if (this.win.isDestroyed()) return;
    const activity = this.session.activity;
    if(this.approval) {
      if(command==="answer" && arg?.id===this.approval.details.id) this.approval.finish(arg.allow===true);
      return;
    }
    if(command==="certificate"){
      this.certificates?.answer(this.active,arg?.id,arg?.allow);
      return;
    }
    if(command==="address-edit"){activity.human("address-edit",this.session.active);return;}
    if(command==="monitor"){
      if(arg?.action==="effects"){
        activity.effects=activity.effects===false;
        if(!activity.effects)this.active?.wc.executeJavaScript("window.__phHit?.paint?.('');void 0").catch(()=>{});
        this.update();return;
      }
      if(activity.controlTask(arg?.action,arg?.id,this.session.active) && arg.action==="takeover"){
        this.setPanel(null);
        this.active?.wc.focus();
      }
      return;
    }
    if(command==="progress" && this.panel?.type==="progress")command="dismiss";
    if(command==="more" && this.panel?.type==="more")command="dismiss";
    if(this.desk && !["focus","answer"].includes(command)){this.desk=false;this.setPanel(null);}
    if (["more","record","resume","library","detail","dismiss","folder","undo","cancel","trim","pick","stopAs","play","review","progress","unpick","notice","practice"].includes(command)) {
      this.controls(command,arg).catch(e=>{
        activity.notice=e.message;
        if (this.panel) this.panel={...this.panel,error:e.message};
        this.update();
      });
      return;
    }
    if(this.panel && command!=="focus")this.setPanel(null);
    if (["new","select","close","back","forward","reload","navigate","stop","address"].includes(command)) {
      activity.human(command, (command==="select" || command==="close") && this.tabs.some(t=>t.page.id===arg) ? arg : this.session.active);
      activity.append(this.active?.page,{action:"manual"});
    }
    if (command === "new") {
      this.add();
      return this.command("address");
    }
    const tab = arg && (command === "select" || command === "close")
      ? this.tabs.find(t => t.page.id === arg) : this.active;
    if (!tab || tab.wc.isDestroyed()) return;
    const { wc } = tab;
    const h = wc.navigationHistory;
    switch (command) {
      case "select": this.activate(tab); break;
      case "close":
        // The toolbar, middle click and Ctrl+W share this path. Preserve
        // explicit exit intent before closing the final WebContents.
        if(this.tabs.length===1 && !this.session.cfg.headless) this.win.close();
        else wc.close();
        break;
      case "back": if (h.canGoBack()) h.goBack(); break;
      case "forward": if (h.canGoForward()) h.goForward(); break;
      case "reload": wc.reload(); break;
      case "stop": wc.stop(); break;
      case "address":
        this.win.webContents.focus();
        this.win.webContents.send("ph:address");
        break;
      case "focus": wc.focus(); break;
      case "navigate": {
        const value = String(arg || "").trim();
        if (!value) return;
        let url;
        try {
          url = address(value);
        } catch (error) {
          this.win.webContents.send("ph:invalid",error.message);
          return;
        }
        wc.focus();
        wc.loadURL(url).catch(() => this.update());
        break;
      }
    }
  }

  async controls(command,arg) {
    const s=this.session, a=s.activity;
    if(command==="more")return this.setPanel({type:"more"});
    if(command==="dismiss")return this.setPanel(null);
    if(command==="progress")return this.setPanel({type:"progress"});
    if(command==="notice") return this.setPanel({type:"notice",message:a.notice || "你可以直接操作网页。准备好后点「交给 AI」，再在对话中说「继续」。"});
    if(command==="resume"){
      const seen=a.revision;
      await this.active?.page.flushContext?.();
      a.resume(seen);
      a.journal?.add("human","resume",s.active,"交还自动操作权限");
      this.setPanel(null);
      return;
    }
    if(command==="folder"){
      const folder=ensureDir(a.folder);
      const message=await shell.openPath(folder);
      if(message)throw Error("打开失败，请复制保存路径在资源管理器中打开。");
      return;
    }
    if(command==="practice"){
      const saved=this.panel?.type==="library" && this.panel.practice && this.panel.chosen;
      if(a.demo || s.activeJob || this.busy || this.starting || (a.progress && !a.progress.finished) || (this.panel?.type!=="intro" && !saved))return;
      this.setPanel(null);
      a.human("navigate",s.active);
      // Only the local exercise is opened here. Never navigate to a URL supplied by a recording.
      const page=saved && ![welcomeURL,"about:blank",""].includes(this.active.wc.getURL())?this.add():this.active.page;
      await page.blankReady;
      if(this.active?.page!==page)return;
      await page.wc.loadURL(practiceURL);
      if(saved && this.active?.page===page && page.wc.getURL()===practiceURL && !a.demo)this.library(saved);
      return;
    }
    if(command==="record"){
      if(this.starting || this.busy || s.activeJob)return;
      if(a.demo){a.record("stop");this.setPanel(null);return;}
      if([welcomeURL,"about:blank",""].includes(this.active.wc.getURL()))return this.setPanel({type:"intro"});
      if(a.progress && !a.progress.finished && !a.progress.halt)throw Error("请先点「我来操作」，再开始示范。");
      this.starting=true;
      try {
        const page=this.active.page;
        await ensureRecordable(page);
        if(page!==this.active.page)throw Error("标签已切换，请重新选择。");
        a.record("start",null,page);
        this.setPanel(null);
      } finally {this.starting=false;}
      return;
    }
    if(command==="library" || command==="review" || command==="detail"){
      if(a.demo)return this.setPanel({type:"review",detail:a.demo});
      return this.library(typeof arg==="string"?arg:null);
    }
    if(command==="trim"){
      const clip=a.record("trim",arg);
      return this.library(clip.name);
    }
    if(command==="play"){
      if(this.busy || a.running!==undefined || a.demo || this.panel?.detail?.name!==arg?.name) throw Error("有任务正在执行，或所选示范已变化。");
      if(a.revision!==arg.revision || this.active.page.id!==arg.page)throw Error("页面状态有变化，请再次核对。");
      const data=portableDemo(a.read(arg.name),this.active.wc.getURL());
      if(!atDemoStart(data,this.active.wc.getURL()))throw Error("请先在当前标签打开示范起始页。");
      if(JSON.stringify(data)!==JSON.stringify(this.panel.detail))throw Error("示范已变化，请重新打开预览。");
      this.busy=true;
      try {
        a.resume(arg.revision);
        this.setPanel(null);
        const result=await s.uiReplay({name:data.name,values:arg.values,execute:true,expect:arg.expect},arg.revision);
        if(result?.ok===false) a.notice=result.message;
      } finally {this.busy=false;this.update();}
      return;
    }
    if(!a.demo)throw Error("现在没有正在录制的示范。");
    if(command==="undo"){a.record("undo");if(this.panel)this.setPanel({type:"review",detail:a.demo});return;}
    if(command==="stopAs") a.record("stop",arg?.trim());
    if(command==="cancel") a.record("cancel");
    if(command==="pick" && a.demoPage!==this.active.page)throw Error("请回到原标签选择结果区域。");
    if(command==="pick") a.record("pick");
    if(command==="unpick") a.record("verify");
    this.setPanel(null);
  }

  shortcuts(wc) {
    wc.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown" || input.isComposing) return;
      if (this.approval) {
        if(input.key==="Escape")this.approval.finish(false);
        return;
      }
      if(this.panel && input.key==="Escape"){
        event.preventDefault();
        return this.setPanel(null);
      }
      const key = input.key.toLowerCase();
      let action;
      if ((input.control || input.meta) && !input.alt) {
        action = ({l:"address", t:"new", w:"close", r:"reload", tab:"cycle"})[key];
      } else if (input.alt && !input.control) {
        action = ({arrowleft:"back", arrowright:"forward"})[key];
      } else if (key === "f5") action = "reload";
      if (!action) return;
      event.preventDefault();
      if (action !== "cycle") return this.command(action);
      const n = this.tabs.length;
      this.command("select",this.tabs[(this.tabs.indexOf(this.active)+(input.shift?-1:1)+n)%n].page.id);
    });
  }
}
