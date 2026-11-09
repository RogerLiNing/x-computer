# 节点子智能体 x-node（第一、二期）

更新：2026-11-09。让每台服务器上跑一个常驻的 X 子智能体：X 主脑派目标，节点自己想、自己做、实时汇报，模型推理由 X 代为调用。

## 组成

| 部分 | 位置 | 职责 |
|---|---|---|
| 协议 | `shared/src/nodeProtocol.ts` | 一条 WebSocket 上的多路消息：hello / heartbeat / model 借脑 / task 派发与汇报 / exec / fs |
| 注册表 | `server/src/nodes/NodeRegistry.ts` | 表 `x_nodes`、`x_node_enroll_tokens`；一次性注册令牌换长期节点密钥，只存哈希 |
| 网关 | `server/src/nodes/NodeGateway.ts` | 接受节点连接（`/api/nodes/ws`），鉴权，心跳与陈旧清理，模型代理，exec/fs 请求响应 |
| 任务 | `server/src/nodes/NodeTaskService.ts` | 表 `x_node_tasks`；派发、排队（节点离线时）、进度、提问、结果、通知 |
| 工具 | `server/src/orchestrator/tools/nodeTools.ts` | `node.list / node.run / node.task_status / node.task_answer / node.task_cancel / node.exec` |
| 接口 | `server/src/routes/nodes.ts` | `POST /api/nodes/enroll`（公开，令牌换密钥）；`/api/nodes/*`（本人：令牌、列表、任务、exec） |
| 节点程序 | `node-agent/` | 单文件二进制 `x-node`：连接、心跳、本地工具、智能体循环、exec/fs 旁路 |

X 的 WebSocket 升级由 `server/src/nodes/upgradeRouter.ts` 统一分发：`/ws` 给桌面客户端，`/api/nodes/ws` 给节点。

## 节点侧

- 工具：`shell_run`、`file_read`、`file_write`、`file_list`、`python_run`、`http_fetch`、`ask_user`、`finish`。所有路径限定在节点工作区（默认 `~/.x-node/workspace`，每个任务一个子目录）。
- 循环：系统提示带节点名与标签 → 模型请求经 X 代理（流式回传）→ 执行工具 → 进度上报 → `finish` 结束。无工具调用的纯文字回复视为结论；超过 `maxSteps`（默认 40）或被取消则失败。
- 借脑：节点不保存任何模型密钥。X 按节点所属用户解析凭证，支持 `auto` 自动路由，调用计入该用户的预算与用量。
- 断线：指数退避重连（1 秒到 60 秒）；X 返回 1008（身份无效）时停止重连并提示重新注册。

## 部署一台节点

1. 在 X 里（登录后）生成令牌：`POST /api/nodes/enroll-tokens {"name":"香港02","labels":["overseas"]}`，令牌 24 小时有效、只能用一次。
2. 把二进制拷到服务器：`scripts/build-node-agent.sh` 产出 `node-agent/dist/x-node-linux-x64`（以及 arm64）。生产站点已镜像一份：`curl -fsSL -o x-node https://x.itoolcloud.cn/downloads/x-node-linux-x64`（放在 1Panel 站点目录 `downloads/` 下，部署脚本不会动它；更新二进制时记得同步替换）。国内机器从美国机房拉取很慢，可先下到一台国内节点再内网分发。
3. 在服务器上：

```bash
./x-node enroll https://x.itoolcloud.cn xn_xxx --labels overseas,browser
./x-node run
```

4. 常驻（systemd）：

```ini
[Unit]
Description=x-node
After=network-online.target
[Service]
ExecStart=/opt/x-node/x-node run
Restart=always
RestartSec=3
User=root
[Install]
WantedBy=multi-user.target
```

配置文件在 `~/.x-node/config.json`（可用 `X_NODE_HOME` 改目录）。

反向代理必须放行 `/api/nodes/ws` 的 WebSocket 升级（`proxy_http_version 1.1`、`Upgrade`/`Connection "upgrade"` 头、长 `proxy_read_timeout`），否则节点日志会反复出现「Expected 101 status code」。参考 `docs/openresty-x-computer.conf` 中的 `location = /api/nodes/ws`。

2026-11-09 已接入：`box-16c32g`（16核32G，标签 x86,compute）、`zhenjiang-r3`（镇江挂机宝，标签 cn-mainland,vps）。只接个人机器，公司设备不作节点。

## 在 X 里使用

- 「看看我有哪些节点」→ `node.list`。
- 「让香港那台把这 50 个网页抓下来整理成表」→ `node.run(node:"overseas", goal:…)`，完成后通知到网页与渠道。
- 节点提问时任务进入 `waiting_user`，用 `node.task_answer` 或 `POST /api/nodes/tasks/:id/answer` 回答。
- `node.exec` 直接跑一条命令并回传输出，适合短小明确的操作。

## 第二期（2026-11-09）

| 能力 | 做法 |
|---|---|
| 成果回传 | 任务完成后 X 通过 `fs/read` 把节点产出的文件拉回用户沙箱 `节点成果/<节点名>/<任务id>/…`（`server/src/nodes/resultSync.ts`）。文本走 utf8，二进制走 base64（节点侧 `transfer.ts`）。单文件 2MB、单任务 20 个以内；超出的留在节点上并在结果的 `syncFailed` 里说明。通知正文带上存放路径。 |
| 按标签调度 | `node.run(node:"cn-mainland")` 给标签时，在带该标签的在线节点中选运行任务最少、每核负载最低的一台（`schedule.ts#pickNode`）；id 和名称仍然精确匹配。 |
| 并行 | `node.run_many(node, goals[])` 把多个独立目标按负载轮转分摊到同标签的在线节点，最多 32 个；没有在线节点时全部排队到第一台。 |
| 节点智能体 | `x.create_agent` / `x.update_agent` 新增 `node` 字段。设置后 `x.run_agent`、团队、群组里的这个智能体不在 X 进程内跑，而是作为节点任务由该节点的子智能体执行（`agentProvider.ts`），智能体的系统提示词作为任务背景传过去；X 轮询等待结果，节点提问或失败都会以错误返回给调用方。 |
| 一键接入 | `scripts/x-node-install.sh` 发布在 `https://x.itoolcloud.cn/downloads/x-node-install.sh`。在节点面板点「接入服务器」生成令牌，复制形如 `curl -fsSL …/x-node-install.sh | bash -s -- xn_… --name hk-02 --labels overseas` 的命令到服务器执行即可：下载、校验、注册、systemd 常驻一步完成。不带令牌重跑只更新二进制并重启。`scripts/publish-node-agent.sh` 负责编译并把二进制、sha256、安装脚本推到站点。 |
| 节点面板 | 桌面新增「节点」应用（`frontend/src/components/apps/NodesApp.tsx`）：节点卡片（在线、标签、负载、内存、运行中任务）、接入面板、派任务表单（可选节点或标签）、任务列表（状态、进度、结果、回传文件、回答提问、取消）。WebSocket 的 `node_online/offline`、`node_task_progress/updated` 触发刷新；通知链接 `app:node-task:<id>` 打开面板并定位任务。 |
| QQ 渠道 | 私聊可用 `node.list/run/run_many/task_status/task_answer/task_cancel`；`node.exec` 与 `shell.run` 一样不在 QQ 开放。 |

## 仍未做

- 节点上传的成果超过 2MB 时的分块传输；节点间文件传递。
- 节点任务排队：同一节点收到多个 `task/assign` 会并发运行，上限由机器决定。
- 节点侧二进制自动升级（目前靠 `x-node-install.sh` 重跑）。
