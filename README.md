# PageHand

**你和 AI 共用一个浏览器。** 让 AI 查工单，遇到登录或需要判断的步骤就自己接手。处理完告诉它「继续」，它可以查看刚才的操作，在相关标签页核对结果。

v1.0.0 · Windows x64 · Electron · [MIT](LICENSE)

[离线体验教程](guide.html) · [Skill 入口](SKILL.md) · [从源码构建](#从源码构建) · [数据与权限](SECURITY.md)

> [!WARNING]
> 本版默认开启**全信任**，只适用于隔离内网。所有可达站点都会跳过服务器证书和主机名核验。访问公网前请[切回严格模式](references/browser.md#内网连接)。操作摘要和会话 Cookie 会在本机明文保存。

## 第一次使用

已有离线包时，完整解压，双击 `pagehand\PageHand.exe`。要让 AI 来操作，把整个 `pagehand` 文件夹放到 AI 宿主的技能目录，重载技能或新建对话。浏览器和 AI 默认共用 `default` 身份。

在欢迎页点「打开工单练习」。练习使用本机虚构数据，不需要业务账号。

| 你想做什么 | 试一次 |
| --- | --- |
| 让 AI 查一张工单 | 如果看到「交给 AI」，先点它。回到 AI 对话，说「用 PageHand 查一下 1001 号工单」。结果应为「显示器更换 · 处理中」。 |
| 中途自己处理 | 多步任务的进度在窗口顶部。点「我来操作」接手，处理完点「交给 AI」，在对话中说「先核对刚才的结果，再继续」。已发出的请求仍可能完成。 |
| 教一次，下次换个编号 | 清空工单号，点「教 AI」，填写 1001 并点「查询」。点「完成」→「再用一次」，换成 1002，确认执行。结果应为「打印机安装 · 已完成」。 |

「更多」里可以找回示范、查看操作时间线和使用团队知识库。想分享给同事时，只导出审查过的查询任务。接收人用自己的账号核对并启用。

## 从源码构建

GitHub 提供源码。要得到可双击的离线包，请在一台可联网的 Windows x64 电脑上构建一次。准备 [Node.js 官方 Windows x64 发行版](https://nodejs.org/en/download)（推荐 24.x，最低 22.12）、npm、Windows 的 `tar.exe` 和 .NET Framework 4.x 编译器。

在 PowerShell 运行以下命令。若已下载源码并解压，直接进入仓库根目录下的 `scripts` 文件夹，从 `npm.cmd ci` 开始。

```powershell
git clone https://github.com/qiushuibaicheng/PageHand.git
Set-Location .\PageHand\scripts
npm.cmd ci --include=dev --ignore-scripts --no-fund --no-audit
if ($LASTEXITCODE -ne 0) { throw '依赖安装失败，请检查上方日志' }
npm.cmd run package:win
```

在仓库根目录的 `dist` 里可以找到两个入口。

- `dist\pagehand\PageHand.exe` 用于本机双击启动，旁边的 `guide.html` 是离线教程。
- `dist\PageHand-v1.0.0-Windows-x64.zip` 用于拷入内网，已含 Node.js、Electron 和 Playwright Core。AI 宿主与模型需另行配置。

升级时先保存工作并关闭旧窗口，把旧安装目录移到技能目录外备份，保留个人数据。旧版使用的多个 `.cmd` 入口已合并为 `PageHand.exe`。不要把新文件叠加到旧版目录中。

<details>
<summary>验证构建和运行回归测试</summary>

为避免覆盖旧构建，`dist` 已存在时请换一个新目录。例如在 `scripts` 运行 `npm.cmd run package:win -- --out ..\dist\第二版`。检查自定义产物时，把生成的 `pagehand` 目录作为参数传给下节的命令。

### 验证产物

仍在 `scripts` 中运行。测试使用隔离的临时数据目录和虚构工单，不需要登录业务系统。

```powershell
npm.cmd run check:offline
npm.cmd run check:window
```

- `check:offline` 仅使用产物内的 Node.js 和 Electron。六个示例均应显示 `ok`，最后显示 `PASS 1.0.0`。其中包括团队任务、跨标签交接和 5 步工单验收。
- `check:window` 会打开测试窗口，填入工单号后最小化并再次启动。出现 `First launch` 和 `Second launch` 两行成功提示，表示旧窗口、当前标签和未提交输入都保留了。最后会关闭测试窗口并检查宿主是否已退出。此项需要有可用的 Windows 桌面。
- 若要验证传输后的文件，将 ZIP 解压到源码目录以外，再执行 `npm.cmd run check:offline -- "D:\离线复验\pagehand"` 和 `npm.cmd run check:window -- "D:\离线复验\pagehand"`。把示例路径换成实际解压目录。
- 开发者可选跑 `npm.cmd test` 执行完整回归测试。只需调试源码时，安装依赖后用 `npm.cmd run prepare:electron` 准备内核，然后 `node .\bin\ph.mjs demo` 查看练习清单。

</details>

<details>
<summary>安装到 Codex、WorkBuddy 或 Claude Code</summary>

1. 只传上面生成的 ZIP。目标机需 Windows x64 和系统的 .NET Framework 4.x 桌面运行环境。PageHand 已带 Node.js、Electron 和 Playwright Core，无需再运行 npm、安装编译器或连接公网。
2. 完整解压。双击 `pagehand\PageHand.exe` 进入本地欢迎页。不要单独拷贝 EXE。双击默认打开或唤回 `default` 身份。现有窗口不会被导航到首页。启动器由本机编译，未附带发布者签名。
3. 若要交给 AI，把解压后的整个 `pagehand` 文件夹放入目标宿主的 skills 目录。新装和升级都要确保只有一层 `pagehand`。升级前保存工作、退出旧宿主并把旧安装目录移到 skills 以外备份。保留个人的数据目录。
4. 新建会话或重新加载技能。试着说「用 PageHand 对本地虚构工单做一次验收，告诉我核对了什么。」接手双击打开的窗口时可以说「用 PageHand 的 default 身份先看时间线和标签页，核对刚才的结果，先别点击。」

| 宿主 | 默认安装后的入口 |
| --- | --- |
| Codex | `%USERPROFILE%\.codex\skills\pagehand\SKILL.md`，自定义了 `CODEX_HOME` 时使用它下面的 `skills` |
| WorkBuddy | `%USERPROFILE%\.workbuddy\skills\pagehand\SKILL.md` |
| Claude Code | `%USERPROFILE%\.claude\skills\pagehand\SKILL.md` |

如果目标电脑还没有 AI 宿主，可以先在解压后的 `pagehand` 目录用 PowerShell 自检。第一条运行本地用例，结果应包含 `"passed": true`，第二条关闭练习身份。

```powershell
& '.\scripts\runtime\node.exe' '.\scripts\bin\ph.mjs' demo verify --headless
& '.\scripts\runtime\node.exe' '.\scripts\bin\ph.mjs' stop --profile practice08
```

离线能力覆盖浏览器、CLI 和本地练习。AI 宿主及模型需另行配置，访问业务网站仍需对应网络和权限。默认数据位于 `%USERPROFILE%\pagehand`，也可通过 `PH_HOME` 指定。时间线在本机明文保存操作摘要，处理敏感业务前可以暂停记录。分发时不要附带个人身份、登录态和操作历史。

</details>

<details>
<summary>关闭窗口、退出后台任务和升级</summary>

点窗口右上角的 × 或手动关闭最后一个标签会退出当前身份，保留已保存的登录态。若需要替换或删除程序，请先保存工作，在安装目录外打开 PowerShell。将下方路径替换为解压后包含 `PageHand.exe` 的文件夹。

```powershell
$root = 'D:\工具\pagehand'
$node = Join-Path $root 'scripts/runtime/node.exe'
$cli = Join-Path $root 'scripts/bin/ph.mjs'
& $node $cli status --all
# 仅在确认列出的窗口和后台任务均可退出后执行
& $node $cli stop --all
& $node $cli status --all
```

带 `--all` 的检查不会启动新宿主，范围为本次安装和当前数据目录下登记的新版 Electron 身份。普通 `status` 会按需启动宿主。旧版和文件占用的排查方法见[退出与升级](references/browser.md#退出与升级)。

</details>

<details>
<summary>构建环境检查、镜像和常见问题</summary>

- 推荐 Windows 10/11 x64，使用 Windows PowerShell 或 PowerShell 7。构建不要求管理员权限。
- 安装 [Node.js 官方 Windows x64 发行版](https://nodejs.org/en/download)，推荐 24.x，最低 22.12.0。保留与 `node.exe` 同目录的 `LICENSE` 和配套 npm。验证环境为 Node.js 24.22.3、npm 11.19.1。
- Windows 需有 `tar.exe` 和 .NET Framework 4.x 的 64 位 C# 编译器。后者用来编译 [PageHand.exe 的源码](scripts/tools/launcher/PageHand.cs)。无需安装完整 Visual Studio。
- 首次构建要能访问 npm 软件源和 Electron 发布资源，或使用组织提供的可信镜像。锁定的 Electron 为 45.2.3，Playwright Core 为 1.65.2，无需另装浏览器。

在 PowerShell 检查环境。第一行应显示 `win32 x64` 和版本号，最后三行都应为 `True`。

```powershell
node -p "process.platform + ' ' + process.arch + ' ' + process.version"
npm.cmd --version
Test-Path -LiteralPath (Join-Path (Split-Path (node -p "process.execPath")) 'LICENSE')
Test-Path -LiteralPath "$env:SystemRoot\System32\tar.exe"
Test-Path -LiteralPath "$env:SystemRoot\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
```

| 现象 | 处理方式 |
| --- | --- |
| 第一次执行找不到 `package.json` | 检查当前目录是否为仓库内的 `scripts`。 |
| npm 成功，Electron 下载失败 | 两者使用不同下载源。检查 GitHub Releases 的连通性或使用允许的镜像。修复后重新执行 `npm.cmd run package:win` 即可。 |
| 内网构建机无法联网 | 在可联网的 Windows x64 电脑构建，再传 ZIP。仅靠 Git 源码无法凭空取得浏览器内核。 |
| 找不到 `LICENSE`、`csc.exe` 或 `tar.exe` | 先完成上面的路径检查。使用完整 Node.js 发行目录和带相应 Windows 组件的构建机。 |
| 双击提示缺少文件 | 确认打开的是构建产物，且 EXE 与 `scripts`、`assets` 同级。避免直接在压缩包预览中打开。 |
| 提示宿主版本不一致 | 先保存工作并退出旧身份的宿主。不要删除个人数据或在后台任务执行中强制替换。 |

如组织提供了镜像，只对当前 PowerShell 会话设置。将下方示例换成内部实际地址。Electron 镜像根路径以斜杠结尾，并应提供 `v45.2.3/electron-v45.2.3-win32-x64.zip`。已有代理配置时可按需设置 `$env:ELECTRON_GET_USE_PROXY = 'true'`。

```powershell
$env:npm_config_registry = 'https://npm.example.org/'
$env:ELECTRON_MIRROR = 'https://mirror.example.org/electron/'
```

</details>

## 交给 Agent

- [接手当前窗口](references/handoff.md)　用 `ph context --snap` 查看当前控件和待核对的标签。用户处理过提交或保存时，先看回执。
- [复用个人示范](references/workflows.md)　先用 `ph replay` 预览。若 `onStartPage` 为 `false`，回到起始页核对控件后再执行。
- [复用同事的任务](references/team.md)　导入后先核对站点、业务范围和结果列。先试一项，再运行批量查询。
- [开发后验收](references/acceptance.md)　让 Agent 验证目标编号与状态是否在同一行。只看到页面上有「已完成」不足以证明这张工单已经完成。

PageHand 使用 [MIT 许可证](LICENSE)。打包的第三方组件遵循各自的许可证。
