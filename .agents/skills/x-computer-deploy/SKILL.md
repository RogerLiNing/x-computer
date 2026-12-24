---
name: x-computer-deploy
description: 用于 x-computer 的 FRP 生产部署、GitHub Actions 重跑、checkout 超时排查、Green 64 SSH 代理配置及上线验收。
---

# x-computer 生产部署

先区分只读排查、修复代理和发布代码。只在用户要求发布时触发工作流。仓库公开，主机地址从受信任的运维清单读取，禁止提交密钥、令牌、代理凭据或生产配置。

## 发布前检查

1. 本地执行 `git fetch origin main` 和 `git rev-parse origin/main`，记录目标 SHA。查看 `git status -sb`，保留本地无关改动。核对生产热修复、配置及备份空间。
2. 在 FRP 以自托管 runner 的用户执行下列检查。正常时跳过重建步骤。

```bash
systemctl is-enabled frp-github
systemctl is-active frp-github
ss -Hntl 'sport = :17443'
cd /opt/actions-runner/_work/x-computer/x-computer || exit 1
git config --get-urlmatch http.proxy https://github.com/RogerLiNing/x-computer
GIT_TERMINAL_PROMPT=0 timeout 90 git ls-remote origin refs/heads/main
```

预期仅监听本机回环地址，代理为 `socks5h://127.0.0.1:17443`，远端 SHA 与本地目标一致。首次运行没有工作目录时，在临时目录使用完整仓库 HTTPS URL 替代 origin。遇到超时或 GnuTLS 错误，检查 `journalctl -u frp-github -n 30`、Green 出口和下文两端的域名规则。服务已启动时，SSH 可能仍在握手，等监听建立后再测。不要关闭 TLS 或主机密钥校验。

## 重建 FRP 到 Green 64 的通道

以下操作仅用于初装或修复。先核实 GreenCloud 64 的实际地址，避免选错同名服务器。分别备份现有 Git 配置、systemd 单元和授权文件，记录原有代理值。保留现有密钥和其他授权。

1. 在 FRP 以 root 创建通道专用密钥。私钥留在 FRP，仅将公钥交给 Green。

```bash
umask 077
install -d -m 700 /etc/frp-github
test -e /etc/frp-github/key || ssh-keygen -q -t ed25519 -N '' -f /etc/frp-github/key -C frp-github-only
cat /etc/frp-github/key.pub
```

2. 在 Green 通过可信管理连接读取 `/etc/ssh/ssh_host_ed25519_key.pub`。在 FRP 的 `/etc/frp-github/known_hosts` 写入一行 `<Green实际地址> ssh-ed25519 <已核实的主机公钥内容>`。地址应与 SSH 命令完全一致。
3. 在 Green 首次创建专用用户 `useradd -m -d /home/frpgit -s /sbin/nologin frpgit`。将下列模板替换后作为一整行追加到 `/home/frpgit/.ssh/authorized_keys`，避免重复。目录和文件归 frpgit 所有，权限分别为 700 和 600。来源使用 Green 实际看到的 FRP 出口 IP。确认 sshd 允许本地转发。

```text
from="<FRP出口IP>",restrict,port-forwarding,command="/bin/false",permitopen="github.com:443",permitopen="api.github.com:443",permitopen="codeload.github.com:443",permitopen="objects.githubusercontent.com:443",permitopen="raw.githubusercontent.com:443",permitopen="github-cloud.s3.amazonaws.com:443" <FRP完整公钥行>
```

4. 在 FRP 写入 `/etc/systemd/system/frp-github.service`。将 GREEN_HOST 替换为核实过的地址。

```ini
[Unit]
Description=GitHub HTTPS through Green 64
After=network-online.target
Wants=network-online.target
StartLimitIntervalSec=0

[Service]
ExecStart=/usr/bin/ssh -F /dev/null -NT -D 127.0.0.1:17443 -o BatchMode=yes -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes -o UserKnownHostsFile=/etc/frp-github/known_hosts -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 -o ConnectTimeout=12 -i /etc/frp-github/key frpgit@GREEN_HOST
Restart=always
RestartSec=5
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes

[Install]
WantedBy=multi-user.target
```

5. 执行 `systemctl daemon-reload` 和 `systemctl enable --now frp-github`。已运行的单元若有变更，避开拉取任务再重启。先验证通道，成功后才写入系统级 Git 配置。

```bash
set -e
proxy=socks5h://127.0.0.1:17443
GIT_TERMINAL_PROMPT=0 timeout 90 git -c "http.https://github.com/.proxy=$proxy" ls-remote https://github.com/RogerLiNing/x-computer.git refs/heads/main
for host in github.com api.github.com codeload.github.com raw.githubusercontent.com objects.githubusercontent.com; do
  git config --system "http.https://$host/.proxy" "$proxy"
done
```

使用 socks5h 让 Green 解析目标域名。系统级规则覆盖 runner 的临时 HOME，仅适用于匹配的 Git HTTPS 请求。Green 额外允许的 S3 地址没有单独的 Git 代理规则。不要设置全局 http.proxy。Git SSH、runner 下载 Action、npm 安装等故障需单独定位。重新执行发布前检查，并用 `git config --get-urlmatch http.proxy https://example.org` 确认无关域名没有命中本通道。

## 重跑和验收

- 查看 `gh run list --workflow deploy-production.yml --branch main --limit 5`。推送 main 通常自动部署，先检查在途任务。仅同步文档且无需发布时可在提交信息加 `[skip ci]`。
- 用 `gh run view RUN_ID --json headSha,status,conclusion,jobs` 核对版本。失败任务的 SHA 与目标一致时使用 `gh run rerun RUN_ID`。旧任务指向旧提交时，确认目标分支后使用 `gh workflow run deploy-production.yml --ref main`。不要同时触发两次。
- 用 `gh run watch RUN_ID --exit-status` 等待完成。确认 checkout、安装构建、打包重启均成功。比对 runner 的 `git rev-parse HEAD`、目标 SHA 和生产关键构建文件。部署脚本会备份原目录，使用 `cmp -s` 核对新旧生产配置，勿打印内容。
- 在 FRP 检查 `pm2 status` 中 x-computer 与 x-computer-workflow 均在线，确认 4101 监听，再检查 `curl -fsS http://127.0.0.1:4100/api/health` 与 `curl -fsS https://x-computer.itoolcloud.cn/api/health` 返回正常。汇报工作流链接、SHA 和实测结果。

[首次验证记录](https://github.com/RogerLiNing/x-computer/actions/runs/51323108720/attempts/2)中，同一提交 dd7e697 重跑后 checkout 用时 3 秒，完整部署成功。

## 代理回退

先确认直连或备用出口可用。对上述五个域名逐项核对当前值，只撤销本次新增的匹配项，原有值按备份恢复。例如 `git config --system --fixed-value --unset-all http.https://github.com/.proxy socks5h://127.0.0.1:17443`。重新验证拉取，确认没有依赖后执行 `systemctl disable --now frp-github`。永久停用时按公钥指纹撤销 Green 上对应授权，保留其他条目。代理回退不涉及应用数据或生产版本回滚。
