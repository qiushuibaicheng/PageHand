import path from "node:path";
import fs from "node:fs";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {VERSION} from "../../src/util.mjs";

export function buildLauncher(dest,temp){
  const folder=path.join(process.env.SystemRoot,"Microsoft.NET","Framework64","v4.0.30319");
  const csc=path.join(folder,"csc.exe");
  if (!fs.existsSync(csc))throw Error("构建启动器需要 Windows .NET Framework 4.x 编译器。");

  fs.mkdirSync(temp,{recursive:true});
  const src=path.join(temp,"LauncherVersion.cs");
  fs.writeFileSync(src,'[assembly:System.Reflection.AssemblyVersion("'+VERSION+'.0")]\n');
  execFileSync(csc,["/nologo","/target:winexe","/platform:x64","/optimize+","/codepage:65001",
    "/reference:System.Windows.Forms.dll","/reference:System.Web.Extensions.dll",
    "/win32icon:"+path.join(dest,"assets","pagehand.ico"),
    "/out:"+path.join(dest,"PageHand.exe"),src,fileURLToPath(new URL("PageHand.cs",import.meta.url))],
    {windowsHide:true,stdio:"inherit"});
}
