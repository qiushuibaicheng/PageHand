using System;
using System.IO;
using System.Diagnostics;
using System.Threading;
using System.Windows.Forms;
using System.Text;
using System.Web.Script.Serialization;
using System.Collections.Generic;
using System.Reflection;

[assembly: AssemblyTitle("PageHand")]
[assembly: AssemblyDescription("PageHand 浏览器")]
[assembly: AssemblyProduct("PageHand")]

static class PageHand {
    [STAThread]
    static int Main() {
        bool opened;
        using (var guard = new Mutex(true, @"Local\PageHand.Desktop.Open", out opened)) {
            if (!opened) return 0;
            try {
                string root = AppDomain.CurrentDomain.BaseDirectory;
                string node = Path.Combine(root, @"scripts\runtime\node.exe");
                string cli = Path.Combine(root, @"scripts\bin\ph.mjs");
                string engine = Path.Combine(root, @"scripts\node_modules\electron\dist\electron.exe");
                string start = Path.Combine(root, @"assets\start.html");
                if (!File.Exists(node) || !File.Exists(cli) || !File.Exists(engine) || !File.Exists(start))
                    throw new IOException("找不到完整的 PageHand 文件。请先解压整个 Windows 离线包，再双击文件夹中的 PageHand.exe。");
                var args = new ProcessStartInfo(node, "\"" + cli + "\" show --profile default --engine electron --compact");
                args.WorkingDirectory = root;
                args.UseShellExecute = false;
                args.CreateNoWindow = true;
                args.RedirectStandardOutput = true;
                args.StandardOutputEncoding = Encoding.UTF8;
                args.EnvironmentVariables.Remove("NODE_OPTIONS");
                args.EnvironmentVariables.Remove("NODE_PATH");
                args.EnvironmentVariables.Remove("ELECTRON_RUN_AS_NODE");
                using (Process p = Process.Start(args)) {
                    var read = p.StandardOutput.ReadToEndAsync();
                    if (!p.WaitForExit(65000))
                        throw new TimeoutException("窗口尚未响应。请检查是否有其他 PageHand 窗口正在等待确认。");
                    if (p.ExitCode == 0) return 0;
                    string reason = "请检查文件夹是否完整、是否具有写入权限，或是否有旧版本正在使用此身份。";
                    try {
                        var details = new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(read.Result);
                        if (details != null && details.ContainsKey("message"))
                            reason = Convert.ToString(details["message"]);
                    } catch (ArgumentException) {}
                    throw new InvalidOperationException(reason);
                }
            } catch (Exception err) {
                MessageBox.Show(err.Message,"PageHand 无法打开",MessageBoxButtons.OK,MessageBoxIcon.Warning);
                return 1;
            } finally {
                guard.ReleaseMutex();
            }
        }
    }
}
