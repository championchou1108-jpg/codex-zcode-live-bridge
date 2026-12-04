# Codex ↔ ZCode Live Bridge

**Connect active Codex Desktop and ZCode Desktop conversations on the same Windows PC.** Send tasks to a native ZCode session and route its reports back to a designated Codex conversation, keeping the work visible in both apps.

将任务发送到 **ZCode Desktop 正在运行的原生会话**，并将结果回报到指定的 **Codex Desktop 对话**。派工、过程和结果都保留在各自可见的对话中。

```text
Codex 对话 ──任务──▶ ZCode 原生会话
Codex 对话 ◀──回报── ZCode 原生会话
```

- **适合谁 / Who is it for:** 希望在本机协调 Codex 与 ZCode 对话的 Windows 用户。
- **运行要求 / Requirements:** Windows、Node.js 22+，以及已登录的 Codex Desktop 和 ZCode Desktop。
- **使用前注意 / Compatibility:** 依赖两个桌面应用的内部接口，应用升级可能需要调整；忙碌时使用 `startNow` 会中断 ZCode 会话当前轮次。

## 协作指南 / Collaboration Guide

团队分工、会话复用、并发档位、派单和验收模板见 [Codex 与 ZCode 协作指南 / Collaboration Guide](docs/collaboration.md)。

## 排障与恢复 / Troubleshooting

应用重启、升级或主控换对话后，先运行 `node src/preflight.js` 检查两段连接。要核对具体项目、worker 和回传目标，见 [排障与恢复手册 / Troubleshooting runbook](docs/troubleshooting.md)。预检通过后，再用一条带唯一测试码的原生对话往返确认。

After an app restart, upgrade, or router change, run `node src/preflight.js` and follow the runbook to verify the exact session and destination. Confirm a real two-way exchange in the desktop conversations before dispatching production work.

## 工作方式

```text
Codex 对话 → MCP/CLI → 127.0.0.1 CDP → ZCode renderer Host 服务 → 指定 ZCode 会话
ZCode 会话 → 本机回环 HTTP + 会话令牌 → Codex app tools pipe → 指定 Codex 对话
```

正向使用 ZCode 的 `sendConversationCommandV4`，不是启动一个独立的 `zcode -p` 进程。反向服务只绑定 `127.0.0.1`，根据本地配置把回报送到固定的主控或验收对话。`requestedDelivery=startNow` 可以在 ZCode 忙时立即另起一轮，**会中断该会话当前轮次**；`guide` 可能先排队，不能作为直达保证。

这里调用的是 ZCode Desktop 和 Codex Desktop 的内部接口。应用升级后可能需要调整桥接。复制仓库只复制程序；登录态、会话历史、项目文件、路由令牌和 Codex 对话 ID 都需要在新电脑本地重新建立。

## 新电脑安装（Windows）

1. 安装 Node.js 22 或更高版本、Codex Desktop 和 ZCode Desktop，并在两款桌面应用登录。克隆本仓库，运行 `node --test`。
2. 在 PowerShell 运行快捷方式安装脚本，把 `C:\path\to\ZCode.exe` 换成这台电脑的实际路径：

   ```powershell
   .\install_zcode_bridge_shortcut.ps1 -ZCodeExe 'C:\path\to\ZCode.exe'
   ```

   安装程序只创建桌面上的 `ZCode Bridge`，不会运行 ZCode，也不会覆盖参数不同的同名快捷方式。可加 `-ShortcutName 'ZCode 桥接启动'` 指定名称。先完全退出 ZCode（包括托盘），再用该快捷方式启动。若自定义 `-Port`，Codex 侧也设置相同的 `ZCODE_CDP_PORT`。端口仅绑定本机回环。

