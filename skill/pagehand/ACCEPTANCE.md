# 用 PageHand 验收并复用网页操作

Windows x64 离线版 0.8.0。以下 ph 指随包的 ph.cmd。在 PowerShell 中用命令本身的完整路径，保持当前目录为被验收的项目。默认使用内置 Electron 引擎。

## 从一个能直接运行的例子开始

双击 verify.cmd，或在完整解压的 pagehand 目录执行下列命令。

~~~powershell
.\ph.cmd verify .\verify.example.json --profile practice08
.\ph.cmd memory list --profile practice08
~~~

练习会打开本地页面，确认东区、查工单、核对结果。目标 1002 是待处理，相邻 9001 是已完成。应通过 5 项条件。浏览器「知识库」→「本机经验」可看步骤、关闭学习或忘记一条记录。实际业务用自己的身份。不要复制他人的 profile。

## 把它用到开发项目

让开发 Agent 读取 SKILL.md 并交代验收目标。例如：

> 修复查询后仍显示上一条数据的问题。启动本项目开发服务，用 PageHand 先复现，再修复，按相同条件复验。检查工单号、状态和查无记录。只用测试数据。交付时说明实际结果。

Agent 先确认开发环境和授权范围，查项目已有启动方式。运行之前核对用例来源与每个控件的真实效果。默认读取工作目录下的 .pagehand/verify.json，也可指定任意用例文件。新用例先用真实页面确认标识，再按约定写预期。以下演示一个虚构项目，地址与控件要改成实际值。

~~~json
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
~~~

~~~powershell
# 在项目根目录中，$ph 为当前安装目录内 ph.cmd 的完整路径
& $ph verify --profile dev
& $ph verify .pagehand/verify.json --url "http://127.0.0.1:3000/services" --profile dev --out first.json --evidence
~~~

- URL 允许 HTTP、HTTPS、本机 file 地址及相对用例目录的 ./ 或 ../ 文件。--url 可覆盖用例地址。验收会导航当前标签，建议使用独立开发身份。同一页面可在步骤中多次操作与核对。跨站和意外切换标签会停止。
- 每份用例最多 80 步，最后一步是 assert。点击用 click，输入用 fill，下拉用 select，勾选用 check。动作定位用唯一的主文档 CSS target，fill 和 select 的 value 为字符串，check 的 value 为布尔值。step 为可选步骤说明。需要等待界面就绪时，在动作前加一组 assert。拒绝任意脚本、强制参数、文件操作及识别出的敏感操作。页面自定义动作仍可能有副作用，只用用户允许的测试环境和数据。
- assert 中的 checks 在同一轮 DOM 读取里一起判定，每组 1–24 条。每条写一个 target 和一种条件。text 为去除首尾空白后的可见文字精确相等，contains 为包含非空片段，count 为 DOM 匹配数，visible 为是否可见，enabled 为是否可用，checked 为勾选状态，value 为非敏感字段值。除 count 外，多匹配不会通过。visible 为 false 也允许元素不存在。read 为 true 可取非空可见文字，例如查未知状态时配合同一条的编号检查。最后一组至少要有一个明确预期。长文本回显最多 300 字。
- fresh 是可选的本轮刷新检查，放在触发动作之后紧邻的 assert 中。监测该区域新增、替换、文本变动或忙碌标志变化。没有观察到变化就算旧值相同也不通过。刷新不等于同步结束。若页面先出缓存再出正式结果，请同时检查本次完成提示、回执号或可靠的忙碌状态。检查错行、查无和同编号重复等反例。仅有静态“成功”字样时不要声称业务已办完。
- 每组条件默认等待 4000 毫秒，timeout 可在用例或对应 assert 上指定 1–60000 毫秒。等待期间可暂停、接管。默认严格检查本轮检测到的控制台错误及主文档、XHR、fetch 失败。strict 为 false 时仍返回诊断，只用于事先约定的负例，需人工或 Agent 独立核实预期错误。没有捕获错误不能证明后台无错。结论只覆盖本次检查时点与列出的条件。
- --out 只写新的 JSON 文件。--evidence 将当前可截图的现场保存在 PH_HOME 下的 shots 中。检查 screenshot 或 evidenceError。报告、截图和用例可能含实际数据，请放在授权目录，不随项目或团队知识一起公开。没有 --out 时结果输出到命令行。

## 失败怎么处理

1. 看退出码、passed、failedStep、checks 中的 expected / actual 以及 diagnostics。第 1 步为打开页面。若断言成功但有本轮浏览器错误，检查 consoleErrors 与 network 中的失败路径及状态。必要时查看同一身份的 console --errors、net、snap，区分当前错误与旧日志。
2. 编号错、版本错或健康异常时，查看对应数据来源、绑定与刷新逻辑。控件缺失时先查登录、真实路由、异步加载和标识是否变化。遇到权限、登录和人工接管时先处理这些条件。停止不会撤销已发出的操作。
3. 修复程序，等修改生效，复用同一份用例，以新文件名留证。caseId 标识本次步骤和输入，便于对比。至少复测原失败样例，补一个相邻反例。不能靠改变验收口径消除失败。若验收用例本身有误，记录改动理由后重新建立基准。
4. 交付时说明覆盖范围与未验证部分。PageHand 本身不启动模型，不修改源代码。实际修复和复验由有项目权限的开发 Agent 完成。

## 经验如何留下，如何再用

普通查询可以直接执行，例如下列命令使用练习身份已打开的东区页面。

~~~powershell
.\ph.cmd run --goal "查工单" fill "#ticket" 1001 :: click "#search" :: assert "#grid tbody tr td:last-child" --expect "处理中" --profile practice08
.\ph.cmd memory search "查工单" --profile practice08
~~~

将返回的经验 id 用在下列命令中。先看控件和参数清单，再用新的数据执行。上述单行例子可将本次.json 保存成 {"value1":"0017","expect1":"已完成"}。不同例子的参数名和数量以预览为准。

~~~powershell
.\ph.cmd memory show 经验编号 --profile practice08
.\ph.cmd memory use 经验编号 --params 本次.json --execute --profile practice08
.\ph.cmd memory forget 经验编号 --execute --profile practice08
.\ph.cmd memory off --profile practice08
.\ph.cmd memory on --profile practice08
~~~

- 默认按本机身份收录有稳定定位的路径。普通填查后读取结果可生成 draft，显式核对通过为 checked。日常 run、连续单步或 flow、verify 都可留下经验。已成功的团队查询和示范可保留入口引用，仍须核对原权限。未能安全归纳的路径会跳过。
- open、snap 和 kb search 会附带相同地址的相关经验提示，最多 3 条。memory list 可列出其他页面的经验。输入值、结果正文、期望值、原始 URL 路径和查询串不写入经验索引。索引保存站点、完整地址的匹配摘要、简短任务名、定位、条件类型与成功次数。名称和控件标识仍可能敏感，请使用不含个人信息的通用名称。
- 直接复用限于相同地址、稳定字段、一次可识别的只读查询按钮及末尾断言。使用前核对业务范围，相同网址可能切换组织。复用时先检查查询按钮用途，再逐步核对控件，查询后还需观察结果变化。控件或结果核对失败会转为 review，重新验证后才能恢复。历史通过不能替代今天的检查。
- 经验保存在 PH_HOME/profiles/身份名/experience/index.json。默认 PH_HOME 是用户主目录下的 pagehand。最多保留最近 150 条，关闭学习保留已有记录，停止自动推荐、写入和执行经验。团队交接仍使用 TEAM.md 中经审核的任务 JSON。
