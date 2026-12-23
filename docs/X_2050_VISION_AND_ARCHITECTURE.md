# X-2050：面向 2050 年的个人 AI 操作系统架构与功能拆分

> **编写日期**：2026-12-23
> **定位**：基于 2025–2026 前沿 AI 范式演进趋势（Self-Evolving Agents、World Models & Selective Foresight、Causal Memory Graphs、Verifiable Autonomy、Personal AI OS & Generative UI），将 X-Computer 的主脑 **X** 从「对话 + 工具调用型助手」升级为「具备世界模型、因果记忆、受控自我演化与可验证意图契约的 2050 认知操作中枢」。

---

## 一、深度趋势研究：从 2026 Agent 到 2050 AI 的五大代际跃迁

| 维度 | 2024–2026 传统 Agent | 2050 目标形态（X-2050） |
| :--- | :--- | :--- |
| **决策方式** | 收到提示词 → 盲目 ReAct 调工具，边撞墙边试错 | **世界模型 + 反事实推演（World Model & Selective Foresight）**：先在内部状态空间模拟多条路径的后果、风险与可逆性，过滤低置信度幻觉后再行动 |
| **记忆结构** | 扁平 Markdown / 向量 RAG，只记得碎片事实 | **因果记忆图谱（Causal Memory Graph）**：记录「原因→决策→约束→结果→替代关系」，理解**为什么**，并能主动检测新行动与历史硬约束的冲突 |
| **进化机制** | 静态 Prompt 或无评审地追加文本，易漂移、无法回滚 | **受控自我演化回路（Governed Self-Evolution）**：运行时与演化环解耦，经「诊断 → 提案 → 多维离线评测 → 版本化晋升 → 一键时光机回滚」闭环持续变强 |
| **自主治理** | 粗粒度开/关“自主模式”，要么不敢放权要么怕失控 | **可验证意图契约（Verifiable Intent Contracts）**：分层自主权限（L1 仅建议 / L2 预演待批 / L3 限额内自主 / L4 全权代理），明确红线、预算与验收标准，确定性校验器硬拦截越界行为 |
| **交互界面** | 固定聊天框 + 侧边历史栏，用户看不见 AI 的内在认知 | **认知主控台 + 生成式交互卡片（Cognitive HUD & Generative UI）**：世界态势、未来预判、因果图谱、演化代际、意图契约同屏可见可干预，从「操作软件的人」变为「治理数字智能体社会的主人」 |

---

## 二、X-Computer 现有底座盘点与缺口

X-Computer 已具备扎实的底层资产（本次改造全部复用、零推倒重写）：
1. **持续运行内核**：`LivingAIKernel`（observe → reflect → act 自主循环、目标与经验记录）；
2. **主动触达引擎**：`PersonalAgentService` + `initiative.ts`（跟进催办、晨晚简报、机会置信度判断、QQ/邮件/桌面多渠触达）；
3. **多智能体社会**：`WorkGroupService` + `Chief.ts`（主管拉群分工、Bot 提问主管代答、独立验收员 Chief、遇决策暂停请示）；
4. **个人记忆与按需能力**：`MemoryService`、`TopicNotes`、`botMemory`、`ToolExecutor`（172 工具 + 按需加载 + 审计管道）与 `node-agent` 分布式节点。

**核心缺口**：
- 缺少**统一世界状态模型**与**行动前多路径推演沙盒**；
- 记忆仍是平铺文本，缺少**因果链溯源**与**约束冲突检测**；
- 自我进化缺少**评测门禁、版本代际管理与回滚**；
- 缺少用户可声明、系统可确定性校验的**意图契约（Intent Contracts）**；
- `XApp.tsx` 前端仍是传统聊天框，用户无法直观检视与操控 X 的高阶认知系统。

---

## 三、功能拆分与模块化实施蓝图

### 模块 1：世界模型与反事实推演引擎（`server/src/x-2050/worldModel.ts`）
- **实时世界状态聚合（Live World State）**：实时汇聚活跃跟进事项、进行中/待拍板项目群、今日日程、生效意图契约、核心因果约束与最近演化代际，生成结构化态势快照。
- **反事实多路径推演（Counterfactual Foresight）**：
  - 针对任意目标或决策，生成 3 条差异化轨迹（`conservative` 保守稳健、`balanced` 均衡推进、`bold` 激进突破）；
  - 预测每条路径的关键步骤、预期收益、潜在副作用、可逆性、资源成本与置信度；
  - **Selective Foresight 过滤**：自动标记低于置信度阈值（`< 0.55`）的不可靠推演，明确推荐最优可执行路径。