3. 在 Codex 中注册 MCP：`codex mcp add zcode-live -- node '<仓库绝对路径>\src\mcp.js'`。重开 Codex 对话后用 `zcode_status`、`zcode_sessions` 检查连接。正在运行的 Codex 对话也能直接运行 `node src/cli.js status`。
4. 在 ZCode 打开目标项目和 worker 对话。记下 ZCode 的 `sess_...` 会话 ID、主控 Codex 对话 ID、验收 Codex 对话 ID。首次配置：`node src/create_push_routes.js <主控UUID> <验收UUID> <一个或多个sess_UUID>`。它创建被 Git 忽略的 `push-routes.local.json`，不会覆盖已有文件。
5. 从**有 `CODEX_APP_TOOLS_PIPE_PATH` 的活跃 Codex 工具进程**运行 `start_push_daemon.ps1`。`http://127.0.0.1:9239/health` 应返回 `running:true`。普通独立终端没有 Codex app tools pipe，不能启动可用的反向通路。Codex Desktop 重启后需要重新启动该服务。
6. 对新建的 ZCode 会话运行 `node src/register_push_route.js <sess_UUID> --controller=<Codex目标UUID> --test=none --workspace='<项目绝对路径>'`，登记路由并把**不含令牌**的回报命令送到该会话。`--test=both` 会让 worker 分别向主控和验收发送测试标记，确认时才使用。

回报默认直投。接收器离线时，当前发起对话可用 `zcode_wait` 读回。只有明确选择异步回执时才使用 `codex queue`。详见[排障与恢复手册](docs/troubleshooting.md#其他路径与已验证范围)。

## 日常派工与回报

需要主控自动收到交付、异常或决策时，统一从 `dispatch.js` 派工：

```powershell
node src/dispatch.js --workspace '<项目绝对路径>' --session '<sess_UUID>' --controller '<Codex目标UUID>' --prompt-file '<UTF-8 派工文件>'
```

派工前会验证项目里的精确 worker，并要求接收器通过鉴权核对目标 Codex 对话。接收器离线、配置不匹配或接收器未更新到支持该检查的版本，都会在派工前停止。运行中只请求 `guide`，若 ZCode 实际入队，就报告 `queued` 并保留原 `commandId`，无需重发。`admitted` 表示 ZCode 接受任务，交付是否已达仍需从目标对话核验。

短任务可以明确选择 `--reply inline` 并省略 `--controller`，让发起派工的 Codex 对话在同一轮读回 ZCode 回复。它不需要回传接收器。普通进展可留在原生对话或按明确约定选择异步队列。

通过 MCP 派工时，在 `zcode_sessions`、`zcode_send`、`zcode_read` 和 `zcode_wait` 都传入同一个绝对 `workspacePath`，并使用列表返回的原生 `sessionId`。桌面切换到空白草稿或其他项目也能命中指定工作区。当前 Codex 会话若还没加载新 MCP 工具定义，可用下方带工作区路径的 CLI。

先用 `node src/cli.js sessions '<项目绝对路径>'` 找到准确会话 ID。对忙碌会话需要立即送达时：

```powershell
$message | node src/send_now.js '<sess_UUID>' '<项目绝对路径>'
```

确认回执 `delivery:"startNow"`，然后 `node src/cli.js read '<sess_UUID>' 40 '<项目绝对路径>'` 查看 ZCode 对话。MCP `zcode_send` 也可显式传 `requestedDelivery:"startNow"`；旧 Codex 对话的 MCP 工具列表若未刷新，使用 CLI。普通发送用 `node src/cli.js send`，其回执若是 `queue` 就没有直达。

worker 向 Codex 主控或验收回报：

```powershell
$report | node src/codex_push_route.js '<sess_UUID>'
$report | node src/codex_push_route.js '<sess_UUID>' --to=acceptance
```

`--check` 只检查路由，不发送。`codex_push_route.js` 从本地配置取令牌；不要让模型复制、展示或手抄令牌。回报正文被标记为 worker 输出，不代表用户新授权。主控和验收应各自检查实际证据。

## 边界

- `push-routes.local.json`、`push-runtime.local.json`、日志和 `.env` 均不进 Git。不要把真实会话记录、令牌或报告文件提交到仓库。
- 创建 ZCode 会话可使用 `src/create_session.js`，它要求明确工作区、provider、model、思考档位、模式、标题和 UTF-8 派工文件。先用 `node src/cli.js models '<项目绝对路径>'` 查可选项。`--mode yolo` 对应 ZCode 完全访问；脚本会读回原生权限验证。
- 本桥接只把指定消息送往指定会话；不会自动审批 ZCode 的权限请求。正向和反向都依赖应用当前的内部接口以及本机正在运行的桌面实例。

