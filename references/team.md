# 团队知识库与批量查询

需要复用同事教过的只读查询，先看[查找与预览](#查找与预览)。拿到分享文件时看[导入和启用](#导入和启用)。每人独立登录、核对并启用。需要时再看[批量执行与恢复](#批量执行与恢复)、[创建与分享](#创建与分享)。

## 外部业务知识库与 PageHand

外部业务知识库可以提供页面入口、字段含义、操作路径、适用角色和版本变更。由 Agent 按该知识库的接口或文档查阅。PageHand 负责打开真实页面、核实现场、执行授权步骤和读取回执。`ph kb search` 搜索当前身份的 PageHand 本地知识库。外部页面地图、源代码和变更记录不会自动进入这里，也不可直接当作 PageHand 分享文件导入。

例如同事说「查派单进度」时，外部资料可能指向旧版「工单中心」。先核对部署版本、所属部门和页面标题，再用 `ph snap` 确认输入框、查询按钮和目标列。若新版改成按批次检索，旧方法不能继续按工单号执行。把不匹配的入口、字段和版本交给外部知识库维护流程，再按当前页面核实新路径。无需把整份知识库复制给浏览器。

## 查找与预览

先确认用户指定的身份和部门。以下 `member06`、`东区进度示例` 和编号仅为离线练习。实际业务替换为本人的身份、任务和数据。

```powershell
& $node $cli kb search '派单进度' --limit 4 --profile member06
& $node $cli kb show '东区进度示例' --profile member06
& $node $cli kb check '东区进度示例' --profile member06
& $node $cli task run '东区进度示例' --value '1002' --profile member06
```

- `kb search` 按业务名、别名、页面、范围、控件和结果列做本地匹配。查不到就换短词或 `kb list`。查看 `matched`、`matchedControls` 与 `here`。页面卡片只给定位线索，现场用 `kb check` 和 `snap` 核对，不凭排名执行。
- 查看 `summary`、`data.rules`、`allowed` 和 `revision`。核对本人账号、页面和可见组织标记。多个部门共用一个站点时尤其要分清。工具匹配来源、路径、常见 `#/` 路由和控件，忽略查询串。租户只靠 URL 参数区分且没有独立可见标记时停止。
- `task run` 不带 `--execute` 默认预览。只问实际状态就读取返回列，不猜期望。有明确期望时同时指定 `--field 状态 --expect 已完成`。核对范围、首项、规则和权限后才加 `--execute`。可带预览的完整 `--revision` 锁定版本。
- 只核对目标编号所在行。东区 1002 实际为「待处理」，旁边 9001 的「已完成」不能作为 1002 的结论。若要求 1002 已完成，应返回 `mismatch`。换到其他区域后，东区任务应无法正常预览。

## 导入和启用

离线演练先运行 `& $node $cli demo member`。窗口点「更多 → 知识库 → 导入文件」，选 `assets/team-sample.json`，核对并导入「东区进度示例」。或使用以下 CLI，先看预览再决定是否保存。

```powershell
$share = Join-Path $root 'assets/team-sample.json'
& $node $cli kb import $share --profile member06
```

经授权保存后继续核实站点、所属部门、字段、完整规则、查询用途和按钮效果。若名称已存在，用 `--as 新名称` 同时预览和导入。

```powershell
& $node $cli kb import $share --execute --profile member06
& $node $cli kb check '东区进度示例' --profile member06
& $node $cli task allow '东区进度示例' --profile member06
```

确认本人有权限且明确允许启用这一版本，才点「核对并启用」或执行 `& $node $cli task allow '东区进度示例' --execute --profile member06`。启用不会发起查询。若结果表头仅在查询后出现，先让有权限的人使用无敏感信息的样例查一次。撤销启用用 `task revoke 名称` 预览，获得授权后加 `--execute`。

## 批量执行与恢复

单个编号用 `--value`。清单用 `--input` 传 UTF-8 CSV 或 JSON，单批 1–200 项。多字段 CSV 需要与任务字段名一致的表头，JSON 用字段值为字符串的对象或对象数组。保留 `0017` 等前导零，表格软件中按文本导入编号。相同的完整参数组只查一次，按原始清单顺序返回。

```powershell
$list = Join-Path $root 'assets/team-list.csv'
& $node $cli task run '东区进度示例' --input $list --profile member06
```

先核实预览的 `planned`、`first`、`indices`、`repairs` 再试 1 项。以下练习有 20 项，重复 1 项，首项 1001 为「处理中」，执行后待查 18 项。

```powershell
& $node $cli task run '东区进度示例' --input $list --limit 1 --execute --profile member06
& $node $cli task jobs --profile member06
```

从执行结果 `id` 或 `task jobs` 找到准确批次。恢复时保持原任务版本、输入和核对条件。先执行下面第一条预览，确认仅剩待查项才执行第二条。如需导出再给结果命令附加 `--out '.\核对结果.csv'`，已有文件不会被覆盖。

```powershell
& $node $cli task resume '批次编号' --profile member06
& $node $cli task resume '批次编号' --execute --profile member06
& $node $cli task results '批次编号' --profile member06
```

- 审查 `stop`、`remaining`、`exceptions`、`counts` 和每行 `state`、`values`。`verified` 代表该行已核实，业务结论看实际返回列。`duplicate` 通过 `sameAs` 引用来源行，还要看 `sourceState`。`empty` 无记录，`ambiguous` 同号多条，`mismatch` 编号或期望不符，`incomplete` 关键值缺失或过长。不要随意选第一行。
- 离线练习应核实 16 项、异常 3 项、重复 1 项、待查 0 项。9999 查无记录，8888 多条，7777 返回其他编号，第 17 项引用第 2 项。可在「批次记录 → 只看异常」检查后导出。
- `scope`、`changed`、`denied`、`offline`、`timeout` 等会中断后续查询。先修正页面、权限或网络，确认有重查必要才用 `task resume 批次编号 --retry` 预览可重试项和待查项，再决定是否加 `--execute`。避免重发整批。
- 面板「暂停」可以原地继续。`task pause`、人工点击、停止任务会中断批次。按 [交接流程](handoff.md) 核实已完成的工作。普通 `resume` 只交还控制，`task resume` 才续跑。
- 结果限可见区域，最多检查 1000 行。虚拟滚动、分页、多层表头、跨框架、合并业务单元格或异步加载都可能导致遗漏。不要由当前唯一行推断全库唯一。

## 创建与分享

1. 选反复发生、能按唯一编号核对的只读查询。登录、选择组织和切到目标标签在录制前完成。`kb inspect` 查看页面、标记和表头。经同意可用 `kb capture 服务台 --tags "查单,工单"` 预览，再加 `--execute` 收录当前页。只收录当前可见控件，动态按钮需在对应状态核对。
2. 离线教学运行 `& $node $cli demo team`，身份 `coach06`。在东区点「教 AI」，填 1001 后点「查询」，再点「完成」。有效流程限同页 1–12 个填写或选择动作，最后点击一次明确的原生查询按钮。审批、写入、上传、下载、脚本、表单提交和跨页操作另行处理。
3. 在「更多 → 知识库 → 从示范创建」指定名称、别名、输入和返回列，检查部门、唯一结果容器和编号规则。东区例子的工单号应为 4 位数字。或使用下列命令，按 `record list` 返回的示范名替换。

```powershell
& $node $cli record list --profile coach06
& $node $cli task teach '东区进度' --from '实际示范名' --tags '派单进度,查工单' --profile coach06
```

4. 自动识别不足时，在预览与保存中都加入 `--rules 规则.json`。定位用简单的 `#id`、`.class` 或 `data-testid`。表格须有可见 `thead` 和 `tbody`。固定顺序单行结果可选 `format` 为 `parts`，提供 `separator`。约束支持 `text`、`digits`、`code`，`min` 和 `max` 指字符数，`options` 限定枚举。`code` 接受英文字母、数字、短横线和下划线。

```json
{
  "scope": "#warehouse",
  "equals": "南仓",
  "root": "#dispatch",
  "format": "table",
  "key": "出库单号",
  "id": "运单",
  "columns": ["运单", "状态"],
  "empty": "未找到记录",
  "constraints": {"出库单号": {"type": "code", "min": 3, "max": 12}}
}
```

这里假定页面上的「运单」与所填「出库单号」值相同。若二者本来不同，改用实际对应的主键。一单多包时由人核对各包裹，不能将首行状态当整单状态。

5. 确认无误且同意保存时，给原 `task teach` 加 `--execute`。录制者本人也要另行启用。用不同编号以及查无、错号、多条样例验证。控件消失后，仅当同名、同类型且唯一匹配时才可能临时修正定位。核对 `repairs`。组织标记、结果列或业务语义改变时重录或重配，新版本换名保存。
6. 用 `& $node $cli kb export '东区进度' --out '.\东区查询.json' --profile coach06` 导出到新文件。检查完整 JSON 的业务路径、字段、别名和控件文字。仅分享审核过的文件给获授权同事。接收方独立导入、核对并启用。不要传登录态、原示范、个人身份目录或实际批次结果。

## 本地存储

`PH_HOME` 默认在用户主目录下的 `pagehand`。`profiles/身份名/knowledge` 下有 `cards`、`permissions`、`jobs` 和 `reports`。批次输入、结果为本机明文。窗口导出的分享文件在 `PH_HOME/shares`。知识文件不携带操作历史、授权或浏览器登录态，但业务地址和标签仍可能敏感。身份和版本启用用于降低误用风险，实际权限取决于业务系统和本机文件访问。部署前核对数据留存和模型可见范围。
