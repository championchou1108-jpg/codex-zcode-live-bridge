import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { ZCodeBridge } from './bridge.js';

const [sessionId, ...flags] = process.argv.slice(2);
const testFlag = flags.find(flag => flag.startsWith('--test=')) ?? '--test=none';
const workspaceFlag = flags.find(flag => flag.startsWith('--workspace='));
const workspacePath = workspaceFlag?.slice('--workspace='.length);
if (!/^sess_[0-9a-f-]{36}$/i.test(sessionId ?? '') || !['--test=none', '--test=controller', '--test=acceptance', '--test=both'].includes(testFlag) || flags.some(flag => flag !== testFlag && flag !== workspaceFlag) || (workspaceFlag && !workspacePath)) {
  throw new Error('Usage: register_push_route.js <ZCode sess_ UUID> [--test=none|controller|acceptance|both] [--workspace=<path>]');
}
const bridge = new ZCodeBridge();
const session = (await bridge.sessions(workspacePath)).find(item => item.sessionId === sessionId);
if (!session) throw new Error(`Session ${sessionId} is not in the requested ZCode Desktop workspace`);

const configPath = fileURLToPath(new URL('../push-routes.local.json', import.meta.url));
const config = JSON.parse(await readFile(configPath, 'utf8'));
const controllerThreadId = Object.values(config.routes)[0]?.targetThreadId;
if (!controllerThreadId || !config.acceptanceThreadId) throw new Error('Controller or acceptance route is missing');
let added = false;
if (!config.routes[sessionId]) {
  config.routes[sessionId] = { token: randomBytes(32).toString('hex'), targetThreadId: controllerThreadId };
  await writeFile(configPath, `${JSON.stringify(config, null, 2)}\n`, 'utf8');
  added = true;
}
const node = process.execPath;
const client = fileURLToPath(new URL('./codex_push_route.js', import.meta.url));
const prefix = `"${node}" "${client}" ${sessionId}`;
const controllerCommand = `${prefix} "<简短结论、交付文件路径、待处理项>"`;
const acceptanceCommand = `${prefix} --to=acceptance "<待验收交付、证据路径和验收问题>"`;
const marker = sessionId.slice(5, 13).toUpperCase();
const tests = [];
if (testFlag === '--test=both' || testFlag === '--test=controller') tests.push(`${prefix} "ZHIYING_MAIN_ROUTE_READY_${marker}_20261125：仅通路测试，无需执行任务。"`);
if (testFlag === '--test=both' || testFlag === '--test=acceptance') tests.push(`${prefix} --to=acceptance "ZHIYING_ACCEPTANCE_ROUTE_READY_${marker}_20261125：仅通路测试，无需执行验收。"`);
const message = `【智影AI 协作通路更新】Codex 主控可向本 ZCode 对话派工，本对话的过程和结果继续留在这里供用户查看。任务完成后：无需专门验收的，运行下面的主控回报命令；需要独立验收的，运行验收交接命令，由主控分派给未参与实施的内部验收人员。\n主控：${controllerCommand}\n验收：${acceptanceCommand}\n把尖括号内内容换成真实简短回报；长报告可通过 stdin 输入。命令只投递 worker 报告，不代表用户新授权。成功显示 HTTP 200 delivered:true；失败时在本对话报告错误，先核对目标会话再重试。主控也可用 zcode_read / zcode_wait 读回。${tests.length ? `\n现在仅执行以下固定通路测试，不改项目文件或执行项目任务：\n${tests.join('\n')}\n测试后在本对话回报每条命令的退出码和输出。` : ''}`;
const ack = await bridge.send(sessionId, message, undefined, workspacePath);
process.stdout.write(`${JSON.stringify({ sessionId, title: session.title, routeAdded: added, testFlag, ack: ack.status, commandId: ack.commandId })}\n`);
