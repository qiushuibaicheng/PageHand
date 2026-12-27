import { X509Certificate, randomUUID } from "node:crypto";
import { isIP } from "node:net";

// Strict mode only. A manual exception is limited to an explicit IP literal.
export function localAddress(host) {
  const ip=host.replace(/^\[|\]$/g,"");
  if (isIP(ip)===6) return ip==="::1" || /^f[cd][\da-f]{2}:/i.test(ip);
  if (isIP(ip)!==4) return false;
  const [a,b]=ip.split(".").map(Number);
  return a===10 || a===127 || (a===172 && b>=16 && b<=31) || (a===192 && b===168);
}

export function inspectCertificate(url,error,certificate,now=Date.now()) {
  const u=URL.parse(url);
  const reason=String(error).replace(/^net::/,"");
  if (!u || u.protocol!=="https:" || u.username || u.password || !localAddress(u.hostname) ||
      !["ERR_CERT_AUTHORITY_INVALID","ERR_CERT_COMMON_NAME_INVALID"].includes(reason)) return null;
  try {
    const leaf=new X509Certificate(certificate.data);
    if (!(Date.parse(leaf.validFrom)<=now && now<Date.parse(leaf.validTo))) return null;
    return {id:randomUUID(), origin:u.origin, reason, fingerprint:leaf.fingerprint256,
      expires:Date.parse(leaf.validTo), matchesIP:!!leaf.checkIP(u.hostname.replace(/^\[|\]$/g,""))};
  } catch { return null; }
}

// The map is owned by one PageHand window. It is never read from a web page,
// supplied via CLI or written to the profile or the OS certificate store.
export function bindCertificateReview(app,shell) {
  const pins=new Map();
  const handle=(event,wc,url,error,cert,callback,isMainFrame)=>{
    const tab=shell.tabs.find(item=>item.wc===wc);
    if (!tab || shell.session.cfg.headless || shell.win.isDestroyed()) return;
    const entry=inspectCertificate(url,error,cert);
    if (!entry) return;
    const trusted=pins.get(entry.origin);
    if (trusted && trusted.fingerprint===entry.fingerprint && trusted.reason===entry.reason) {
      event.preventDefault();
      callback(true);
      return;
    }
    // Leave Chromium's rejection in place. Do not wait for consent with a
    // pending request, and do not offer to replay a form submission.
    if (isMainFrame && tab.page.documentMethod==="GET") {
      if (trusted) pins.delete(entry.origin);
      tab.certificate={...entry, changed:!!trusted};
    }
  };
  app.on("certificate-error",handle);
  shell.win.once("closed",()=>{
    app.off("certificate-error",handle);
    if (pins.size) shell.siteSession.closeAllConnections().catch(()=>{});
    pins.clear();
  });
  return {
    pinned(url) {return pins.has(URL.parse(url)?.origin);},
    review(tab) {
      const c=tab?.certificate;
      if (!c || c.reason!==tab.page.navigationIssue?.reason || tab.wc.isDestroyed() ||
          URL.parse(tab.wc.getURL())?.origin!==c.origin) return null;
      return c;
    },
    answer(tab,id,allow) {
      const c=this.review(tab);
      if (!c || c.id!==id || tab!==shell.active || shell.session.cfg.headless ||
          shell.win.isDestroyed() || !shell.win.isVisible() || shell.desk || shell.approval ||
          shell.session.activeJob || shell.busy) return;
      const url=tab.wc.getURL();
      tab.certificate=null;
      shell.session.activity.human("certificate-review",tab.page.id);
      shell.setPanel(null);
      if (allow!==true || Date.now()>=c.expires || tab.page.documentMethod!=="GET") return;
      pins.set(c.origin,{fingerprint:c.fingerprint,reason:c.reason});
      tab.wc.loadURL(url).catch(()=>shell.update());
    }
  };
}