- **主动预判引擎（Anticipation Engine）**：基于当前世界态势自动生成未来 24–72 小时的高价值预判与先行草案，支持用户一键「采纳交办」或「忽略」。

### 模块 2：因果记忆图谱（`server/src/x-2050/causalGraph.ts`）
- **节点类型**：`goal`（目标）、`decision`（决策）、`constraint`（硬约束/红线）、`preference`（长期偏好）、`event`（关键事件）、`lesson`（经验教训）。
- **因果边类型**：`caused_by`、`leads_to`、`constrains`、`supports`、`supersedes`、`conflicts_with`。
- **核心算法**：
  - `traceCausalChain(nodeId)`：双向 BFS 追溯上游成因与下游影响；
  - `detectConflicts(candidateText)`：扫描当前锁定/高置信度 `constraint` 与 `preference`，提前拦截与历史原则冲突的新决策；
  - `formatCompactCausalContext()`：严格预算（≤ 300 字）提取锁定公理与关键约束注入主脑 Prompt。

### 模块 3：受控自我演化引擎（`server/src/x-2050/evolutionEngine.ts`）
- **演化提案类型**：`cognitive_rule`（认知准则）、`workflow_playbook`（协作剧本）、`foresight_heuristic`（推演启发式）、`guardrail`（安全护栏）。
- **离线评测门禁（Deterministic + Rubric Gate）**：
  - 自动从安全性（禁止绕过审批/泄密/静默越权）、具体性、一致性（不与已晋升规则重复或矛盾）、长度精简度四维评分；
  - 总分 ≥ 0.72 且安全分 = 1.0 方允许晋升；未通过自动标明拦截原因。
- **代际版本与时光机回滚**：每次晋升递增 `generation`（Gen 1, Gen 2...）并保存快照，支持一键回滚到任意历史代际。

### 模块 4：可验证意图契约与信任治理（`server/src/x-2050/intentContracts.ts`）
- **四级自主权（Autonomy Tiers）**：
  - `L1_ADVISORY`（仅建议）
  - `L2_SIMULATE_APPROVE`（先推演，用户审批后执行）
  - `L3_BOUNDED_AUTONOMY`（在明确红线与预算内自主执行，越界即停）
  - `L4_DELEGATED`（全权持续代理，按节奏汇总汇报）
- **确定性策略校验器**：`evaluateActionAgainstContracts(actionText, riskLevel, estimatedCost)` 返回 `allow | require_approval | deny` 与命中的具体契约和红线条款，并写入审计账本。

### 模块 5：X-2050 认知操作系统主控台（`frontend/src/components/apps/XApp/`）
将 **X 主脑** 升级为 5 视图融合的认知主控台（保留原有全部对话、通知、定时执行与 `LivingAIStatusPanel`）：
1. **意图中枢**：主脑对话 + 顶栏世界态势/进化代际/契约状态脉搏 + 一键「先推演」快捷入口；
2. **世界推演**：实时世界状态指标 + 未来预判行动卡片 + 交互式三路径反事实推演沙盒（结果可一键送回意图中枢执行）；
3. **因果图谱**：交互式 SVG 因果记忆图谱 + 约束冲突预警 + 因果链溯源 + 节点/公理管理；
4. **自我演化**：代际时间线 + 一键自我诊断 + 提案评测分数条 + 晋升 / 拒绝 / 时光机回滚；
5. **意图契约**：L1–L4 契约管理 + 红线规则配置 + 实时策略校验模拟器。

### 模块 6：运行时深度接线（`server/src/routes/x2050.ts` & `api.ts`）
- 挂载 `/api/x2050/*` 完整 REST 接口；
- 向 `AgentOrchestrator` 注册 5 个一等工具：`x2050.simulate_foresight`、`x2050.record_causal_memory`、`x2050.query_causal_graph`、`x2050.propose_evolution`、`x2050.manage_contract`；
- 将精简版 X-2050 认知摘要（生效契约 + 锁定因果公理 + 晋升演化准则，总计 ≤ 750 字）注入 X 主脑系统提示词，确保低 token 开销且真正指导决策。
