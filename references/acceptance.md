# 开发后在真实浏览器验收

## 从页面行为定义成功

开发 Agent 在用户允许的项目内负责编写用例、启动服务、诊断修复和复验。PageHand 负责真实页面操作和断言。不要把例行验收交给用户。

1. 查看需求、项目说明、已有测试和工作目录的 `.pagehand/verify.json`。读懂地址、输入及每一步的真实效果。按项目方式启动或复用授权开发服务，验证服务已就绪。不要猜端口、向生产环境试写或擅自发布。
2. 选独立测试身份和脱敏数据。优先复用覆盖本次改动的用例。没有时读页面和稳定标记，按需求补最小 JSON，覆盖正常路径和一个容易失败的边界，如旧结果未刷新、查无记录或返回相邻行。可复用的放项目约定目录，一次性的放临时目录。
3. 保持当前工作目录为开发项目，使用 `SKILL.md` 中设定的绝对路径变量。默认读取 `.pagehand/verify.json`。下面两条命令按需任选，第二条演示覆盖测试地址并留证。测试地址和报告位置换成实际值。

```powershell
& $node $cli verify --profile dev
& $node $cli verify '.pagehand/verify.json' --url 'http://127.0.0.1:3000/services' --profile dev --out 'first.json' --evidence
```

只想试用时用 `& $node $cli demo verify`，无需启动开发服务。它在 `practice08` 身份运行 `assets/verify.example.json`。应通过 5 项条件，包括 1002 为「待处理」，与相邻 9001 的「已完成」区分。`& $node $cli memory list --profile practice08` 查看是否已 [积累经验](workflows.md)。

## 设计可复现的用例

以下示例用同一轮检查确认环境、目标编号、版本和健康状态。`#signal` 应代表本次查询完成，按项目实际状态设计。用例 JSON 不超过 500 KB。

```json
{
  "name": "核对联调发布结果",
  "url": "http://127.0.0.1:3000/services",
  "timeout": 5000,
  "steps": [
    {"cmd":"assert","checks":[{"target":"#env","text":"联调环境"}]},
    {"cmd":"fill","target":"#service","value":"0101"},
    {"cmd":"click","target":"#search","step":"查询服务"},
    {"cmd":"assert","fresh":"#data","checks":[
      {"target":"#signal","text":"同步完成"},
      {"target":"#data .key","text":"0101"},
      {"target":"#data .version","text":"3.6.1"},
      {"target":"#data .health","text":"健康"}
    ]}
  ]
}
```

- `url` 支持无凭据的 HTTP、HTTPS、本机 file 地址，或用 `./`、`../` 相对用例文件所在目录指定页面。`--url` 可覆盖地址。验收会导航当前标签，跨站或意外切换标签会停止。
- `steps` 写 1–80 步，最后一步必须是 `assert`。动作使用唯一的主文档 CSS `target`。`click` 点击，`fill` 输入字符串，`select` 选择字符串值，`check` 设布尔值。可选 `step` 写给人看的动作说明。需要等待界面就绪就在动作前添加断言。避免依赖页面临时编号。用例不支持脚本、强制参数、文件操作或识别出的敏感动作。自定义控件仍可能有副作用。
- `assert.checks` 每组 1–24 项，必须在同一次 DOM 读取里一起通过。每项写 `target` 和一种条件。`text` 比较去除首尾空白后的可见文字，`contains` 匹配非空片段，`count` 比较匹配数，`visible`、`enabled`、`checked` 用布尔值，`value` 对比非敏感字段。除 `count` 外，多匹配不通过。`visible: false` 也允许元素不存在。
- 查询未知状态时，先对同一条记录的编号做明确断言，再用 `{"target":"#data .health","read":true}` 取非空可见文本。最后一组至少含一项明确预期，长文本最多回显 300 字。
- `fresh` 要放在紧跟触发动作的 `assert` 上，检查区域新增、替换、文本或忙碌标志变化。相同的旧值不会单独通过。若页面先展示缓存，再展示本次结果，另查可靠的完成提示、忙碌状态或回执号。单看静态「成功」不能证明办理完成。
- 每组默认等 4000 毫秒，可在顶层或 `assert` 上设 `timeout`，范围为 1–60000 毫秒。默认严格检查本轮观察到的控制台错误、失败请求及记录溢出。仅事先约定的负例才考虑 `"strict":false`，仍要核对返回诊断是否符合预期。

## 出错后诊断与复验

- 查退出码和 `passed`，读 `results`、`failedStep`、`command`、`checks` 的 `expected` 与 `actual`。第 1 步包含自动打开页面。检查 `diagnostics.consoleErrors`、`network` 和 `overflow`。必要时同一身份再用 `snap`、`console --errors`、`net` 查现场。
- 目标缺失先查登录、路由、异步渲染和定位变化。编号、状态或版本不对，再查数据来源、绑定与刷新时机。同类失败重现时换取证方法。遇到登录、界面确认或 [人工接管](handoff.md) 先处理控制权和权限，已发请求先核实。
- 修复后等待程序更新，以同一用例复测，检查相邻反例。`caseId` 有助于核对步骤和输入是否一致。不要删断言、按错误的实际值改预期或关掉严格模式来消除失败。若原用例有误，说明理由并重建基准。
- `--out` 仅写新 JSON 文件。`--evidence` 尝试在 `PH_HOME/shots` 留图，查 `screenshot` 或 `evidenceError`。写报告失败也可能已执行页面动作。涉及布局时实际查看截图。诊断、截图和用例可能含业务数据，仅保存在允许的位置。
- 交付时说明本轮通过、失败及未覆盖的条件。无浏览器报错不能证明后台无错。只停止本次由自己启动且已不再需要的临时服务。
