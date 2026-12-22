# X-Computer 安全状态报告

**更新时间**：2026-12-18（Asia/Shanghai）  
**系统版本**：v0.1.0  
**安全等级**：加固中（本轮审计修复后；生产须按清单强制配置）

---

## 快速概览

| 维度 | 状态 | 说明 |
|------|------|------|
| 容器隔离 | 生产强制 | `NODE_ENV=production` 未启用 `container.enabled` 则拒绝启动；禁止 `networkMode=host` |
| 多租户 SSH | 已加固 | `servers.user_id` 隔离 + 凭证 AES-GCM；API 脱敏 |
| 命令/注入 | 已加固 | SkillHub 无 shell；导出/heredoc 临时文件；python.run 沙箱路径 + env 白名单 |
| SSRF | 已加固 | `security/ssrf.ts` 覆盖 http_request / hooks / skill URL；节点 http_fetch 轻量拦截 |
| 授权 | 已加固 | Feature flags / health / logs 需 admin；审计任务归属；封禁踢 session |
| 分享链接 | 已加固 | 强制 `SHARE_SECRET`；token 吊销；HTML 导出转义 |
| CORS / CSP | 已加固 | Origin 白名单，并放行与请求 Host 相同的 HTTPS Origin；主站 CSP meta；预览 postMessage 绑定 origin |
| 匿名沙箱 | 已加固 | 匿名独立 cookie 沙箱键，禁止回落共享全局根 |
| 敏感配置 | 已加固 | 消息渠道 token GET 脱敏；App 公开读 token 存 hash |

---

## 生产必配

1. `container.enabled=true`（否则无法启动）
2. 设置强随机 `SHARE_SECRET`、`SERVER_CREDENTIALS_KEY`（或可用会话密钥）
3. 配置 `FRONTEND_URL`（CORS 白名单）；多个前端域名可再设 `FRONTEND_URLS`
4. `auth.allowAnonymous=false`（默认）
5. HTTPS + Secure cookie
6. 管理员邮箱 `admin.emails`

---

## 已知残留 / 深度防御

- Host 开发模式仍依赖命令白/黑名单，**勿用于生产**
- node-agent `shell_run` 按设计接近远程 shell，依赖节点部署信任边界
- 验证码/登录锁定仍为进程内（多实例需 Redis 等共享层）
- Legacy `/apps/sandbox` 仍存在；CSP 已去掉 `unsafe-eval`，建议迁移到 preview token 路径

以代码与本表为准；旧「生产就绪」表述已作废。
