# AegisForge

**AI 团队协作中枢 · An AI team command center where a manager agent dispatches OpenCode-backed roles to actually get work done — building software, running content/media workflows, anything an agent can do.**

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![React 19](https://img.shields.io/badge/React-19-61dafb.svg)](https://react.dev)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178c6.svg)](https://www.typescriptlang.org)
[![Bun](https://img.shields.io/badge/Runtime-Bun-f9f1e1.svg)](https://bun.sh)
[![OpenCode](https://img.shields.io/badge/Workers-OpenCode-000000.svg)](https://opencode.ai)
[![Muse Space](https://img.shields.io/badge/Platform-Muse%20Space-6cb6e8.svg)](#快速开始)

[中文](#中文) · [English](#english) · [给 AI 协作者](#给-ai-协作者) · [安全说明](#安全说明)

---

## 中文

AegisForge 是一个运行在 [Muse](https://muse.ai) 里的 TypeScript Space（空间应用）：你在项目群聊里发布需求，**经理**（Muse 本人，后台 Agent）负责理解、拆任务、派活、评审和汇总；群里的**角色**（前端工程师、测试工程师、文案、剪辑……）各自绑定一台 [OpenCode](https://opencode.ai) 服务器和一个大模型，在服务器的真实工作目录里真正干活——写代码、做软件、跑自媒体流程，Agent 能做的事情都能派。所有人的状态实时呈现在一个 CPU 渲染的 2.5D 办公大厅里——谁在工位干活、谁在会议桌开会、谁空闲时在茶水角喝茶或在书架前看书，一眼看清。

它不是聊天机器人套壳：任务有完整状态机，派活有幂等与抢占防重复，经理唤醒有发件箱防卡死，OpenCode 的权限请求会变成群里的审批卡，开启「自动验收」的群甚至可以全自动运转——经理评审通过直接完成，权限也由经理按红线策略决策，你事后查记录即可。

### 功能清单

#### 🏢 2.5D 办公大厅

![2.5D 办公大厅：动物角色按状态分布在工位、会议桌与休息角](docs/screenshots/hall.png)
*办公大厅 / The 2.5D office hall — roles move between desks, the meeting table and the tea corner according to their live status.*

- 纯 CPU Canvas 等距渲染，**不依赖 WebGL**，低端手机也能流畅打开；拖动平移、滚轮/双指缩放、全景与巡查视角。
- 四种动物形象（小牛、青蛙、袋鼠、小河马）Canvas 手绘，创建角色时洗牌随机分配并持久化，也可在角色管理里改选。
- **状态驱动走位**：解析中去资料区、干活回工位、评审进行中去评审区讲解、评审决定做完经理自动回经理办公室（不留在评审区/休息角）；空闲角色随机选活动走过去执行几分钟再换——工位刷手机、茶水角端杯喝茶、资料书架前捧书看书（带翻页）、休息角沙发放松，权重选择、不连续重复、各区槽位有限且错峰出发，经理以经理办公室为主、偶尔外出；经理思考/开会分派时，该群待命成员全员去会议区围桌开会（正在执行的成员留在工位，人数多时外圈加座），会议结束各回原位；走路有步态与朝向、坐下有落座过渡、刷手机/干活/开会/看书有不同姿势，呼吸眨眼等微动作齐全。
- **零穿模**：每人一个独立座位槽、行走互相避让、名牌避开别人的头、区域标签不被遮挡；溢出时排队等待而不是叠在一起。
- 切页/刷新恢复位置、姿势、视角与选中状态，不重演走路动画；只有状态真的变了才走。

#### 💬 项目群聊

![项目群聊：需求、附件特征卡、任务卡与权限审批卡都在群里流转](docs/screenshots/group-chat.png)
*项目群聊 / Project group chat — requirements, attachment feature cards, task cards and permission cards all flow through the group.*

- 每个项目一个群：成员（经理默认在群）、OpenCode 工作目录、自动验收开关按群独立配置。
- 群列表**拖拽排序 + 置顶**（桌面拖拽、手机长按拖拽、菜单上移/下移兜底），顺序存服务端，刷新换设备不丢，新消息不冲乱顺序。
- 发布需求可带图片/视频/音频附件：附件先被解析成结构化**特征卡**（同指纹只解析一次），你确认或纠正后经理再分派，不确定项不会被当事实。
- 输入 `@` 提及群员；任务卡、权限审批卡、经理汇总都在群里，手机端消息区独立滚动、输入框停在底部导航上方。
- 显眼的「停止工作」按钮：一键停止全群进行中任务并中断对应 OpenCode 会话。
- **新建群可克隆 Git 仓库**：填仓库地址（https 或 `git@` SSH）与可选分支，默认克隆到 OpenCode 服务器进程用户家目录下的 `~/workspace/<仓库名>`（家目录不存在的 `workspace` 自动创建，查不到家目录明确报错不猜 `/root`）；目标目录已存在且非空时报错中止、不覆盖。私有仓库需服务器已配 SSH 密钥，或在地址中自带访问令牌（令牌不保存、不进日志）。编辑已有群不提供重新克隆。
- **删群可选删项目目录**：删除确认里可勾选「同时删除服务器上的项目工作目录」（默认不勾），显示完整路径与所在服务器；勾选后先经 OpenCode shell 接口 `rm -rf` 删除并复查，全部成功才删群，任一台失败中止删群可取消勾选重试。过浅/系统/共用/服务器默认目录与有进行中任务的群会被拦截并说明原因。
- **全空间顶部吐司**：保存、删除、排序、复制、连接测试、任务操作等所有操作反馈统一为顶部居中吐司（成功/错误/信息三色带图标、滑入动画、自动消失、可手动关闭、多条堆叠），不再在页面里嵌提示行，不引起布局抖动。

#### 📋 任务看板

![任务看板：表格分页、按群与状态筛选、任务详情弹窗](docs/screenshots/task-board.png)
*任务看板 / Task board — paginated table with group/status filters and a detail dialog.*

- 表格分页列出全部任务，按群聊、状态分组、标题关键词筛选，附各群任务数与状态计数。
- 任务详情弹窗看完整说明、交付内容、OpenCode 会话与文件变更（diff）摘要。
- 用户操作：批准验收、停止（中断会话）、重试（原会话继续）、删除。

#### 👥 角色管理

![角色管理：角色绑定 OpenCode 服务器与模型，动物形象可改选](docs/screenshots/roles.png)
*角色管理 / Role management — bind each role to an OpenCode server and model; pick its animal avatar.*

- 角色 = 名字 + 职位 + 擅长 + 系统提示词 + 绑定的 OpenCode 服务器与模型（推理档位可选）；派活固定使用 OpenCode 默认 `build` agent，无需再选 Agent。
- 经理角色固定在岗、不可删除；其余角色未绑定时明确显示「待绑定」，派活会报错回群里而不是假装完成。
- 角色在场状态（空闲/解析/思考/干活/开会/评审/等待审批/出错/完成）与当前任务实时同步到大厅与群聊。

#### 🖥️ OpenCode 服务器配置

![OpenCode 服务器配置：密码掩码显示、测试连接同步模型](docs/screenshots/opencode-server.png)
*OpenCode 服务器 / OpenCode server settings — masked passwords, one-click connection test and model sync.*

- 添加服务器地址与密码（Basic Auth，用户名固定 `opencode`），点「测试连接」同步版本与可用模型列表。
- 密码**服务端存储、界面只回掩码**；复制按钮仅所有者可用、取原文直写剪贴板不展开显示，每次复制写审计日志。
- 默认工作目录与群工作目录保存时到服务器上检查、不存在自动 `mkdir -p` 创建；群工作目录可写 `~/workspace/...`，按绑定服务器进程用户的家目录展开后保存绝对路径；系统目录会被拒绝，`http://` 非本地地址会给出安全提示。
- 并发数与超时可配；删除服务器后绑定它的角色自动变为待绑定。

#### ⚙️ 自动化与可靠性

- **自动验收（全自动群）**：按群开启、默认关。开启后经理评审通过直接完成（返工最多两轮，耗尽停在待评审并 @你）；OpenCode 权限请求也由经理决策——明确安全的常规操作服务端策略自动批准一次，破坏性命令/密钥读取/提权/目录外删除/数据外传等红线**自动拒绝**（经理拟批准也会被改判），拿不准的唤醒经理判断，决策与理由全部留痕。关闭的群保持人工验收与人工审批。
- **防重复派活**：任务幂等键 + 派活抢占标记，同一任务同一轮只有一个派活调用能建会话/发 prompt，并发重复调用直接复用已有会话；返工在原会话继续，不重复开工。
- **防卡死自愈**：经理唤醒先落发件箱再执行（去重、可重试、进程中断不丢）；交付/验收/依赖就绪自动推进排队任务；轮询自检发现长时间无进展会补唤醒并在群里提示，不会静默卡一夜。
- **运行日志**：OpenCode 执行、任务步骤、经理调度、密码复制审计全记录（不含密码与密钥），含 token 用量统计。
- **系统设置**：附件解析后「自动分派 / 确认后分派」两种模式；「站点外观」可改网站名称与 LOGO（png/jpg/webp/svg，≤2MB），侧边栏、顶部状态栏、浏览器标签标题与图标、大厅海报同步更新，可恢复默认。站名与 LOGO 是用户数据，存空间数据库/blob，不进源码仓库。

### 架构

```mermaid
flowchart LR
    User["你（手机 / 桌面）"] --> UI["React 19 + TypeScript 前端<br/>大厅 / 群聊 / 看板 / 管理"]
    subgraph Space["Muse Space（本仓库）"]
        UI --> Actions["Bun 服务端 Actions<br/>server/src/actions.ts"]
        Actions --> DB[("SQLite + Drizzle<br/>群 / 角色 / 任务 / 消息 / 日志")]
        Actions --> Blobs[("附件 Blob 存储")]
    end
    Actions -- "唤醒经理 Agent<br/>ctx.agent.spawnTask" --> Manager["研发经理 Aegis<br/>Muse 本人（后台 Agent）"]
    Manager -- "agent* actions 回写<br/>拆任务 / 派活 / 评审 / 汇总" --> Actions
    Actions -- "OpenCode V2 API<br/>/api/session · /api/model · /api/shell<br/>Basic Auth" --> OC["OpenCode 服务器（你的）<br/>opencode serve"]
    OC --> LLM["大模型<br/>服务器上已配置的模型"]
    OC --> WS["真实工作目录<br/>改代码 · 跑命令 · 跑测试"]
```

一次需求的完整链路：

```mermaid
sequenceDiagram
    participant U as 你
    participant S as AegisForge Actions
    participant M as 研发经理（Muse）
    participant O as OpenCode 服务器
    U->>S: 群里发布需求（可带附件）
    S->>S: 附件解析为特征卡，你确认
    S->>M: 唤醒发件箱落库后 spawnTask 唤醒
    M->>S: agentGetContext 读群上下文
    M->>S: agentCreateTasks 拆子任务（幂等键防重）
    M->>S: agentDispatchRole 派活（抢占防重复建会话）
    S->>O: 建会话、设模型、发 prompt
    O-->>S: 执行中同步进度；权限请求变审批卡
    O-->>S: 交付（结果 + diff 摘要）
    S->>M: 唤醒经理评审
    alt 评审通过
        M->>S: agentUpdateTask acceptance
        S-->>U: 人工验收，或全自动群直接 done
    else 不合格（最多返工两轮）
        M->>S: agentUpdateTask rework 后原会话继续
    end
    M->>S: agentFinish 发布交付汇总
```

任务状态机：

```mermaid
stateDiagram-v2
    [*] --> queued: 经理拆任务 / 手动新建
    queued --> running: 派活到 OpenCode 会话
    running --> review: 角色交付
    running --> failed: 执行失败 / 会话丢失
    review --> acceptance: 经理评审通过
    review --> rework: 评审不合格
    rework --> running: 原会话返工（最多两轮）
    acceptance --> done: 你批准验收 / 全自动群自动完成
    queued --> stopped: 你停止
    running --> stopped: 你停止（中断会话）
    failed --> queued: 你重试
    done --> [*]
```

### 技术栈

| 层 | 技术 |
|---|---|
| 前端 | React 19、TypeScript、Tailwind CSS v4、TanStack Query、Lucide 图标；大厅为手写 Canvas 2.5D 渲染（无 WebGL、无三维库） |
| 服务端 | Bun + `@hatch/space-sdk` typed actions、Zod 请求/响应校验 |
| 数据 | SQLite + Drizzle ORM（`drizzle/` 迁移）、空间 Blob 存储（附件） |
| 外部服务 | OpenCode 服务器 V2 API（`/api/info`、`/api/model`、`/api/session/*`、`/api/shell/*`），Basic Auth |
| 经理 Agent | Muse 后台 Agent（`ctx.agent.spawnTask` 唤醒，经 `agent*` actions 回写） |

### 目录结构

```text
aegisforge/
├── client/
│   ├── index.html
│   ├── build.mjs              # 客户端打包（SDK 统一配置）
│   └── src/
│       ├── App.tsx            # 外壳：侧栏/底栏导航、顶部状态、大厅页
│       ├── hall.tsx           # 大厅入口
│       ├── hall2d.tsx         # 2.5D 大厅渲染与交互（走位/避让/零穿模）
│       ├── hall-layout.ts     # 大厅布局与座位槽
│       ├── hall-state.ts      # 大厅状态持久化（位置/姿势/视角/选中）
│       ├── character-draw.ts  # 四种动物形象 Canvas 绘制
│       ├── idle-activity.ts   # 空闲随机活动（刷手机/喝茶/看书/休息）
│       ├── chat.tsx           # 项目群聊（排序/置顶/附件/审批卡/克隆仓库/删群删目录）
│       ├── toast.tsx          # 全空间顶部吐司（操作反馈统一入口）
│       ├── admin.tsx          # 任务看板 / 角色 / 服务器 / 日志 / 设置
│       ├── ui.tsx             # 共享 UI（头像/徽章/状态文案）
│       ├── api.ts             # typed RPC 客户端
│       └── theme.css          # 主题令牌（深墨蓝）
├── server/src/
│   ├── actions.ts             # 全部服务端 actions 与调度逻辑（核心文件）
│   └── schema.ts              # Drizzle 数据模型
├── drizzle/                   # SQL 迁移（0001–0009）与 journal
├── space.json                 # Muse Space 元数据（名称/slug/入口）
├── package.json
└── AGENTS.md                  # 给 Muse / 其他编码 Agent 的仓库导览
```

### 核心 Actions

全部定义在 `server/src/actions.ts`，每个 action 带一句话 `description`，前端经 `client/src/api.ts` 类型安全调用，经理 Agent 经同一套接口回写。

| 分组 | Action | 用途 |
|---|---|---|
| 读取 | `getBootstrap` / `getHall` | 界面外壳概览 / 大厅角色状态与最近动态 |
| 服务器 | `listServers` / `saveServer` / `deleteServer` | 服务器增删改（密码只回掩码；工作目录自动 mkdir） |
| 服务器 | `testServer` | 测试连接并同步版本与模型列表 |
| 服务器 | `revealServerPassword` | 仅所有者取密码原文供复制（写审计日志） |
| 角色 | `listRoles` / `saveRole` / `deleteRole` | 角色管理与服务器+模型绑定（经理不可删） |
| 服务器 | `serverHomeDirectory` | 仅所有者查询服务器进程用户家目录（克隆/建目录路径预览） |
| 群聊 | `listGroups` / `saveGroup` / `deleteGroup` | 项目群增删改（含自动验收开关；新建可克隆 Git 仓库，删除可选同时删服务器项目目录） |
| 群聊 | `reorderGroups` | 置顶与拖拽排序落库 |
| 群聊 | `getGroup` / `postMessage` | 读群消息与任务 / 发布需求并唤醒经理 |
| 附件 | `uploadAttachment` / `analyzeAttachment` / `confirmFeature` | 上传、特征解析、用户确认特征卡 |
| 任务 | `listTasks` / `getTaskDetail` | 看板分页筛选 / 任务详情 |
| 任务 | `createTask` / `updateTask` / `stopGroupWork` | 手动建任务 / 验收·停止·重试·删除 / 全群停止 |
| 权限 | `replyPermission` | 仅所有者审批 OpenCode 权限请求 |
| 日志设置 | `listLogs` / `saveSettings` | 运行日志 / 自动分派模式 |
| 站点外观 | `getSiteLogo` / `saveSiteName` / `uploadSiteLogo` / `resetSiteLogo` | LOGO 按版本号单独取（不进 bootstrap 轮询）/ 改站名 / 传 LOGO / 恢复默认 LOGO |
| 经理专用 | `agentGetContext` / `agentPostMessage` | 读群上下文（不含密码）/ 以经理身份发言 |
| 经理专用 | `agentCreateTasks` / `agentDispatchRole` / `agentSyncTask` | 拆任务（幂等）/ 派活（抢占）/ 同步执行状态 |
| 经理专用 | `agentUpdateTask` / `agentReplyPermission` | 评审更新状态 / 全自动群权限决策（红线兜底） |
| 经理专用 | `agentSetPresence` / `agentSaveFeature` / `agentFinish` | 大厅状态 / 修正特征卡 / 交付汇总 |

### 数据模型

`server/src/schema.ts`，迁移在 `drizzle/`：

| 表 | 说明 |
|---|---|
| `settings` | 系统设置键值（自动分派模式、站名、LOGO blob key 与版本号） |
| `opencode_servers` | OpenCode 服务器：地址、密码（服务端存储）、默认目录、并发/超时、已同步模型列表 |
| `roles` | 角色：绑定服务器+模型、系统提示词、动物形象、在场状态、当前任务 |
| `groups` / `group_members` | 项目群：工作目录、自动验收开关、置顶与排序；群成员 |
| `messages` | 群消息：文本/特征卡/任务卡/权限审批卡/系统消息 |
| `attachments` | 附件元数据与特征解析结果（文件本体在 Blob 存储） |
| `tasks` | 任务：状态机、指派角色、OpenCode 会话、派活抢占标记、幂等键、diff 摘要 |
| `run_logs` | 运行日志与 token 用量（不含密钥） |
| `manager_wakes` | 经理唤醒发件箱：去重键、状态、重试次数（防卡死） |
| `providers` | 旧版模型直调接口归档表，保留数据不再用于派活 |

### 快速开始

#### 1. 把源码导入为 Muse Space

AegisForge 是 Muse 的 TypeScript Space，依赖 Muse 运行时提供的 `@hatch/space-sdk`、SQLite 与后台 Agent 能力，不能脱离 Muse 独立部署为普通网站。导入方式任选其一：

- **让 Muse 导入（推荐）**：克隆本仓库后，把仓库路径告诉你的 Muse，让它按 [AGENTS.md](AGENTS.md) 的导览把源码创建为一个新的 TypeScript Space（它会处理 `space.json`、迁移与构建）。若导入时改了 slug，记得同步改 `server/src/actions.ts` 里经理唤醒提示词中的两处 slug。
- **手动放置**：将仓库内容复制到 Muse 工作区的 `~/workspace/ts-spaces/aegisforge/`，再让 Muse 构建该空间。首次打开会自动建表、种子经理角色与示例群；`drizzle/0004` 会预置一台示例服务器（地址为占位符 `https://your-opencode-server.example.com`），请编辑成你自己的地址或删除后重新添加。

#### 2. 准备一台 OpenCode 服务器

在你的服务器上安装 [OpenCode](https://opencode.ai) 并配好至少一个大模型，然后以固定密码启动服务（用户名固定为 `opencode`）：

```bash
OPENCODE_SERVER_PASSWORD='换成你的强密码' opencode serve --port 4096 --hostname 0.0.0.0
```

要点：

- **务必设强密码**并固定下来；不设密码时重启后密码会变，空间里保存的密码就对不上了。
- 地址要能从云端连到：给它加 HTTPS 反向代理或隧道后，在空间里填 `https://` 地址；不要把 4096 端口裸奔公网，也不要填 `127.0.0.1`（那是空间后端自己）。
- 模型先在 OpenCode 服务器上配好，空间里只能选服务器上已有的模型。

#### 3. 在空间里完成配置

1. 「OpenCode 服务器」→ 添加服务器：填名称、地址、密码、默认工作目录，保存后点「测试连接」同步模型。
2. 「角色管理」→ 新建角色（如前端工程师），绑定服务器与模型，选动物形象。
3. 「项目群聊」→ 新建群：拉入角色、填服务器上的工作目录（不存在会自动创建），按需开启「自动验收」。
4. 在群里发布第一条需求（可带附件），经理会拆任务、派角色，进度在大厅、群聊与看板同步可见。

#### 本地开发命令

以 `package.json` 实际脚本为准（在 Muse 环境内、依赖已由运行时安装时）：

```bash
bun install        # 安装依赖（@hatch/space-sdk 由 Muse 运行时提供）
bun run typecheck  # 客户端 + 服务端 TypeScript 检查
bun run build      # 构建服务端 actions 与客户端 bundle
```

注意：`@hatch/space-sdk` 不是公开发布的 npm 包，脱离 Muse 环境 `bun install` / `build` 会因找不到 SDK 而失败；阅读与修改源码、跑纯逻辑检查不受影响。在 Muse 里改完代码后，让 Muse 重新构建空间即可生效，不要手改构建产物。

### 安全说明

- **密码只存服务端**：OpenCode 服务器密码存空间数据库，界面与接口只回掩码；`agentGetContext` 等经理接口不含密码与任何 API Key，运行日志也不记录密钥。
- **复制受限**：取密码原文的 `revealServerPassword` 与权限审批 `replyPermission` 均为仅所有者操作；每次复制写审计日志。
- **公网暴露面在你的服务器**：空间通过公网地址连你的 OpenCode 服务器，等于把「改代码、跑命令」的能力挂在公网上——务必给 OpenCode 设强密码、走 HTTPS、不要裸奔端口，不要把地址与密码发给别人。
- **自动验收是放权开关**：开启的群里，经理评审通过即完成、权限由经理决策。服务端红线策略兜底（破坏性命令、密钥读取、提权、目录外删除、数据外传一律拒绝，经理拟批准也会被改判），但策略是规则匹配不是万能的；只对你信任的项目与工作目录开启，并定期翻群里的决策记录与运行日志。
- **工作目录隔离**：给每个群填具体的项目目录；系统目录会被拒绝，角色的常规文件操作被限制在工作目录与任务明确授权的路径内（全自动群的权限策略据此判断）。
- **删目录与克隆的命令安全**：删群删目录与新建群克隆都经 OpenCode shell 接口直连执行单条命令，参数全部单引号转义、仓库地址与分支做格式校验防注入；`rm -rf` 只删群配置的工作目录本身，过浅/系统/共用/默认目录一律拒绝，删除后复查确认；克隆不覆盖已有非空目录，地址中的令牌在日志与报错中脱敏、不保存。

### 给 AI 协作者

如果你是 Muse 或其他编码 Agent，先读 [AGENTS.md](AGENTS.md)，再按需读代码：调度与派活逻辑全在 `server/src/actions.ts`（约 3500 行，含权限策略、唤醒发件箱、防卡死自检），数据模型在 `server/src/schema.ts`，大厅渲染在 `client/src/hall2d.tsx` + `character-draw.ts`，群聊在 `client/src/chat.tsx`，管理页在 `client/src/admin.tsx`。

不可破坏的规则（改任何一处都要保住）：

1. **零穿模**：大厅每人一个独立座位槽、行走避让、名牌与区域标签不互相遮挡；改布局/走位后要在多角色同场场景下验证不叠人。
2. **增量轮询不整页刷新**：前端轮询用 `keepPreviousData` 静默更新，后台请求失败保留旧数据继续渲染当前页，绝不因一次轮询失败卸载页面（会丢草稿、重置大厅相机）。
3. **派活幂等**：`agentCreateTasks` 的幂等键与派活抢占标记（`oc_dispatch_claim_*`）保证同一任务不重复建会话、不重复开工；返工必须在原会话继续。
4. **唤醒防卡死**：经理唤醒先落 `manager_wakes` 发件箱（去重、可重试），交付/验收/依赖就绪必须推进排队任务，自检补唤醒不能删。
5. **密码不进日志与前端**：密码只在服务端存储与使用，接口只回掩码，日志、群消息、经理上下文一律不带密码与密钥。
6. **权限红线**：全自动群的 `permissionPolicy` 拒绝规则只能加严不能放宽；未开启自动验收的群，经理无权代批权限。
7. **迁移只向前**：已应用的 `drizzle/*.sql` 不回改，结构变更一律新增迁移文件并同步 `schema.ts` 与 journal。

### 致谢与许可

- 灵感来源：muse-space-kk-park 一类「多智能体空间」概念（仅概念借鉴，本仓库代码为原创实现）。
- 动物形象为 Canvas 手绘的原创造型。
- 许可：[MIT](LICENSE) © 2026 pys0126。

---

## English

AegisForge is a TypeScript Space for [Muse](https://muse.ai): you post a requirement in a project group chat, the **manager** (Muse itself, running as a background agent) breaks it down, dispatches work, reviews deliveries and reports back, while **roles** (frontend engineer, QA engineer, copywriter, editor, …) — each bound to an [OpenCode](https://opencode.ai) server and an LLM — actually get work done in a real working directory on your server: building software, running content/media workflows, anything an agent can do. Everyone's live status is rendered in a CPU-drawn 2.5D hall (no WebGL): who is at their desk, who is in a meeting, who is having tea.

It is not a chatbot wrapper. Tasks run on a full state machine; dispatch is idempotent with claim-based de-duplication so the same task never starts twice; manager wake-ups go through a durable outbox with self-healing so nothing silently stalls overnight; OpenCode permission requests become approval cards in the group chat; and a group with **auto-accept** enabled runs fully autonomously — the manager reviews and completes work and decides permission requests under a server-side red-line policy (destructive commands, secret access, privilege escalation, out-of-directory deletion and data exfiltration are always denied), with every decision logged for later audit.

### Features

- **2.5D R&D hall** — pure Canvas isometric rendering, four hand-drawn animal avatars (calf, frog, kangaroo, hippo), status-driven movement between desks / meeting table / review area / tea corner (when the manager is thinking or dispatching, all idle members of that group gather around the meeting table — busy members stay at their desks, extra chairs appear for large groups), walk cycles, sitting transitions, zero overlap (one seat slot per role, path avoidance, nameplate de-confliction), and state restore across page switches and refreshes.
- **Project group chat** — per-group members, OpenCode working directory and auto-accept switch; drag-to-reorder + pinning persisted server-side; image/video/audio attachments parsed into structured feature cards you confirm before dispatch; @mentions; task and permission cards in-chat; one-click stop for the whole group. Creating a group can clone a Git repo (https or `git@` SSH, optional branch) into `~/workspace/<repo>` under the OpenCode server user's home directory (auto-created; a non-empty target aborts instead of overwriting; tokens in the URL are never stored or logged). Deleting a group optionally deletes its project directory on the server via `rm -rf` (unchecked by default, path + server shown, shallow/system/shared/default directories refused, failure aborts the group deletion). All operation feedback across the Space is a top-center toast (success/error/info, auto-dismiss, stacking) instead of inline notice rows.
- **Task board** — paginated table with group/status/keyword filters, task detail dialog (description, delivery, OpenCode session, diff summary), approve / stop / retry / delete.
- **Role management** — bind each role to an OpenCode server + model (dispatch always uses OpenCode's default `build` agent), custom system prompt, skills, animal avatar; unbound roles fail loudly instead of pretending to work.
- **OpenCode servers** — add address + password (Basic Auth, user `opencode`), test connection and sync models; passwords stored server-side and only ever returned masked, owner-only copy with audit logging; working directories auto-created via `mkdir -p` on save.
- **Reliability** — idempotent task creation, dispatch claims, wake-up outbox with de-duplication and retries, dependency-ready promotion, stuck-task self-healing, full run logs with token usage (never containing secrets).

### Architecture

See the Mermaid diagrams in the [Chinese section](#架构): React 19 + TypeScript frontend → Bun typed actions (`server/src/actions.ts`) → SQLite/Drizzle + blob storage; the manager agent is woken via `ctx.agent.spawnTask` and writes back through `agent*` actions; roles execute through the OpenCode V2 API (`/api/session`, `/api/model`, `/api/shell`, Basic Auth) against your own server and models.

### Quick start

AegisForge depends on the Muse runtime (`@hatch/space-sdk`, SQLite, background agents) and is not a standalone website.

1. **Import into Muse** — clone this repo and ask your Muse to create it as a TypeScript Space following [AGENTS.md](AGENTS.md) (recommended), or copy it into `~/workspace/ts-spaces/aegisforge/` and have Muse build it. First open seeds the manager role and an example group; migration `drizzle/0004` pre-seeds a placeholder server (`https://your-opencode-server.example.com`) — edit it to your address or delete it. If you rename the slug on import, update the two slug mentions in the manager wake-up prompt in `server/src/actions.ts`.
2. **Run an OpenCode server** with at least one model configured and a fixed strong password (user name is always `opencode`):

   ```bash
   OPENCODE_SERVER_PASSWORD='your-strong-password' opencode serve --port 4096 --hostname 0.0.0.0
   ```

   Put it behind HTTPS (reverse proxy or tunnel); never expose port 4096 bare to the internet, and never enter `127.0.0.1` in the Space (that is the Space backend itself).
3. **Configure in the Space** — add the server and test the connection to sync models → create roles bound to server + model → create a project group with members and a working directory → post your first requirement.

Local commands (per `package.json`, inside a Muse environment where the SDK is provided):

```bash
bun install        # @hatch/space-sdk is provided by the Muse runtime, not npm
bun run typecheck  # client + server TypeScript check
bun run build      # build server actions and the client bundle
```

### Security

- Server passwords live only in the Space database; APIs return masks, manager context and logs never contain passwords or API keys.
- Directory deletion and Git cloning run as single shell commands with every argument single-quote-escaped and repo URL/branch format-validated; `rm -rf` only ever targets the group's configured working directory, is verified afterwards, and clone tokens are redacted from logs and errors.
- Revealing a password and approving permissions are owner-only; every password copy is audit-logged.
- Your OpenCode server is the exposed surface: strong password, HTTPS, no bare ports, never share the address + password.
- Auto-accept is a delegation switch: the red-line policy always denies destructive/secret/escalation/exfiltration requests (even if the manager would approve), but it is rule-based — enable it only for projects and directories you trust, and review the decision log.

### For AI collaborators

Read [AGENTS.md](AGENTS.md) first. Core logic lives in `server/src/actions.ts`; schema in `server/src/schema.ts`; hall rendering in `client/src/hall2d.tsx` + `character-draw.ts`; chat in `client/src/chat.tsx`; admin pages in `client/src/admin.tsx`. Non-negotiable invariants: zero character overlap in the hall; silent incremental polling that never unmounts the page on a failed refetch; idempotent dispatch with claim markers and rework in the original session; wake-up outbox + self-healing; passwords never in logs/frontend/manager context; permission red lines may only get stricter; migrations are forward-only.

### Acknowledgements & license

Conceptually inspired by multi-agent "space" projects such as muse-space-kk-park; all code in this repository is an original implementation, and the animal avatars are original Canvas drawings. [MIT](LICENSE) © 2026 pys0126.
