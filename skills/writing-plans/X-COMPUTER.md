# X-Computer 适配说明

在 X-Computer 中使用本技能时：

- 用 `skill.load("<name>")` 加载完整说明，不要假设 Claude Code / Codex 的 Skill 工具或 `$CODEX_HOME`。
- 读写文件走沙箱工具：`file.read`、`file.write`、`file.replace`、`file.list`。
- 需要跑命令时用 `shell.run`，工作目录限制在用户工作区。
- 不要把用户支到 Claude.ai、Codex App 或未安装的子代理技能。

## 本技能

Load with skill.load("writing-plans"). Save plans under docs/superpowers/plans/ or another path the user prefers. Execute the plan in this session; do not require Superpowers sub-skills.
