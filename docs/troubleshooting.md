# 双向桌面桥排障与恢复

原生桌面派工有两段独立的连接。ZCode 侧需要能从当前 Desktop Host 找到项目和原生会话。Codex 侧需要一个可用的回传进程，以及指向当前主控或验收对话的会话路由。任何一段断开都应暂停自动派工，先找出故障在哪一段。

## 先做只读检查

在仓库根目录执行：

```powershell
node src/preflight.js
node src/preflight.js --workspace '<project path>' --session '<sess_UUID>' --controller '<Codex thread UUID>' --acceptance '<acceptance thread UUID>'
```

第一条只检查基础连接。第二条用实际目标核对 ZCode Desktop Host 的会话清单、路由配置及接收器。只向主控回传时可省略 `--acceptance`，验收目标只在需要时配置。若要检查另一份本地配置，传入 `--routes '<local JSON path>'`。预检不启动应用或服务，不发送消息。输出不包含令牌、对话 ID、正文或 pipe 路径。退出码 `0` 表示这组检查通过，`2` 表示当前连接或目标未就绪，`1` 表示参数或脚本错误。

重要派工通过 `src/dispatch.js`，它会额外调用鉴权后的接收器检查，确认实际接收器正在使用指定 worker 与目标对话的映射。旧版接收器不支持 `/route/check`，需要在有授权的情况下更新后再用。派给 worker 的回报命令会带 `--expect-thread=<UUID>`，回传时接收器再次核对，避免派工后修改路由导致发错人。`queued`、`admitted` 和目标实际收到是三种不同状态。

每份 `codex_push_route.js` 都读取它所在副本的路由配置。若 worker 路由登记在独立接收器，派工时传入 `--return-client '<该接收器目录>/src/codex_push_route.js'`。派工预检和 worker 收到的回报命令都会使用这一个路径，避免查到同机的旧配置。先检查是否通过本地路由校验，再检查接收器是否在线。

| 观察 | 先检查 | 如何恢复 |
| --- | --- | --- |
| `desktop.status=debug_endpoint_unreachable` | 正在运行的 ZCode 是否以预期的本机调试端口启动。普通快捷方式通常不带参数。ZCode 可能缩到托盘，启动第二个实例不能为已有实例补参数。 | 在有权限的情况下使用项目 README 的原生桥启动方式。先确认没有活跃工作，再执行需要重启的操作。 |
| `renderer_not_unique` 或 `host_unavailable` | 端口能打开，但找不到唯一可用的 Desktop renderer，或应用升级后 Host 服务接口变了。 | 核对实际窗口和版本，用只读 `node src/cli.js status` 检查 Host。协议兼容性在端口恢复后再判断。 |
| `target=missing` | 是否确实查的是目标项目和原生 `sess_` ID。独立 app-server 能读回的会话可能没有桌面任务索引。 | 从 Desktop 侧栏确认目标会话。若会话只有 CLI 历史，保留记录并使用获准的 Desktop 原生入口。 |
| `UNIQUE constraint failed: tasks.host_id, tasks.task_id` | Windows 上用不同分隔符或带尾部分隔符的路径打开同一工作区，旧桥接可能把路径别名作为不同的 Host 工作区键传入快照接口。 | 更新桥接后用 `cli.js read` 重读同一 ID。它会统一路径，若快照同步仍冲突，只读原生消息并返回 `readSource: "native_messages"`。该备用读回不提供可靠的轮次序号或待批准状态，无需清理任务索引、重启或重发。 |
| `receiver.status=unreachable` | 回传进程是否真的监听配置端口。现有进程退出和根本没启动需要分别确认。 | 检查启动输出和配置，通过获准方式从当前 Codex Desktop 工具进程启动接收器。 |
| `receiver.status=unhealthy` | HTTP `/health` 返回 `503`。当前实现会读取配置并向 Codex Host 请求 `tools/list`，所以监听仍在也可能是配置无效或应用重启后的旧 pipe。 | 检查本机接收器日志和路由配置，从当前 Codex 工具进程恢复。不要复制、打印或转交 pipe 和令牌。 |
| `routes.status=invalid`、`workerRegistered=false` 或 `controllerMatches=false` | 核对当前的目标 ID。旧主控或验收对话退役后，历史路由即使仍在文件里也可能不能使用。 | 只登记当前需要的会话与目标。用 `node src/codex_push_route.js <sess_UUID> --check` 检查 worker 命令，避免手抄令牌。 |

## 预检通过后，再验收一条真实往返

