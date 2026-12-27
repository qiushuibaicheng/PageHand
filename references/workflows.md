# 个人示范与本机经验

用户说「用刚才教你的方法」时，先用 `ph replay` 预览最近可执行的示范。核对名称、起始页和业务意图，最近保存的示范可能因需要人工步骤而被跳过。若用户给了名字，直接用 `ph replay '示范名'`。若从未教学，可找[团队任务](team.md)或[本机经验](#从成功查询积累经验)。时间线只用于[核实交接](handoff.md)。

## 录制和找回

**本人教学。** 在已登录的起始页点「教 AI」，示范一次，点「完成」直接保存。若想命名或指定结果区域，在完成前点「检查步骤」，设置后点「保存示范」。要复用时点保存提示「再用一次」，或从「更多 → 我的示范」找到它，换参数检查后点「确认并执行一次」。教学不会自动开始第二次执行。

**Agent 协助。** 用户说「我来演示」时，可在当前身份用 `ph record start 工单查询` 开始。录制期间自动化暂停。用户说演示完成后，先看 `ph record status`，若仍在录制才用 `ph record stop 工单查询` 保存。等本人交还控制后再执行后续操作。

- `ph record undo` 仅删除录制末步，不会撤销网页操作。`ph record cancel` 放弃录制。`ph record verify "#result"` 指定唯一结果容器，省略目标可取消指定。避免敏感字段。
- `ph record list` 返回 `folder`、`items`、`latest`。示范按身份保存在 `PH_HOME/profiles/身份名/workflows`。重启后沿用原身份，不跨身份猜测。
- `ph record show 名称` 查原件。核对 `name`、`start`、`steps`、`fields`、`verify`、`manualAt`。有歧义时再请用户选择。若含人工步骤，不能回放整段。仅当前段有独立用途时用 `ph record trim 原名 --to 新名` 另存并重新选结果区域。登录、文件、跨标签、审批和敏感操作单独处理。

## 换参数回放

先预览示范，确认账号、站点、路由、组织、按钮目的与当前业务对象。示范保留路径、标签和定位信息。Agent 根据用户这次的要求填入参数，无需用户写配置。参数文件是 UTF-8 JSON，按 `fields` 中的唯一标签或字段键提供非空字符串，重名时用键。例如 `{"value1":"1002"}`。不要填入密码、文件路径或真实凭据。

以下练习用 `& $node $cli demo record` 打开本地工单页，身份为 `demo05`。演示查 1001，保存为「工单查询」。若从双击欢迎页直接进入练习，沿用 `default`，按实际示范名替换。

```powershell
& $node $cli record list --profile demo05
& $node $cli replay '工单查询' --profile demo05
```

**先看预览的 `onStartPage`。** 为 `false` 时不执行。重启后示范还在，页面可能已关闭。用 `ph context --snap` 核对已有标签。用户已交还控制且目标明确时，优先回到对应标签。若尚未打开，核对 `start` 和 `route` 与获准访问的页面一致，再用 `ph run open '已核实的起始页' --new :: snap` 打开并核对控件。随包练习用本安装的 `assets/demo.html`，不要打开旧安装路径或猜测原网址参数。

确认预览对应本次业务、账号和对象后，明确指定审过的名字执行，防止误选另一份刚录的示范。

```powershell
$params = Join-Path $root 'assets/params.example.json'
& $node $cli replay '工单查询' --params $params --execute --verify '#result' --expect '1002' --profile demo05
& $node $cli text '#result' --profile demo05
```

`demo05` 的 1002 应显示「打印机安装、已完成」。东区团队练习的 1002 则是「待处理」，不可混用。`completed` 与 `results` 只说明动作。`--verify` 指定核对变化的区域，`--expect` 给出预期文字。未指定时系统尝试按编号或首个参数识别常见结果区。`receipt.level=text` 仅是文字证据，仍要看同一行的对象和实际状态。

| `receipt.state` | 后续 |
|---|---|
| `verified` / `empty` | 核实编号和返回值，`empty` 表示本次未查到 |
| `pending` / `unknown` / `mismatch` | 等待或读取现场核对，不能把旧值当作新结果，不自动重发 |
| `denied` / `offline` / `failed` | 分别检查权限、网络、页面错误。优先确认已发出的请求 |
| `selected` / `received` | 分别表示已选文件、观察到接收提示。再核对文件、收件方和回执 |

## 从成功查询积累经验

默认学习本身份的稳定操作。`run`、连续单步、`flow` 及 `verify` 都可留下经验。返回 `learned` 才表示本次自动记录成功。结束于读取可能产生 `draft`，显式核实后可成为 `checked`。草稿仅作线索，`review` 需重新验证。已成功的团队任务或示范可能留有入口引用，仍要回原流程预览并核对权限。

例如先运行 `& $node $cli demo verify`，在 `practice08` 打开的东区练习页查询一条已知的单行结果。

```powershell
& $node $cli run --goal '查工单' fill '#ticket' '1001' :: click '#search' :: assert '#grid tbody tr td:last-child' --expect '处理中' --profile practice08
& $node $cli memory search '查工单' --profile practice08
```

`open`、`snap`、`kb search` 会提示同页相关 `experience`。`memory list` 可查其他页面的经验。自动验收积累的经验可能叫「页面核对」。关键词搜索为空时，用验收结果中的 `learned.id` 或 `memory list` 核对。看 `items` 判断命中，`total` 表示总数。把 `经验编号` 替换为本次返回的 id。

```powershell
& $node $cli memory show '经验编号' --profile practice08
& $node $cli memory use '经验编号' --profile practice08
```

未带 `--execute` 只预览。检查 `samePage`、`reusable` 均为真，站点和组织无误，控件确实是用户允许的只读查询。直接复用适用于同一地址、稳定输入、一次查询点击加末尾断言的路径。按 `params` 逐个提供本次 `value1`、`expect1` 等正确类型的值，保留前导零。上面的单行练习可把 `{"value1":"0017","expect1":"已完成"}` 保存在工作目录的 `本次.json`，再执行：

```powershell
& $node $cli memory use '经验编号' --params '.\本次.json' --execute --profile practice08
```

未知结果不要猜期望，改用 [用例](acceptance.md) 核对当前对象并以 `read` 取实际值。控件或结果不符、地址变更、组织切换时停止复用，查现场再重新验证。

## 管理经验

按身份最多保留最近 150 项，位于 `PH_HOME/profiles/身份名/experience/index.json`。索引保留站点、地址匹配摘要、简短名称、定位、条件类型和成功次数，不保存参数值、结果正文、原始网址路径或查询串。名称和标识仍可能敏感。

本人可在「更多 → 知识库 → 本机经验」检查、关闭或忘记。`ph memory off` 暂停推荐、学习和执行，保留已有经验。`ph memory on` 恢复。`ph memory forget 经验编号` 先预览，仅在用户要求移除时加 `--execute`。不要把个人资料目录直接共享给同事。
