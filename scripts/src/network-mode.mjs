import fs from "node:fs";

// Only the installation and the launching process can choose the policy.
// Never read settings from the working directory, a page or an RPC request.
export function readFullTrust(env=process.env, file=new URL("../network.json",import.meta.url)) {
  const override=env.PAGEHAND_FULL_TRUST;
  if (override==="1" || override==="0") return override==="1";
  if (override!==undefined) throw Error("PAGEHAND_FULL_TRUST 只能是 1（全信任）或 0（严格）。");
  try {
    const config=JSON.parse(fs.readFileSync(file,"utf8").replace(/^\uFEFF/,""));
    if (typeof config?.fullTrust==="boolean") return config.fullTrust;
  } catch (err) {
    if (err.code==="ENOENT") return false;
  }
  throw Error("请检查 PageHand 的 network.json，fullTrust 必须是 true 或 false。");
}

// A running Electron host never changes mode. Switching requires exiting it
// so sockets, certificate decisions and service workers cannot cross modes.
export const fullTrust=!!process.versions.electron && readFullTrust();
