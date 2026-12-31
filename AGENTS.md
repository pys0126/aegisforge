# AGENTS.md — AegisForge 仓库导览（给 Muse / 其他编码 Agent）

AegisForge 是 Muse 的 TypeScript Space：研发经理（Muse 后台 Agent）调度绑定 OpenCode 服务器的角色，在真实工作目录里改代码、跑命令。产品说明、架构图与快速开始见 [README.md](README.md)；本文件只讲改代码时需要的地图与守则。

## 先读哪里

| 想改什么 | 读哪里 |
|---|---|
| 派活、评审、权限、唤醒、附件解析等全部服务端逻辑 | `server/src/actions.ts`（核心文件，约 3500 行；每个 action 有一句话 `description`） |
| 数据结构 | `server/src/schema.ts` + `drizzle/*.sql` 迁移 |
| 大厅渲染、走位、避让 | `client/src/hall2d.tsx`、`hall-layout.ts`、`hall-state.ts`、`idle-activity.ts` |
| 动物形象 | `client/src/character-draw.ts`（cow / frog / kangaroo / hippo，Canvas 手绘） |
| 群聊（排序/置顶/附件/审批卡/克隆仓库/删群删目录） | `client/src/chat.tsx` |
| 顶部吐司（全空间操作反馈） | `client/src/toast.tsx`（`toast.success/error/info`，App 根部挂载一次） |
| 看板 / 角色 / 服务器 / 日志 / 设置页 | `client/src/admin.tsx` |
| 外壳导航、大厅页、顶部状态 | `client/src/App.tsx` |
| 主题色 | `client/src/theme.css`（深墨蓝令牌，正文恒暗色） |

前端经 `client/src/api.ts` 类型安全调用 actions；类型直接来自 `server/src/actions.ts`，改 action 签名时前后端一起改。经理 Agent 经 `agent*` actions 回写（`agentGetContext` / `agentCreateTasks` / `agentDispatchRole` / `agentUpdateTask` / `agentReplyPermission` / `agentFinish` 等），唤醒提示词在 `actions.ts` 的 `wakeManager` 一带——若导入时改了空间 slug，同步改提示词里两处 slug。

## 不可破坏的规则

1. **零穿模**：大厅每人一个独立座位槽、行走互相避让、坐姿贴合座面、名牌避开别人的头、区域标签不被压。改布局/走位后，用多角色同场（休息角坐满、会议桌满员）场景验证不叠人、不穿家具。
2. **增量轮询不整页刷新**：轮询用 `keepPreviousData` 静默更新；后台请求失败时保留旧数据继续渲染当前页，绝不整页替换为错误/loading（会卸载大厅场景、丢群聊草稿与弹窗）。
3. **派活幂等**：`agentCreateTasks` 幂等键 + `tasks.oc_dispatch_claim_*` 抢占标记保证同一任务同一轮只建一个 OpenCode 会话；返工在原会话继续。不要绕过抢占直接建会话。
4. **唤醒防卡死**：经理唤醒先写 `manager_wakes` 发件箱（dedupe_key 去重、失败可重试）再 `spawnTask`；任务交付/验收/依赖就绪必须推进排队任务；轮询自检补唤醒不可删。新增触发点时走发件箱，不要直接 spawn。
5. **密码不外泄**：OpenCode 密码只存服务端、接口只回掩码；日志、群消息、`agentGetContext` 返回一律不带密码/API Key。取原文仅 `revealServerPassword`（仅所有者 + 审计日志）。
6. **权限红线只加严**：`permissionPolicy` 对破坏性命令、密钥读取、提权、目录外删除、数据外传一律拒绝，经理拟批准也改判；未开启自动验收的群经理无权代批（`agentReplyPermission` 服务端校验）。不要放宽拒绝规则。
7. **迁移只向前**：已应用的 `drizzle/*.sql` 不回改；结构变更新增迁移文件，同步 `schema.ts` 与 `drizzle/meta/_journal.json`。种子数据保持通用示例，不写入真实地址、真实人名或密钥。
8. **大厅状态可恢复**：切页/刷新恢复角色位置、姿势、视角与选中状态（`hall-state.ts`），不重演走路；状态真变了才走。

## 构建与验证

```bash
bun run typecheck   # 客户端 + 服务端 tsc（strict、noUncheckedIndexedAccess）
bun run build       # 服务端 actions + 客户端 bundle
```

`@hatch/space-sdk` 由 Muse 运行时提供（`package.json` 中为本地 file: 依赖），脱离 Muse 环境无法 `bun install`/`build`，属正常现象，不要把 SDK 换成 npm 上的同名包。在 Muse 里改完后由 Muse 重新构建空间；不要手改 `client/dist`、`server/dist` 等构建产物（已 gitignore）。

TypeScript 严格模式常见坑：索引访问得到 `T | undefined` 必须守卫；类型导入用 `import type`；`ctx.db` 是访问器，写 `ctx.db<typeof schema>()`；抽出的 handler 给 `ctx` 标 `Ctx` 类型；响应 schema 不要为过编译而放宽（如 `z.literal(true)`）。

## 数据与隐私

仓库只含源码：数据库（`app.db*`）、附件 Blob、`.env`、构建产物、审计产物一律不进仓库（见 `.gitignore`）。提交前自查：无真实服务器地址/子域名、无密码与 API Key、无真实群聊/任务内容、无个人姓名。示例服务器地址统一用 `https://your-opencode-server.example.com`。
