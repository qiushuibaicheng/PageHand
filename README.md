# PageHand

**让 AI 在真实浏览器里验收网页，把验证过的查询交给下一位同事。**

PageHand 0.8.0 · Electron · Windows x64 · [MIT](LICENSE)

[上手练习](#在本机跑一次验收) · [交给开发 Agent](skill/pagehand/SKILL.md) · [团队交接](skill/pagehand/TEAM.md) · [与 Ego Lite 的实测对比](docs/ego-lite-comparison.md) · [数据与权限](SECURITY.md)

查工单 1002，网页里明明有“已完成”，AI 该怎么回答？

| 工单号 | 事项 | 状态 |
| --- | --- | --- |
| **1002** | 安装打印机 | **待处理** |
| 9001 | 硬盘扩容 | 已完成 |

正确答案是**待处理**。PageHand 的[练习页](tests/team.html)把两条记录放在一起。开发者可以在验收用例里检查页面是否更新、区域是否正确、编号和状态是否属于同一行。业务同事可以把查过的流程保存为任务，换一批编号再查。

## 在本机跑一次验收

推荐 Windows x64、Node.js 24 和 PowerShell。首次准备需要下载 npm 依赖与 Electron 内核。GitHub 的源代码压缩包不含运行时。以下步骤用合成数据，无需模型、账号或业务系统。

~~~powershell
git clone https://github.com/qiushuibaicheng/PageHand.git
Set-Location PageHand
npm ci
node node_modules/electron/install.js
node scripts/prepare-skill.mjs
.\skill\pagehand\verify.cmd
~~~

看到 **通过 5 项浏览器验收条件** 就成功了。窗口里可以展开任务进度，查看填写、点击和每项断言。点击「知识库 → 本机经验」查看本次学到的方法。练习使用 `practice08` 身份，再次执行会沿用它。

| 接着试什么 | 从仓库根目录执行 | 看哪里 |
| --- | --- | --- |
| 查看上一次验收学到了什么 | `.\skill\pagehand\ph.cmd memory list --profile practice08` | 找到经验编号与可复用状态 |
| 在执行中暂停或接管 | `.\skill\pagehand\monitor.cmd` | 地址栏旁的进度和步骤面板 |
| 教一次查询 | `.\skill\pagehand\team.cmd` | 录制示范，换成参数，审查后导出 |
| 体验同事接手 | `.\skill\pagehand\member.cmd` | 导入同目录的 `team-sample.json` 并核对、启用 |
| 结束验收练习 | `.\skill\pagehand\ph.cmd stop --profile practice08` | 仅停止该身份，已保存的数据仍在本机 |

### 给开发 Agent

让支持本地 Skill 和命令行的宿主加载已准备好的 [skill/pagehand](skill/pagehand)。宿主按目录发现 Skill 时，确保 `SKILL.md`、生成的 `scripts/` 和依赖都能访问。也可直接让编程 Agent 读 [SKILL.md](skill/pagehand/SKILL.md) 并使用当前仓库中的 `ph.cmd`。可以这样交代任务。

> 修改完查询页后，用 PageHand 打开本地测试环境。查 1002，核对东区、编号和同一行的状态。再查一个不存在的编号，确认旧结果消失。失败时先记录实际值，修复后重跑同一个用例。只用测试数据。

开发 Agent 负责启动被测项目、改代码与复验。PageHand 负责操作浏览器、核对结果和报告失败步骤。在被测项目根目录执行 `ph verify` 时，默认读取 `.pagehand/verify.json`。从[示例](skill/pagehand/verify.example.json)开始，先把地址、控件与预期改成项目自己的值。详见[验收指南](skill/pagehand/ACCEPTANCE.md)。

### 给经常重复查询的团队

1. 用 `member.cmd` 导入示例，先查 1002。再用 `team-list.csv` 预览 20 项清单，只试 1 项。
2. 确认第一项为“处理中”，从「批次记录」继续剩下的 18 项。第 17 项重复，保留原行号。
3. 最终应看到 **16 项核实、3 项异常、1 项重复**。查看 9999 无记录、8888 同号多行、7777 返回别的编号。`0017` 应保留前导零。
4. 试着把页面切到西区。预览东区任务时应被拦下。同事只需接收审核过的[任务 JSON](skill/pagehand/team-sample.json)，在自己的身份里确认页面和权限。[完整操作](skill/pagehand/TEAM.md)

本机经验按身份默认启用，最多 150 条。只有符合条件的已核对查询能直接换参重用。团队任务限定在单页、1–12 个输入或选择字段、一个查询按钮和可辨认的结果区。跨页审批、付款、上传和下载不在共享任务范围内。页面改版或结果不唯一时应交给人复核。

## 怎么选

- 经常在日常登录环境里探索不同网站、并行研究资料，可以先看 [Ego Lite](https://github.com/citrolabs/ego-lite)。
- 想在 Windows 内网重复验收页面、审查任务规则、交给同事并只处理异常，可以从上面的工单练习开始。

两边在同一台电脑上都读对了 1002。这里有[能力对照、逐项结果、原始耗时和限制](docs/ego-lite-comparison.md)，也可以自己跑[对照脚本](benchmarks/compare.mjs)。

## 运行方式和数据边界

`bin/ph.mjs` 是命令行入口。默认引擎由 Electron 45.2.3 提供 Chromium 窗口，同一 `--profile` 内的标签页共享会话。常驻进程在本机回环地址接收带令牌的请求。可选 Edge 路径通过 Playwright Core 和 CDP 连接，窗口与团队功能以 Electron 路径为准。

> [!WARNING]
> 默认数据目录是 `~/pagehand`，可在启动前设置 `PH_HOME`。Electron 会在身份目录内**明文备份会话 Cookie**。独立身份可以减少串号，不能隔离同一系统用户下的恶意程序。请用受控账号，勿把登录资料、录制目录或诊断截图提交到仓库。[使用前请读](SECURITY.md)

## 测试与制作离线包

在完成首次准备的 Windows x64 环境里执行。测试可能打开本地浏览器窗口。

~~~powershell
npm test
node scripts/package-win.mjs
~~~

打包使用本机 Node.js 可执行文件、旁边的 `LICENSE`、已装好的依赖和 Windows `tar.exe`。成功后在根目录生成 `PageHand-v0.8.0-Windows-x64.zip`。将它复制到目标机器，完整解压后双击 `pagehand\verify.cmd`。运行内网任务还需要目标机器本身具备相应的网络和账号权限。

`scripts/prepare-skill.mjs` 从源码生成 `skill/pagehand/scripts/`。需要改代码时请改根目录下的 `bin/`、`src/` 或 `host/`，再重新生成。仓库按清单组织安装和打包，保留 0.8.0 的浏览器与 CLI 实现。第三方运行时和依赖适用各自的许可证。