1. 用一个唯一测试码，从 Codex 的原生桥向空闲的 ZCode 测试会话发一条消息。到 ZCode Desktop 会话确认实际出现。如果特意在忙时测试 `startNow`，要确认允许中断当前轮，并检查返回的实际 `delivery`。
2. 由同一个 ZCode worker 回传同一码和自己的会话 ID。到目标 Codex 桌面对话确认收到该消息；验收对话若也是实际目标，应单独确认。
3. 记录两个桌面版本、目标和两边的可见证据。`readyForSmokeTest`、投递 ACK 和 `Queued message` 都是中间状态。仅当两个目标都实际收到才报告通过。投递状态不明时，先读原会话，避免重发。

## 为什么上次可用，这次却断了

一次实际故障中，过去的回传日志有成功记录；后来运行中的 ZCode 是普通启动，调试入口没有监听。与此同时，反向也没有接收器监听，旧配置有历史 worker 项，但没有当前主控路由，也缺少验收目标。Windows 当前记录的启动时间早于最后一次成功回传，旧接收器记录的 PID 已经退出。现有证据只确认了应用和接收器的状态变化，无法确认退出由什么引起，也不足以把问题归因到某次应用升级。

固定启动入口只解决 ZCode 漏带参数这一段。有权限配置原生桥的安装环境，可以保留普通启动入口，并单独使用清楚标记的桥接启动方式。切换前先确认任务已保存，再完全退出旧实例（包括托盘）。由启动后的实际端口和 Host 预检确认参数生效。不要修改全局调试设置或对外暴露端口。Codex 接收器与目标路由仍需独立检查，也不能依靠旧 pipe 在 Codex 重启后继续工作。

每次 ZCode 退出重开、Codex 退出重开、主控换会话或任一应用升级后，先跑目标预检，再做一条轻量往返测试；把预检的非零退出码接入派工脚本，让派工停止在报错处。避免自动切换到另一套运行时。

## 其他路径与已验证范围

直投是默认回报方式。接收器不可用时应报告失败。对于由当前 Codex 对话发起的短任务，可以在同一轮用 `zcode_wait` 等待原生 ZCode 回复，结果直接回到发起会话。此方式仅适用于有一个正在等待的 Codex 工具调用，不能把 worker 主动回报投递给其他 Codex 对话。以下队列方式均为明确选择的异步方案。

- **原生桌面派工 + Codex CLI 异步回执**：如果 ZCode Desktop Host 可用而专用反向接收器离线，可以明确选择 CLI 回传。在 ZCode 通过桥接启动入口启动后，已实测 Codex 直接送入原生 ZCode 会话，V4 回执为 `delivery:startNow`，派工和 worker 回复均出现在原生对话。worker 使用 `codex queue --thread <UUID> --message "<receipt>" --resume`，尽管 CLI 报告无法主动唤醒主控，目标 Codex 桌面对话仍实际收到。使用此组合时，核对同一个原生 worker 和目标对话；每次以目标实际收到为准。现有 `preflight.js` 检查的是专用接收器版本，接收器离线时报阻塞符合预期。
- **本机文件 + Codex CLI 回执**：已经在一个桌面原生会话实测。Codex 写一份含测试码的本地派工文件；启动后的原生 ZCode 会话读取文件，并在原生对话显示内容。worker 使用已安装的 `codex queue --thread <UUID> --message "<receipt>" --resume` 回传，随后在 Codex 目标对话确认收到。`queue` 可能入队成功但无法主动唤醒 Codex，必须读目标会话判断送达。这条路径仍需先触发原生 ZCode 会话，尚未验证从 Codex 自动唤醒它。
- **ZCode 官方入口**：已授权的 [Remote Control](https://zcode.z.ai/en/docs/remote-control) 或 [Bot Channel](https://zcode.z.ai/en/docs/bot-channel) 可操作桌面任务，可以作为正向替代的候选。部署前需要账号配对，并实测项目、模型和同一个桌面会话。如果用 [ZCode 会话绑定的计划任务](https://zcode.z.ai/en/docs/automations) 领取本机文件，这是异步候选方案，仍需验证是否在同一会话触发、等待时间和重复领取行为。
- **独立 ZCode app-server**：已实测可以保存和恢复会话，也能通过 Codex CLI 回传。在某些桌面版本和工作区中，独立 app-server 创建的会话没有进入桌面任务索引。仅在明确允许纯后台工作时选用。参见 [ZCode 同类问题](https://github.com/zai-org/feedback/issues/617)。
