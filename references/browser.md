# 网页操作与诊断

按需查阅[识别控件](#识别控件)、[常用操作](#常用操作)、[登录与确认](#登录与确认)、[内网连接](#内网连接)、[退出与升级](#退出与升级)、[文件传输](#文件传输)、[错误与环境](#错误与环境)。下列 `ph` 代表已经定位的 `& $node $cli`。命令中的地址、元素编号、路径和身份均按现场替换。仅访问公开接口且不依赖浏览器时，可直接用已有 HTTP 工具。

需要显示或唤回可见窗口时执行 `ph show --profile 身份名`。沿用已有身份，不重新打开用户正在处理的页面。离线体验可用 `ph demo` 查看练习清单。练习命令各用独立身份，双击欢迎页中的链接则沿用当前身份。

## 识别控件

1. 首次查看用 `ph snap --limit 20 --no-text`。`elements` 列出 `ref`、`role` 和可见 `name`。按名字查可用 `ph find "查询"`，取具体内容用 `ph text "@e7"`。在 PowerShell 里给 `@`、`#` 开头的参数和含空格路径加引号。
2. `truncated` 大于零表示未显示全部，增加 `--limit`、`--budget` 或滚到目标。默认正文约 300 字，整体预算约 900 token，可加 `--text-limit 1000 --budget 2000`。`folded` 表示多个同类元素，核对 `refs` 明细，不要直接点汇总行。
3. 页面每次导航、刷新列表、打开弹窗或重新获取快照后，用最新匹配项。`blocked` 表示有遮挡，先检查浮层。稳定且唯一的 CSS 选择器适合重复使用。多匹配优先收窄至同一条记录。明确位置才用 `--index`，从 0 开始。
4. 开放的 Shadow DOM 优先用快照编号。看 `frameList` 与 `frames`，`@f1:e7` 指第 1 个子框架里的 e7。封闭影子树、跨域框架或自绘控件可能无法读取。仅在有权限且能独立工作的情况下才直接打开框架网址。

## 常用操作

| 意图 | 示例 |
|---|---|
| 打开或导航 | `ph open "http://oa/" --new`、`ph back`、`ph forward`、`ph reload`。默认在当前标签打开，`--new` 另开 |
| 选标签 | `ph pages` 列出标签，`ph tab` 新建，`ph use p2` 切换，`ph close-page p2` 关闭。避免关闭用户标签 |
| 核对后台页 | `ph snap --page p2`、`ph text "#receipt" --page p2`。仅在需要操作时切到目标标签 |
| 填写 | `ph fill "@e1" "关键词"` 覆盖内容，`--submit` 直接回车。联想输入用 `ph type "@e1" "关键词"`。不能填写先用 `ph attr "@e1" type` |
| 操作 | `ph click "@e3"`、`ph hover "@e2"`、`ph press PageDown`、`ph select "#area" east`、`ph check "#onlyOpen" --off` |
| 滚动 | `ph scroll --by 800`、`ph scroll --to "@e8"` |
| 等待 | `ph wait "#found" --timeout 20000`、`ph wait --text "已找到"`、`ph wait --url "/result"`、`ph wait --idle` |
| 核实 | `ph count ".row.open"`、`ph attr "#state" title`、`ph assert "#status" --expect "处理中"` |
| 留证 | `ph shot --full --out "现场.png"`，检查实际返回路径和图片内容。避免保留敏感内容 |

`run` 里用单独的 `::` 分隔动作。`--profile`、`--compact`、`--headless` 作用于整组，`--timeout`、`--limit`、`--submit` 跟在所属动作后。`--compact` 输出单行 JSON，`--raw` 保留完整响应。`failedStep` 从 1 开始，之前的步骤可能已生效。异步查询核对本轮变化及最终结果，旧成功提示和网络空闲均不足以证明这次完成。需要多条件一起核对可用 [验收用例](acceptance.md)。避免用 `eval` 执行长循环或绕过用户控制。

## 登录与确认

- 先用 `ph login check`。若当前页已是登录页，交给用户在可见窗口登录。必要时 `ph login open` 打开登录页。授权弹窗可能自动关闭，先用 `ph pages` 看实际标签。本人完成后通过 `ph login done` 和目标页核实账号与组织，遇到接管按 [交接流程](handoff.md) 恢复。不要索要或代填密码、验证码，也不要绕过登录或平台防护。
- 会话按身份保留，网站仍可能使其失效。无头模式无法让用户在该窗口完成登录或确认。用户明确允许接入已有调试浏览器时，旧兼容路径支持 `--engine edge --attach 9222`。时间线与交接使用默认 Electron。
- 页面可能一次点击就直接写入。删除、支付、下单、解绑、群发等动作收到 `needs-confirm` 时，说明实际对象与后果，得到用户明确同意后才对该单步考虑 `--force`。它不适用于同意网页弹窗、重复提交或清空历史。不要自动执行错误提示里的重试命令。
- 原生确认框由本人选择。取消、45 秒无答复、无可见窗口都不批准。收到 `confirmation-declined` 或 `review-required` 就停止，核实已产生的结果，不绕过或再次触发。

## 内网连接

**先看模式。** 此内网包的 Electron 默认开启全信任。双击、命令行、无头任务和验收共用该设置。窗口地址栏显示「内网全信任」，同一身份执行 `ph status` 或 `ph doctor` 可核实 `fullTrust`。没有该字段时核对版本和引擎。

- **全信任（true）**：业务标签页自动接受服务器证书，包括自签、名称不符或过期证书。IPv4 和 IPv6 统一归为本地网络，无需逐站申请。HTTP 跳转、HTTPS 接口、旧 HTTP 资源和 WSS 沿用该模式。它无法验证对端身份，所有可达的公网地址也会被信任，仅用于隔离内网。
- **严格模式（false）**：使用正常的证书校验。旧版的单窗口人工核对流程仍然可用。浏览公网时使用此模式。
- 跨模式分别保存网站 Cookie、会话备份和缓存。首次切换可能需要重新登录。同一身份的操作时间线、知识库和示范仍然共用。需要隔离这些记录时另选 `--profile`。

**切换模式。** 先保存所有标签页中的工作，确认没有运行中的任务，用 `ph stop` 退出对应身份。修改安装目录中的 `scripts/network.json`，设为 `{"fullTrust":false}` 或 `{"fullTrust":true}`，重新启动后再核实。缺文件时使用严格模式，配置值必须是 JSON 布尔值。仅临时使用严格模式时，可以在一个新的 PowerShell 窗口执行以下命令。使用 [Skill 入口](../SKILL.md#直接调用) 定义的变量。

```powershell
$env:PAGEHAND_FULL_TRUST = '0'
& $node $cli show --profile strict
& $node $cli status --profile strict
```

环境变量 `1` 或 `0` 优先于安装配置，仅影响从该环境启动的进程。该窗口中后续操作保持相同设置和身份。出现 `mode-conflict` 时先执行 `ph status` 确认正在运行的模式，保存后退出再切换，或选另一身份。不要替用户直接重启有工作现场的窗口。

**检查连接。** 以正常浏览器最终地址栏为准。地址栏、`open`、`goto`、`run` 和 `verify` 支持 `oa/work` 和 `192.168.56.10:8080/app`，缺省 HTTP。HTTPS 需写完整地址，例如 `https://oa:8443/app`。不会自动降级、改 DNS 或更改系统代理、系统证书库。

失败时读 `reason` 或 `ph status` 的 `navigation`。页面打开但数据缺失可查 `ph net` 和 `ph console --errors`，区分网络、跨域配置、权限和前端错误。网站登录、客户端证书、同源策略、CORS、内容安全策略和内核保留端口仍有效。仅分享错误码、协议、端口和代理策略，不外传业务地址或登录参数。

| 错误码或现象 | 如何继续 |
|---|---|
| `ERR_SSL_PROTOCOL_ERROR` | 核对服务是否在这个端口提供 TLS。查看反向代理的协议和 TLS 配置 |
| `ERR_CERT_DATE_INVALID` | 核实本机时间和服务证书有效期，必要时让管理员续签 |
| `ERR_CONNECTION_REFUSED` | 核对虚拟机内的监听地址、端口及端口映射 |
| `ERR_TIMED_OUT` 或 `ERR_ADDRESS_UNREACHABLE` | 核对内网连接、路由、虚拟机网络模式与访问策略。不要把上一个页面当成本次结果 |
| `ERR_PROXY_CONNECTION_FAILED` 或 `ERR_TUNNEL_CONNECTION_FAILED` | 对照系统代理策略和内网例外，`direct` 为直连，`proxy` 为代理，`mixed` 为混合策略。不要自行更改全局代理 |
| `ERR_UNSAFE_PORT` | 使用业务方提供的可用 Web 入口或反向代理地址 |

### 严格模式下的证书确认

出现 `ERR_CERT_AUTHORITY_INVALID` 或 `ERR_CERT_COMMON_NAME_INVALID`，优先用证书覆盖的域名及企业受信任的证书链。若必须通过 IP 访问，PageHand 可见窗口会为符合条件的 HTTPS 主页面显示证书核对页。请本人对照管理员提供的**服务器叶证书 SHA-256 指纹**，核实全部字节、地址、端口和有效期。若只有服务器侧 PEM，可让管理员执行 `openssl x509 -in server.crt -noout -fingerprint -sha256`。不能只拿同一条未验证连接给出的指纹作证明。核实后本人可勾选并点「仅本窗口信任并打开」。访问成功后，确认账号、范围和任务状态，用户准备好时再交还自动化。

仅限私有 IPv4（10/8、172.16/12、192.168/16）、IPv6 唯一本地地址或回环 IP，限有效期内证书，核对入口只出现在主页面 GET 失败时。信任限本窗口的对应 IP、端口、证书及错误类型。关闭窗口即失效。后台、过期证书、其他来源的接口请求没有自动放行。

## 退出与升级

关窗口、Alt+F4、关闭最后一个标签或按 Ctrl+W 关闭最后一个标签，会保存登录态并退出当前身份。最小化、关闭其他标签、网页崩溃或自动化暂时关完所有标签时，宿主可继续工作。无头任务结束后请用 `ph stop --profile 身份名`。

要移动或删除安装目录时，先保存窗口中的工作。在安装目录外的 PowerShell 按 [Skill 入口](../SKILL.md#直接调用) 设置变量。仅在用户明确要求全部退出且确认列出的任务都可关闭时，才执行 `stop --all`。

```powershell
& $node $cli status --all
# 确认列出的所有身份和后台任务都可以退出后再运行下一行
& $node $cli stop --all
& $node $cli status --all
```

`count` 为 0 表示没有发现当前安装目录、当前数据目录中仍在响应的新版 Electron 宿主。普通 `status` 和 `doctor` 可能再次启动宿主。旧版本未登记安装目录，可用相应版本的 `ph stop --profile 身份名`。仍被占用时检查是否有终端的工作目录位于包内，或用 Windows 资源监视器的「关联的句柄」搜索完整目录。不批量结束系统中其他 Electron 程序。删除安装目录无需删除保存身份和知识库的用户数据。

## 文件传输

在系统对话框出现前直接用 `upload` 或 `download`，无需先点按钮。若已经弹出，先让用户取消。在 `demo record` 启动的 `demo05` 练习页上可用本地数据验证，文件名只在练习页显示。

```powershell
& $node $cli upload '#choose' (Join-Path $root 'assets/params.example.json') --profile demo05
& $node $cli download '#export' --dir '.\报表' --profile demo05
```

- 真实网站选文件后可能立即上传，只选用户允许交给当前站点的文件。多文件接在选择器后。`selected` 只代表控件选中，可加 `--verify "#receipt" --expect "已收到"` 等待提示，再核对文件名、收件人和实际回执。额外提交单独核对授权。空文件只有在用户确实需要时才用 `--allow-empty`。默认等文件选择器 10 秒。
- 下载要固定文件名用 `--out ".\报表\六月.csv"`，跟随网站文件名用 `--dir ".\报表"`。两者互斥，默认在 `PH_HOME/downloads`。确认 `state=completed`、`path`、`bytes` 和内容。默认等 60 秒，`--timeout` 单位为毫秒。
- 超时或收到 `already-selected`、`repeat-review`、`exists` 时，先查网站回执和本地文件。`requests` 含后台流量，不能用来判断文件已送达。确认需重发且获授权才用 `--retry`，同名文件仍不会覆盖。
- 仅适用于当前标签的标准 HTML 文件框和浏览器下载。目录选择、打印、第三方程序、自定义文件系统弹窗及跨框架上传可能需要人处理。

## 错误与环境

| 退出码 | 下一步 |
|---|---|
| 0 | 命令返回。另查业务回执、验收断言或批次异常 |
| 1 | 读 `error`、`message`、`diag` 和 `next`，区分页面、目标和环境 |
| 2 / 4 | 分别是需要登录和需要本人输入口令，交还窗口 |
| 3 | 需要确认。先看具体动作，清空时间线等命令用专门选项 |
| 5 | 人工接管，核对时间线和页面后再决定后续动作 |

- `ph diag "#目标"` 查看相近元素。优先看 `onLoginPage`、`loginWall`、`dialogs` 和权限，再看 `similar`、`suggest.selector` 与 `matches`。遇到 `not-visible` 核对 `diag.inputs`、遮挡和异步加载。确认同一目标后只修正失败的一步。
- `ph console --errors` 查页面报错，`ph net --filter "关键字"` 查失败请求，必要时截图。`ph status` 看身份和引擎，`ph doctor` 查内核与目录。宿主日志位于 `PH_HOME/runtime/身份名/daemon.log`。`PH_HOME` 默认是用户主目录下的 `pagehand`。
- 窗口意外消失先看 `status`。崩溃后 `open` 可重建窗口，出现 `recovered` 时重新核对页面。Electron 的 `stop`、`close-browser`、`restart` 会关闭该身份的窗口。升级或切换版本前让用户保存工作，确认不再使用后才结束旧宿主。测试可改用独立的 `--profile`。结束练习以 `stop` 为最后一条命令。随后执行 `status` 会重新启动宿主。
- Windows x64 离线包自带运行环境。只拿到源码时需 Node.js 22.12+ 和 `scripts` 的依赖，在允许联网安装时可执行 `npm ci --include=dev --prefix (Join-Path $root 'scripts')`。内网优先取完整离线包，不复制别人的浏览器身份。
