# 接手同一窗口与查看进度

## 先识别谁做了什么

用户说「我已经点好了，继续吧」时，在同一 `--profile` 运行 `ph context --snap`。先看 `handoff.next`、`active` 和 `reviewPages`，对照 `items` 核对人已做过什么。用户正常操作就会留下时间线，无需点「教 AI」。普通页面命令会顺带返回 `context`。Agent 在下一次调用时才能读到变化。

`pages` 优先列当前和待核对的标签，最多 10 个。若有 `morePages`，可用 `ph pages` 查全。加 `--snap` 不会切换标签。当前页稳定可读时，`snapshot.elements` 列出最多 12 个控件，可沿用其中的最新编号。`snapshot.truncated` 表示控件有省略。需要更多控件、正文或具体回执时再用 `snap` 或 `text`。

按 `handoff.state` 决定下一步。`busy`、`held`、`recording`、`confirmation` 时等待当前操作或本人处理。`stopped` 表示本人停止或拒绝，勿自动重试。`pending` 稍后再读，`more` 带 `--since` 续读，`review` 先核对缺失的记录和实际回执。页面已关闭就先核实是否还要重新打开。

离线练习用 `& $node $cli demo handoff`。让人从 A 打开 B，改派负责人、调高优先级，保存再切回 A。即使 A 没更新，也先从 B 核对。已有会话直接查现场，不要再次打开演示页。

```powershell
& $node $cli context --snap --profile handoff09 --agent reviewer
```

- 查看 `items` 的 `source` 和 `page`。`human` 表示人的动作，`agent` 表示命令，`page` 包括网页提示，`system` 标出记录空档或重启。`reviewPages` 提供本次可能需要核对的标签。
- 对照 `pages` 的标签和当前 `session`，重启后编号会复用。`p2` 仅为示例，应替换成未关闭的详情标签。人工接管中也能用 `snap`、`find`、`text`、`attr`、`count` 的 `--page` 只读核对，不抢当前页面焦点。

```powershell
& $node $cli text '#receipt' --page p2 --profile handoff09 --agent reviewer
```

- 验证回执是否包含同一对象、本次变更和预期结果。练习中应读到工单 PH-017 和实际负责人、优先级。已核实则跳过保存。只有页面成功提示，或详情已关闭且无回执时，明确说明未核实的部分。别借用当前页的元素编号。
- 查看 `gap`、`truncated`、`pending`、`warning`、`enabled`。游标失效、截断、标签未同步、写盘异常或暂停记录都可能留下空档。记录看不到的事情仍可能已经发生。

## 交还控制和防止重做

人工点击、按键、编辑、切换标签等会中断自动化。滚轮仅记录方向。遇到 `human-intervention` 或 `paused`，先核对进度和相关标签。已经发出的请求可能继续生效。本人可点「交给 AI」，再在对话中说「继续」。按钮本身不会唤醒 Agent。若用户已明确交还，无需重复询问，仍需遵守原有的业务授权。

已交还但 `handoff.state` 仍为 `paused` 时，按 `handoff.resume` 的 `since` 和 `ifVersion` 执行 `resume`。出现这些字段不代表本人已交还。下例中的 7 和 32 分别代表当前人工操作版本和时间线版本。若已解除接管，直接做剩余步骤。

```powershell
& $node $cli resume --since 7 --if-version 32 --profile handoff09 --agent reviewer
```

恢复只允许后续命令。普通 `run` 和回放不会自动续跑。重新核对最新上下文，决定剩余动作，可在执行前带 `--if-version` 检查。它只校验命令开始时的版本，不能锁住页面。遇到 `stale-state`、`stale-context`、`context-pending` 或 `stale-layout`，重新读取现场，不能只换版本号。若时间线已关闭，无法用版本保护，须重新核对页面和控制权。

同一标签 60 秒内的同名写入可能触发 `repeat-review`。先查业务回执，只有确实未完成且仍有授权才考虑 `--retry`。未触发保护也要自行核对，尤其是不同标签、延迟结果或重复付款。

## 时间线、事件与游标

| 值 | 用途 |
|---|---|
| `context.cursor` | 续读时间线，`ph context --since 0 --limit 400` 从现存最早记录读起，`hasMore` 为真就带返回的 `cursor` 继续 |
| `context.version` | 时间线最新版本，用于 `--if-version` |
| `revision` | 人工操作版本，用于 `resume --since` |
| `events.cursor` | 宿主内存事件序号，`ph events --since 数字` 读取较新事件，最多保留 150 条 |

未命名的 `ph context` 默认查看最新 30 条。多人或多个 Agent 轮流读时，各自选固定短名，用 `--agent` 沿用自己的进度。首次看近期记录，之后看增量。普通页面命令自动回传最多 16 条，也会推进读者进度。命名读者进度在宿主内存中，重启后用保存的时间线 `cursor` 显式续读。

## 让人看到正在做的事

- 已知步骤尽量一次 `run` 完成。回放、批次和普通操作也可用 `--goal`。每个 `--step` 描述实际动作，尤其注明会写入或发送的操作。不要把凭据、账号、真实单号或输入值放进名称。
- 依赖现场判断的探索可以先运行 `ph flow start "定位服务台入口"`，在同一身份逐条操作，例如 `ph snap --step "查找导航入口"`。仍在探索时用 `ph flow finish` 结束。失败、接管或改用 `run`、验收、回放、文件操作、批次会结束探索。
- `ph events` 可在执行中看 `progress.goal`、`message`、`names`、`done`、`active`、`holding`、`held`、`halt` 和 `finished`。`active` 从 0 开始。批次 `index`、`nextIndex` 从原清单第 1 项算，`done` 按去重总量算。探索时只展示实际步骤，不估计总数。
- `& $node $cli demo monitor` 演示 9 步工单查询，身份为 `watch07`。点进度看详情。蓝色标记正在操作，绿色表示控件操作完成，橙色提示需检查。跨框架、页面重绘或用户关闭标记时可能看不到，以结果为准。
- 「暂停」待当前动作到安全位置再停，`holding` 或 `held` 时等待本人点击继续。此时任务还在运行，不要代为解除或重发。「我来操作」和「停止任务」结束当前执行。批次的 `task pause` 是中断操作，恢复前须预览[剩余项](team.md#批量执行与恢复)。

## 保留范围

默认按身份在 `PH_HOME/profiles/身份名/context/history.json` 明文保存最近 400 条、最长 7 天，`PH_HOME` 默认是用户主目录下的 `pagehand`。摘要可能含站点主机、控件短标签和少数下拉选项。输入正文、密码、剪贴板内容、文件路径和原始网址参数不写入该摘要。内嵌框架、画布、自绘组件和系统对话框可能缺失细节。

本人可在「更多 → 操作时间线」查看记录。`ph context off` 暂停记录，既有记录与接管保护保留。`ph context on` 恢复。仅在用户明确要求清空时使用 `ph context clear --execute`。清空时间线不能撤销业务操作。示范、经验和团队知识库分别保存，时间线本身不能直接回放。
