// 研发中心 actions: 经理 Agent 调度、OpenCode 服务器角色执行、多媒体特征解析、后台配置。
// 旧 OpenAI 直调已下线（接口方拦截普通程序直调）；providers 表只归档保留，不再派活。
import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, count, desc, eq, gte, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import * as schema from "./schema";

const dbOf = (ctx: Ctx) => ctx.db<typeof schema>();

// 多步写入走 batch 原子执行：中途中断不会留下「群名改了、成员丢了」的半成品。
async function runBatch(ctx: Ctx, statements: BatchItem<"sqlite">[]) {
  const [first, ...rest] = statements;
  if (first) await dbOf(ctx).batch([first, ...rest]);
}


// 定向失效：只让受影响的查询后台静默重取，不再全量 invalidate。
// 全量失效会让每个打开的页面把所有查询一起重刷，状态一变就像整页刷新。
const LIVE_QUERY_KEYS = [
  ["bootstrap"], ["hall"], ["tasks"], ["roles"], ["logs"], ["groups"], ["group"],
] as const;
const CONFIG_QUERY_KEYS = [
  ["servers"], ["roles"], ["bootstrap"], ["hall"], ["groups"], ["group"], ["logs"],
] as const;
function invalidateLive(ctx: Ctx) {
  ctx.invalidateQueries({ queryKeys: LIVE_QUERY_KEYS });
}
function invalidateConfig(ctx: Ctx) {
  ctx.invalidateQueries({ queryKeys: CONFIG_QUERY_KEYS });
}

// 群列表顺序：置顶在前，同区按用户拖拽的 sortOrder；新消息不重排。
const groupOrder = [desc(schema.groups.pinned), asc(schema.groups.sortOrder), asc(schema.groups.id)];

const PRESENCE = ["idle", "parsing", "thinking", "working", "meeting", "reviewing", "waiting_approval", "error", "done"] as const;
const TASK_STATUS = [
  "pending_analysis", "decomposed", "queued", "parsing", "running", "review",
  "rework", "acceptance", "done", "failed", "stopped",
] as const;

// OpenCode V2 已无可配置的 Agent 选项：派活统一固定默认 build，
// 不再让角色配置 Agent，历史 roles.agent_id 数据不依赖、不展示。
const OC_AGENT = "build";

const AVATAR_KINDS = ["cow", "frog", "kangaroo", "hippo"] as const;
type AvatarKind = (typeof AVATAR_KINDS)[number];
// 洗牌式随机分配：优先选当前用得最少的形象（先把四种用上再重复），
// 并列时随机；分配结果落库持久化，删角色不影响其他人的形象。
function pickAvatarKind(existing: string[], exclude?: string): AvatarKind {
  const counts = new Map<AvatarKind, number>(AVATAR_KINDS.map((k) => [k, 0]));
  for (const k of existing) {
    if (counts.has(k as AvatarKind)) counts.set(k as AvatarKind, counts.get(k as AvatarKind)! + 1);
  }
  let pool = [...AVATAR_KINDS];
  if (exclude && pool.length > 1) pool = pool.filter((k) => k !== exclude);
  const min = Math.min(...pool.map((k) => counts.get(k)!));
  const least = pool.filter((k) => counts.get(k) === min);
  return least[Math.floor(Math.random() * least.length)]!;
}
function avatarKindOf(r: { id: number; avatarKind: string }): AvatarKind {
  if ((AVATAR_KINDS as readonly string[]).includes(r.avatarKind)) return r.avatarKind as AvatarKind;
  // 兜底（旧数据未分配时）：以角色 ID 为种子的确定性分配，刷新不换脸
  return AVATAR_KINDS[Math.abs((r.id * 2654435761) >>> 0) % AVATAR_KINDS.length]!;
}

const roleOut = z.object({
  id: z.number(), name: z.string(), title: z.string(), color: z.string(),
  avatarKind: z.enum(AVATAR_KINDS),
  serverId: z.number().nullable(), serverName: z.string().nullable(),
  modelProviderId: z.string(), modelId: z.string(), modelVariant: z.string(),
  modelLabel: z.string(), bound: z.boolean(),
  systemPrompt: z.string(), skills: z.string(), enabled: z.boolean(), isManager: z.boolean(),
  presenceStatus: z.enum(PRESENCE), presenceNote: z.string(), currentTaskId: z.number().nullable(),
  currentTaskTitle: z.string().nullable(),
  // 开会参会标记（大厅表现层）：经理思考/开会分派时，该群待命成员
  // 全员去会议区围桌就座；正在执行/解析/评审/出错的成员不拉走。
  // meetingSeatIndex 是成员在群内的固定座位序（经理 0 号主位），
  // 有人离席干活其余人不换座；-1 表示不参会。
  inMeeting: z.boolean(), meetingGroupName: z.string().nullable(),
  meetingSeatIndex: z.number(),
  // 状态最后更新时间：大厅据此判断持续待命时长（久待命轮换喝茶），纯表现层用
  presenceUpdatedAt: z.string(),
});
const ocAgentOut = z.object({
  id: z.string(), name: z.string(), description: z.string(), mode: z.string(),
  hidden: z.boolean(), modelLabel: z.string(),
});
const ocModelOut = z.object({
  providerID: z.string(), modelID: z.string(), name: z.string(),
  variants: z.array(z.string()), enabled: z.boolean(),
});
const serverOut = z.object({
  id: z.number(), name: z.string(), baseUrl: z.string(),
  passwordMasked: z.string(), hasPassword: z.boolean(),
  defaultDirectory: z.string(), concurrency: z.number(), timeoutSecs: z.number(),
  enabled: z.boolean(), version: z.string(),
  agents: z.array(ocAgentOut), models: z.array(ocModelOut),
  lastSyncAt: z.string().nullable(), lastTestStatus: z.string().nullable(),
  lastTestMessage: z.string(),
});
const taskOut = z.object({
  id: z.number(), groupId: z.number(), groupName: z.string(), title: z.string(),
  description: z.string(), assigneeRoleId: z.number().nullable(), assigneeName: z.string().nullable(),
  status: z.enum(TASK_STATUS), priority: z.number(), result: z.string(),
  serverId: z.number().nullable(), sessionId: z.string(), diffSummary: z.string(),
  createdBy: z.string(), createdAt: z.string(), updatedAt: z.string(),
  staleMinutes: z.number(),
});
// 任务表格列表行：不带 description/result 等长内容（详情弹窗按需取），
// 分页只回当前页，任务再多也不会一次全量下发把页面拖卡。
const taskListOut = z.object({
  id: z.number(), groupId: z.number(), groupName: z.string(), title: z.string(),
  assigneeName: z.string().nullable(), status: z.enum(TASK_STATUS), priority: z.number(),
  hasResult: z.boolean(), createdAt: z.string(), updatedAt: z.string(),
  staleMinutes: z.number(),
});
const TASK_STATUS_GROUPS = {
  pending: ["pending_analysis", "decomposed", "queued", "parsing"],
  running: ["running", "rework"],
  review: ["review", "acceptance"],
  done: ["done"],
  abnormal: ["failed", "stopped"],
} as const;
const attachmentOut = z.object({
  id: z.number(), filename: z.string(), mime: z.string(), size: z.number(),
  kind: z.enum(["image", "video", "audio", "file"]), url: z.string(),
  width: z.number().nullable(), height: z.number().nullable(), durationSecs: z.number().nullable(),
  featureStatus: z.enum(["pending", "parsing", "done", "partial", "failed", "confirmed"]),
  featureSummary: z.string(), featureJson: z.string(),
});
const messageOut = z.object({
  id: z.number(), groupId: z.number(),
  senderType: z.enum(["user", "manager", "role", "system"]),
  roleId: z.number().nullable(), senderName: z.string(), senderColor: z.string(),
  kind: z.enum(["text", "feature_card", "task_card", "permission_card", "system"]),
  content: z.string(), taskId: z.number().nullable(),
  permission: z.object({
    requestId: z.string(), roleName: z.string(), action: z.string(),
    resources: z.array(z.string()), detail: z.string(),
    decision: z.string(), // "" 未决 / once / always / reject / stopped
    decidedBy: z.string(), decisionReason: z.string(),
  }).nullable(),
  attachment: attachmentOut.nullable(), createdAt: z.string(),
});
const logOut = z.object({
  id: z.number(), kind: z.string(), groupId: z.number().nullable(), taskId: z.number().nullable(),
  roleName: z.string().nullable(), serverName: z.string().nullable(), model: z.string(),
  status: z.string(), durationMs: z.number().nullable(), totalTokens: z.number().nullable(),
  promptTokens: z.number().nullable(), completionTokens: z.number().nullable(),
  message: z.string(), createdAt: z.string(),
});

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}
function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function maskKey(key: string): string {
  if (!key) return "未填写";
  if (key.length <= 8) return "••••••••";
  return `${key.slice(0, 3)}••••••••${key.slice(-4)}`;
}

function isOwner(ctx: Ctx): boolean {
  const v = ctx.viewer;
  if (!v) return false;
  if ("delegate" in v && v.delegate === "agent") return false;
  // 本机登录用户即空间所有者本人；分享副本（cloudflare）与协作者（peer）不可碰密钥与配置
  return v.isOwner || v.source === "local";
}
function requireOwner(ctx: Ctx) {
  if (!isOwner(ctx)) throw new Error("只有空间所有者可以做这件事。");
}

async function log(
  ctx: Ctx,
  row: Partial<typeof schema.runLogs.$inferInsert> & { kind: typeof schema.runLogs.$inferInsert["kind"] },
) {
  await dbOf(ctx).insert(schema.runLogs).values({ message: "", ...row });
}

async function ensureSeed(ctx: Ctx) {
  const db = dbOf(ctx);
  const existing = await db.select().from(schema.roles).limit(1);
  if (existing.length) return;
  const [manager] = await db
    .insert(schema.roles)
    .values({
      name: "Aegis", title: "研发经理", color: "#d9551e", isManager: true,
      skills: "需求分析、任务拆解、角色调度、评审验收、项目落地",
      systemPrompt: "你是研发中心唯一的研发经理，负责理解 用户 的需求、拆解任务、安排群内角色、评审结果并汇总交付。",
      presenceStatus: "idle", presenceNote: "在工位待命",
      avatarKind: pickAvatarKind([]),
    })
    .returning();
  const [group] = await db
    .insert(schema.groups)
    .values({
      name: "示例项目群", isExample: true,
      goal: "示例群：先在「OpenCode 服务器」添加服务器并测试同步，再到「角色管理」建角色绑定服务器与模型、拉进群，然后在这里发布需求。",
    })
    .returning();
  if (!manager || !group) return;
  await db.insert(schema.groupMembers).values({ groupId: group.id, roleId: manager.id });
  await db.insert(schema.messages).values({
    groupId: group.id, senderType: "manager", roleId: manager.id, senderName: "Aegis",
    kind: "text",
    content:
      "用户，我是研发经理 Aegis，这个群是示例群。\n\n下一步：①「OpenCode 服务器」里添加你的 OpenCode 服务器地址与密码，点测试连接同步模型；②「角色管理」里创建角色（比如前端工程师），绑定服务器和模型；③把角色拉进项目群，并给群设置服务器上的工作目录；④在这里发布需求，可带图片、视频、音频，我会先解析附件特征，再拆任务安排角色在 OpenCode 里真正改代码、跑命令。\n\n也可以先直接在这里发一条需求，我会先接住并给出拆解方案。",
  });
  await db.insert(schema.settings).values({ key: "auto_dispatch", value: "1" });
}

async function getSetting(ctx: Ctx, key: string, fallback: string): Promise<string> {
  const [row] = await dbOf(ctx).select().from(schema.settings).where(eq(schema.settings.key, key));
  return row?.value ?? fallback;
}

async function setSetting(ctx: Ctx, key: string, value: string) {
  const db = dbOf(ctx);
  const [old] = await db.select().from(schema.settings).where(eq(schema.settings.key, key));
  if (old) await db.update(schema.settings).set({ value }).where(eq(schema.settings.key, key));
  else await db.insert(schema.settings).values({ key, value });
}

// 站点外观（系统设置可改）：站名与 LOGO 都是用户数据，存 settings 表，
// LOGO 图片本体存 blob。bootstrap 轮询只带站名 + LOGO 版本号（小），
// 图片 URL 由 getSiteLogo 按版本单独取，客户端按版本缓存，不拖慢轮询。
const DEFAULT_SITE_NAME = "研发中心";
const SITE_LOGO_MAX_BYTES = 2 * 1024 * 1024;
const SITE_LOGO_MIME_EXT: Record<string, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/svg+xml": "svg",
};
async function siteBranding(ctx: Ctx) {
  const [name, logoKey, logoVersion] = await Promise.all([
    getSetting(ctx, "site_name", ""),
    getSetting(ctx, "site_logo_blob_key", ""),
    getSetting(ctx, "site_logo_version", "0"),
  ]);
  return {
    siteName: name.trim() || DEFAULT_SITE_NAME,
    logoBlobKey: logoKey,
    logoVersion: logoKey ? Number(logoVersion) || 1 : 0,
  };
}
function looksLikeLogo(mime: string, bytes: Uint8Array): boolean {
  if (mime === "image/png") return bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50;
  if (mime === "image/jpeg") return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8;
  if (mime === "image/webp") {
    return bytes.length > 12
      && String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF"
      && String.fromCharCode(...bytes.subarray(8, 12)) === "WEBP";
  }
  if (mime === "image/svg+xml") {
    const head = new TextDecoder().decode(bytes.subarray(0, 2048)).toLowerCase();
    return head.includes("<svg");
  }
  return false;
}

// 经理当前正在处理哪个群（大厅开会判定用）：唤醒经理、经理读群上下文/
// 发言/拆任务/派活/评审时写入，agentFinish 收尾时清除。经理思考/开会
// 分派状态下，该群成员全员去会议区；只有一个经理，多群同时有动静时
// 以这个当前群为准，不重复拉扯其他群成员。
const MANAGER_ACTIVE_GROUP_KEY = "manager_active_group_id";
async function setManagerActiveGroup(ctx: Ctx, groupId: number | null) {
  const db = dbOf(ctx);
  const value = groupId == null ? "" : String(groupId);
  const [old] = await db.select().from(schema.settings)
    .where(eq(schema.settings.key, MANAGER_ACTIVE_GROUP_KEY));
  if (old?.value === value) return;
  if (old) {
    await db.update(schema.settings).set({ value })
      .where(eq(schema.settings.key, MANAGER_ACTIVE_GROUP_KEY));
  } else {
    await db.insert(schema.settings).values({ key: MANAGER_ACTIVE_GROUP_KEY, value });
  }
}

async function setPresence(
  ctx: Ctx, roleId: number,
  status: (typeof PRESENCE)[number], note: string, taskId: number | null = null,
) {
  await dbOf(ctx)
    .update(schema.roles)
    .set({ presenceStatus: status, presenceNote: note, currentTaskId: taskId, updatedAt: new Date() })
    .where(eq(schema.roles.id, roleId));
}

async function managerRole(ctx: Ctx) {
  const [m] = await dbOf(ctx).select().from(schema.roles).where(eq(schema.roles.isManager, true));
  return m ?? null;
}

// 评审/决策收尾回经理办公室：经理做完评审决定（通过/返工/失败）、
// 权限决策或汇总后，状态自动从评审区切回经理办公室（working=在
// 办公室工位处理后续，agentFinish 再转 idle 刷手机待命），不停留
// 在评审区或休息角。只从 reviewing/waiting_approval/done 切，
// 思考/开会分派中不打断会议；还有其他待评审交付时调用方先判断。
async function managerBackToOffice(
  ctx: Ctx, note: string, taskId: number | null = null,
  status: "working" | "idle" = "working",
) {
  const manager = await managerRole(ctx);
  if (!manager) return;
  if (!["reviewing", "waiting_approval", "done"].includes(manager.presenceStatus)) return;
  await setPresence(ctx, manager.id, status, note, taskId);
}

function modelLabelOf(r: { modelProviderId: string; modelId: string; modelVariant: string }): string {
  if (!r.modelId) return "";
  const base = r.modelProviderId ? `${r.modelProviderId}/${r.modelId}` : r.modelId;
  return r.modelVariant ? `${base}（${r.modelVariant}）` : base;
}

async function roleRows(ctx: Ctx) {
  const db = dbOf(ctx);
  const roles = await db.select().from(schema.roles).orderBy(asc(schema.roles.id));
  const servers = await db.select().from(schema.opencodeServers);
  const tasks = await db.select().from(schema.tasks);
  const anyActive = tasks.some((t) =>
    ["running", "queued", "parsing", "pending_analysis", "rework"].includes(t.status));
  // 防假忙碌：状态超过 20 分钟没更新且没有在办任务，按空闲展示
  const effectiveStatus = (r: (typeof roles)[number]) =>
    r.presenceStatus !== "idle" && !anyActive &&
      Date.now() - r.updatedAt.getTime() > 20 * 60 * 1000
      ? ("idle" as const) : r.presenceStatus;

  // 开会判定：经理处于思考/开会分派（拆任务、调度）即视为正在开会，
  // 该群全部待命成员（含经理、刚完成在休息的）去会议区围桌就座；
  // 正在执行/解析/等评审/等审批/出错的成员不强行拉走，非该群成员
  // 留在原状态。会议群的确定顺序：经理当前任务所属群 → 经理当前
  // 处理群（唤醒/读上下文/拆任务时落库）→ 最近一次经理唤醒/日志
  // 的群 → 最近有在办任务的群（后三档兼容旧数据与状态直设）。
  const manager = roles.find((r) => r.isManager);
  const attendeeSeat = new Map<number, number>();
  let meetingGroupName: string | null = null;
  if (manager && ["thinking", "meeting"].includes(effectiveStatus(manager))) {
    const groups = await db.select().from(schema.groups);
    const groupExists = (gid: number | null | undefined) =>
      gid != null && groups.some((g) => g.id === gid) ? gid : null;
    let groupId = groupExists(tasks.find((t) => t.id === manager.currentTaskId)?.groupId);
    if (groupId == null) {
      const saved = Number(await getSetting(ctx, MANAGER_ACTIVE_GROUP_KEY, ""));
      groupId = groupExists(Number.isFinite(saved) && saved > 0 ? saved : null);
    }
    if (groupId == null) {
      const wakes = await db.select().from(schema.managerWakes)
        .orderBy(desc(schema.managerWakes.id)).limit(10);
      const wake = wakes.find((w) => w.status === "spawned") ?? wakes[0];
      groupId = groupExists(wake?.groupId);
    }
    if (groupId == null) {
      const logs = await db.select().from(schema.runLogs)
        .where(eq(schema.runLogs.kind, "manager"))
        .orderBy(desc(schema.runLogs.id)).limit(5);
      groupId = groupExists(logs.find((l) => l.groupId != null)?.groupId);
    }
    if (groupId == null) {
      const active = tasks
        .filter((t) => ["pending_analysis", "decomposed", "queued", "parsing",
          "running", "rework", "review"].includes(t.status))
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
      groupId = groupExists(active[0]?.groupId);
    }
    if (groupId != null) {
      meetingGroupName = groups.find((g) => g.id === groupId)?.name ?? null;
      const memberRows = await db.select().from(schema.groupMembers)
        .where(eq(schema.groupMembers.groupId, groupId));
      const memberIds = new Set(memberRows.map((m) => m.roleId));
      memberIds.add(manager.id);
      // 座位序按群内启用成员固定排（经理 0 号主位，其余按 id）：
      // 有人离席干活、有人中途加入，其余人的座位都不变。
      const seated = roles
        .filter((r) => r.enabled && memberIds.has(r.id))
        .sort((a, b) => Number(b.isManager) - Number(a.isManager) || a.id - b.id);
      seated.forEach((r, i) => {
        if (["idle", "done", "thinking", "meeting"].includes(effectiveStatus(r))) {
          attendeeSeat.set(r.id, i);
        }
      });
    }
    if (!attendeeSeat.has(manager.id)) attendeeSeat.set(manager.id, 0);
  } else {
    // 经理没开会时，个别角色自身处于思考/开会状态仍去会议区（旧行为）
    roles
      .filter((r) => r.enabled && ["thinking", "meeting"].includes(effectiveStatus(r)))
      .sort((a, b) => Number(b.isManager) - Number(a.isManager) || a.id - b.id)
      .forEach((r, i) => attendeeSeat.set(r.id, i));
  }

  return roles.map((r) => {
    const srv = servers.find((x) => x.id === r.serverId);
    const t = tasks.find((x) => x.id === r.currentTaskId);
    const stale = effectiveStatus(r) !== r.presenceStatus;
    const seat = attendeeSeat.get(r.id);
    return {
      id: r.id, name: r.name, title: r.title, color: r.color, avatarKind: avatarKindOf(r),
      serverId: r.serverId, serverName: srv?.name ?? null,
      modelProviderId: r.modelProviderId, modelId: r.modelId,
      modelVariant: r.modelVariant, modelLabel: modelLabelOf(r),
      bound: !r.isManager && r.serverId != null,
      systemPrompt: r.systemPrompt, skills: r.skills, enabled: r.enabled, isManager: r.isManager,
      presenceStatus: effectiveStatus(r),
      presenceNote: stale ? "在工位待命" : r.presenceNote,
      currentTaskId: r.currentTaskId, currentTaskTitle: t?.title ?? null,
      inMeeting: seat != null,
      meetingGroupName: seat != null ? meetingGroupName : null,
      meetingSeatIndex: seat ?? -1,
      presenceUpdatedAt: r.updatedAt.toISOString(),
    };
  });
}

async function taskRows(ctx: Ctx, rows: (typeof schema.tasks.$inferSelect)[]) {
  const db = dbOf(ctx);
  const roles = await db.select().from(schema.roles);
  const groups = await db.select().from(schema.groups);
  return rows.map((t) => ({
    id: t.id, groupId: t.groupId,
    groupName: groups.find((g) => g.id === t.groupId)?.name ?? "",
    title: t.title, description: t.description,
    assigneeRoleId: t.assigneeRoleId,
    assigneeName: roles.find((r) => r.id === t.assigneeRoleId)?.name ?? null,
    status: t.status, priority: t.priority, result: t.result,
    serverId: t.serverId, sessionId: t.sessionId, diffSummary: t.diffSummary,
    createdBy: t.createdBy,
    createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
    staleMinutes: staleMinutesOf(t),
  }));
}

async function attachmentView(ctx: Ctx, a: typeof schema.attachments.$inferSelect) {
  let url = "";
  try { url = await ctx.blobs.getUrl(a.blobKey); } catch { url = ""; }
  return {
    id: a.id, filename: a.filename, mime: a.mime, size: a.size, kind: a.kind, url,
    width: a.width, height: a.height, durationSecs: a.durationSecs,
    featureStatus: a.featureStatus, featureSummary: a.featureSummary, featureJson: a.featureJson,
  };
}

// ---------- 多媒体特征解析 ----------
const featureSchema = z.object({
  summary: z.string().describe("给人看的摘要，2-5 句，说清这份资料是什么、关键信息是什么"),
  content: z.string().describe("画面/场景内容详细描述"),
  ocrText: z.string().describe("图中或画面中出现的全部文字，没有则为空字符串"),
  elements: z.array(z.string()).describe("界面元素、物体、人物或关键对象清单"),
  layout: z.string().describe("布局结构与信息层级；视频则写场景分段与操作流程"),
  colors: z.array(z.string()).describe("主要颜色与视觉风格"),
  requirementPoints: z.array(z.string()).describe("可直接用于研发的需求要点"),
  uncertainties: z.array(z.string()).describe("看不清、不确定、需要用户确认的点；没有则为空数组"),
});

async function analyzeAttachmentCore(
  ctx: Ctx, attachmentId: number,
  images: { dataBase64: string; mimeType: string }[],
  audioMeta?: { peaks: number[]; note: string },
): Promise<{ status: string; summary: string }> {
  const db = dbOf(ctx);
  const [att] = await db.select().from(schema.attachments).where(eq(schema.attachments.id, attachmentId));
  if (!att) throw new Error("附件不存在。");
  const manager = await managerRole(ctx);
  await db.update(schema.attachments).set({ featureStatus: "parsing" }).where(eq(schema.attachments.id, att.id));
  await setManagerActiveGroup(ctx, att.groupId);
  if (manager) await setPresence(ctx, manager.id, "parsing", `解析资料：${att.filename}`);

  const finish = async (status: "done" | "partial" | "failed", summary: string, json: unknown) => {
    await db.update(schema.attachments)
      .set({ featureStatus: status, featureSummary: summary, featureJson: JSON.stringify(json, null, 2) })
      .where(eq(schema.attachments.id, att.id));
    // 特征卡进群（同一附件只发一张，重复解析只更新）
    const existing = await db.select().from(schema.messages)
      .where(and(eq(schema.messages.attachmentId, att.id), eq(schema.messages.kind, "feature_card")));
    if (!existing.length && manager) {
      await db.insert(schema.messages).values({
        groupId: att.groupId, senderType: "manager", roleId: manager.id, senderName: manager.name,
        kind: "feature_card", attachmentId: att.id,
        content: summary,
      });
    } else if (existing[0]) {
      await db.update(schema.messages).set({ content: summary }).where(eq(schema.messages.id, existing[0].id));
    }
    if (manager) await setPresence(ctx, manager.id, "idle", "资料已解析，在工位待命");
    invalidateLive(ctx);
    return { status, summary };
  };

  try {
    if (att.kind === "audio") {
      const summary = `音频《${att.filename}》时长约 ${att.durationSecs ? Math.round(att.durationSecs) : "?"} 秒。已记录时长与波形特征；逐字转写需要经理补充或在群里说明要点，特征卡可编辑纠正。`;
      return finish("partial", summary, {
        type: "audio", filename: att.filename, durationSecs: att.durationSecs,
        waveformPeaks: audioMeta?.peaks ?? [], transcript: null,
        uncertainties: ["尚未逐字转写；如需精确内容，请经理补充或用户说明要点"],
      });
    }
    const usable = images.filter((i) => i.mimeType === "image/jpeg" || i.mimeType === "image/png").slice(0, 6);
    if (!usable.length) {
      const summary = `《${att.filename}》已保存，但没有可解析的画面帧。原文件保留在群里，经理会结合你的文字需求处理。`;
      return finish("partial", summary, { type: att.kind, filename: att.filename, uncertainties: ["无可用画面帧"] });
    }
    const prompt =
      att.kind === "video"
        ? `这是用户上传视频《${att.filename}》按时间抽取的关键帧（共 ${usable.length} 帧，时长约 ${att.durationSecs ? Math.round(att.durationSecs) : "?"} 秒）。请解析视频特征：场景分段、人物动作、界面操作流程、字幕与画面文字，并提炼研发需求要点。不确定的地方明确标注，不要猜。`
        : `这是用户上传的图片《${att.filename}》${att.width ? `（${att.width}×${att.height}）` : ""}。请解析图片特征：画面内容、文字 OCR、界面元素、布局结构、颜色风格、标注或报错信息，并提炼研发需求要点。不确定的地方明确标注，不要猜。`;
    const feature = await ctx.inference.complete(prompt, {
      schema: featureSchema,
      system: "你是研发经理的多媒体解析助手，输出结构化特征包，供群内其他角色使用。只写看得见的事实。",
      images: usable.map((i) => ({
        dataBase64: i.dataBase64,
        mimeType: i.mimeType as "image/jpeg" | "image/png",
        filename: att.filename,
      })),
      timeout_secs: 120,
    });
    return finish("done", feature.summary, { type: att.kind, filename: att.filename, ...feature });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return finish("failed", `《${att.filename}》解析失败：${msg.slice(0, 200)}。原文件已保留，可点「重新解析」。`, {
      type: att.kind, filename: att.filename, error: msg.slice(0, 500),
    });
  }
}

// ---------- OpenCode 服务器客户端（V2 API，官方文档 opencode.ai/docs/build/api） ----------
// 对接字段以官方 OpenAPI schema 为准：
// - GET /api/info → ServerInfo {version,...}
// - GET /api/agent?location[directory]= → {location, data: Agent.Info[]}
// - GET /api/model?location[directory]= → {location, data: Model.Info[]}
// - POST /api/session {title, agent, model:{providerID,id,variant?}, location:{directory}} → {data: Session.Info}
// - POST /api/session/{id}/agent {agent} / POST /api/session/{id}/model {model}（返工切换用）
// - POST /api/session/{id}/prompt {text}（入队即返回，执行异步进行）
// - GET /api/session/active → {data: {ses_xxx: {type:"running"}}}
// - GET /api/session/{id}/message?limit&order=desc → {data: Session.Message.Info[]}
// - GET /api/session/{id}/permission → {data: Permission.Request[]}
// - POST /api/session/{id}/permission/{requestID}/reply {decision: "once"|"always"|"reject"}
// - POST /api/session/{id}/interrupt → {interrupted}
// - GET /api/session/{id}/diff → {data: FileDiff.Info[]}
// 解析一律容错不同包裹形状（data/items/裸数组），服务器小版本差异不至于全挂。
type ServerRow = typeof schema.opencodeServers.$inferSelect;
type TaskRow = typeof schema.tasks.$inferSelect;

class OcError extends Error {
  kind: "auth" | "not_found" | "timeout" | "unreachable" | "http";
  constructor(kind: OcError["kind"], message: string) {
    super(message);
    this.kind = kind;
  }
}

function ocAuthHeader(server: ServerRow): Record<string, string> {
  if (!server.password) return {};
  const raw = new TextEncoder().encode(`opencode:${server.password}`);
  return { Authorization: `Basic ${bytesToBase64(raw)}` };
}

function ocErrorDetail(data: unknown): string {
  if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    for (const k of ["message", "error", "_tag", "name"]) {
      if (typeof o[k] === "string" && o[k]) return String(o[k]).slice(0, 200);
    }
  }
  if (typeof data === "string") return data.slice(0, 200);
  return "";
}

async function ocFetch(
  server: ServerRow, path: string,
  opts: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<unknown> {
  const base = server.baseUrl.replace(/\/+$/, "");
  const timeoutMs = opts.timeoutMs ?? Math.min(Math.max(server.timeoutSecs, 10), 60) * 1000;
  let res: Response;
  try {
    res = await fetch(`${base}${path}`, {
      method: opts.method ?? "GET",
      headers: {
        ...ocAuthHeader(server),
        ...(opts.body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/timeout|abort/i.test(msg)) {
      throw new OcError("timeout", `连接 OpenCode 服务器「${server.name}」超时（${Math.round(timeoutMs / 1000)} 秒）。检查服务器是否在运行、地址端口是否正确、反代/隧道是否通畅。`);
    }
    throw new OcError("unreachable", `连不上 OpenCode 服务器「${server.name}」（${base}）：${msg.slice(0, 160)}。检查地址、端口、防火墙与 HTTPS 反代/隧道；空间后端在云端，填 127.0.0.1 是连不到你服务器的。`);
  }
  const text = await res.text().catch(() => "");
  let data: unknown = null;
  if (text) {
    try { data = JSON.parse(text); } catch { data = text; }
  }
  if (!res.ok) {
    const detail = ocErrorDetail(data);
    if (res.status === 401 || res.status === 403) {
      throw new OcError("auth", `OpenCode 服务器「${server.name}」拒绝认证（${res.status}）：密码不对，或服务器启动时没设固定密码（OPENCODE_SERVER_PASSWORD）。在「OpenCode 服务器」里核对密码。`);
    }
    if (res.status === 404) {
      throw new OcError("not_found", `OpenCode 服务器「${server.name}」返回 404${detail ? `：${detail}` : ""}。常见原因：工作目录在服务器上不存在，或地址路径不对（地址只填到域名/端口，不要带 /api）。`);
    }
    throw new OcError("http", `OpenCode 服务器「${server.name}」返回 ${res.status}${detail ? `：${detail}` : ""}。`);
  }
  return data;
}

function unwrapList(data: unknown, keys: string[]): Record<string, unknown>[] {
  let arr: unknown = null;
  if (Array.isArray(data)) arr = data;
  else if (data && typeof data === "object") {
    const o = data as Record<string, unknown>;
    for (const k of keys) {
      if (Array.isArray(o[k])) { arr = o[k]; break; }
    }
    if (!arr && o.data && typeof o.data === "object" && !Array.isArray(o.data)) {
      const inner = o.data as Record<string, unknown>;
      for (const k of keys) if (Array.isArray(inner[k])) { arr = inner[k]; break; }
    }
  }
  if (!Array.isArray(arr)) return [];
  return arr.filter((x): x is Record<string, unknown> => !!x && typeof x === "object");
}

function unwrapObject(data: unknown): Record<string, unknown> {
  if (data && typeof data === "object" && !Array.isArray(data)) {
    const o = data as Record<string, unknown>;
    if (o.data && typeof o.data === "object" && !Array.isArray(o.data)) {
      return o.data as Record<string, unknown>;
    }
    return o;
  }
  return {};
}

interface OcAgent { id: string; name: string; description: string; mode: string; hidden: boolean; modelLabel: string; }
interface OcModel { providerID: string; modelID: string; name: string; variants: string[]; enabled: boolean; }

function parseAgents(data: unknown): OcAgent[] {
  return unwrapList(data, ["data", "agents", "items"]).map((a) => {
    const model = (a.model && typeof a.model === "object" ? a.model : {}) as Record<string, unknown>;
    const providerID = typeof model.providerID === "string" ? model.providerID : "";
    const modelID = typeof model.id === "string" ? model.id : "";
    return {
      id: String(a.id ?? a.name ?? ""),
      name: String(a.name ?? a.id ?? ""),
      description: typeof a.description === "string" ? a.description : "",
      mode: typeof a.mode === "string" ? a.mode : "",
      hidden: a.hidden === true,
      modelLabel: modelID ? (providerID ? `${providerID}/${modelID}` : modelID) : "",
    };
  }).filter((a) => a.id);
}

function parseModels(data: unknown): OcModel[] {
  return unwrapList(data, ["data", "models", "items"]).map((m) => ({
    providerID: String(m.providerID ?? m.providerId ?? ""),
    modelID: String(m.modelID ?? m.modelId ?? m.id ?? ""),
    name: String(m.name ?? m.modelID ?? m.id ?? ""),
    variants: Array.isArray(m.variants)
      ? m.variants.map((v) =>
          typeof v === "string" ? v
          : v && typeof v === "object" && typeof (v as Record<string, unknown>).id === "string"
            ? String((v as Record<string, unknown>).id) : "")
          .filter(Boolean)
      : [],
    enabled: m.enabled !== false,
  })).filter((m) => m.modelID);
}

function cachedAgents(server: ServerRow): OcAgent[] {
  try { return JSON.parse(server.agentsJson) as OcAgent[]; } catch { return []; }
}
function cachedModels(server: ServerRow): OcModel[] {
  try { return JSON.parse(server.modelsJson) as OcModel[]; } catch { return []; }
}

function locationQuery(directory: string): string {
  return directory ? `?location[directory]=${encodeURIComponent(directory)}` : "";
}

// ---------- 工作目录检查与自动创建 ----------
// 机制（按官方 V2 OpenAPI 核对）：没有直接建目录的接口；
// 1) 目录是否存在用 POST /api/shell 执行 test 并回显标记确认（直连 API，
//    不经 Agent，不走权限审批卡）。不能用 GET /api/location 复查：它只是
//    「解析位置」，目录删掉后已解析过的位置仍可能返回 200（2026-12-31
//    真机删测试群：rm 退出码 0、目录已删，location 复查却报仍存在，
//    导致删群被中止）；shell 接口 404（旧版本）时才退回 location 判断；
// 2) 不存在则 POST /api/shell 执行 mkdir -p，轮询 Shell.Info 到终态
//    （exited/timeout/killed）并看退出码，失败带 stderr 摘要；
// 3) 再用 shell test 查一次确认存在才算成功。路径先规范化校验，
//    拼进 shell 前单引号转义。
function normalizeWorkDirectory(raw: string): string {
  const dir = raw.trim();
  if (!dir) throw new Error("工作目录为空。");
  if (!dir.startsWith("/")) {
    throw new Error(`工作目录要填服务器上的绝对路径（以 / 开头），比如 /srv/projects/my-app；「${dir}」不是绝对路径。`);
  }
  if (/[\u0000-\u001f\u007f]/.test(dir)) {
    throw new Error("工作目录里不能有换行或控制字符，请检查后重新填写。");
  }
  const parts: string[] = [];
  for (const seg of dir.split("/")) {
    if (!seg || seg === ".") continue;
    if (seg === "..") parts.pop();
    else parts.push(seg);
  }
  const normalized = `/${parts.join("/")}`;
  if (normalized === "/" || ["/etc", "/usr", "/bin", "/sbin"].includes(normalized) ||
      /^\/(proc|sys|dev)(\/|$)/.test(normalized)) {
    throw new Error(`工作目录「${normalized}」是系统目录，不能在这里干活。请填一个具体的项目目录，比如 /srv/projects/my-app。`);
  }
  return normalized;
}

function shellQuote(value: string): string {
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

// 错误文案压成单行并限长：SDK 只透传单行、≤500 字的 action 自有错误，
// 带换行或超长的会被换成英文通用提示，用户看不到真实原因。
function oneLine(text: string, max = 460): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

// 在 OpenCode 服务器上直连执行一条 shell 命令（POST /api/shell，不经 Agent、
// 不走权限审批卡），轮询 Shell.Info 到终态（exited/timeout/killed）才返回，
// 回退出码与输出（stdout+stderr 合并，取尾部，报错摘要在末尾）。
// mkdir -p 建目录、git clone 与删群时 rm -rf 删目录共用这一条通道。
// cwd 固定 "/"：命令里一律用绝对路径，不依赖、也不落在被删/被建的目录里。
async function execOcShell(
  server: ServerRow, command: string,
  opts: { commandTimeoutMs?: number; pollDeadlineMs?: number; fetchOutput?: boolean } = {},
): Promise<{ status: string; exit: number | null; output: string }> {
  const commandTimeoutMs = opts.commandTimeoutMs ?? 30000;
  const data = await ocFetch(server, "/api/shell", {
    method: "POST", timeoutMs: 30000,
    body: { command, cwd: "/", timeout: commandTimeoutMs },
  });
  const wrapped = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const loc = wrapped.location as Record<string, unknown> | undefined;
  const shellLocation = loc && typeof loc.directory === "string" ? loc.directory : "";
  let shellInfo = unwrapObject(data);
  const shellId = typeof shellInfo.id === "string" ? shellInfo.id : "";
  const deadline = Date.now() + (opts.pollDeadlineMs ?? 20000);
  // 轮询到终态：单次查询失败（网络抖动/location 不匹配）不等于命令结束，
  // 先带 location 查、失败再不带 location 查，连败 3 次才放弃轮询，
  // 避免命令还没跑完就拿 running/旧状态去复查或误判失败。
  let pollFailures = 0;
  while (shellInfo.status === "running" && shellId && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 400));
    try {
      shellInfo = unwrapObject(await ocFetch(
        server, `/api/shell/${encodeURIComponent(shellId)}${locationQuery(shellLocation)}`,
        { timeoutMs: 15000 },
      ));
      pollFailures = 0;
    } catch {
      try {
        shellInfo = unwrapObject(await ocFetch(
          server, `/api/shell/${encodeURIComponent(shellId)}`, { timeoutMs: 15000 },
        ));
        pollFailures = 0;
      } catch {
        pollFailures += 1;
        if (pollFailures >= 3) break;
      }
    }
  }
  let output = "";
  if (shellId && (opts.fetchOutput || shellInfo.status !== "exited" || shellInfo.exit !== 0)) {
    const outputPath = (cursor?: number) => {
      const params: string[] = [];
      if (shellLocation) params.push(`location[directory]=${encodeURIComponent(shellLocation)}`);
      if (cursor != null && cursor > 0) params.push(`cursor=${cursor}`);
      return `/api/shell/${encodeURIComponent(shellId)}/output${params.length ? `?${params.join("&")}` : ""}`;
    };
    try {
      let out = unwrapObject(await ocFetch(server, outputPath(), { timeoutMs: 15000 }));
      if (typeof out.output === "string") output = out.output;
      // 输出分页：truncated 时按 size 跳到尾部再取一页，stderr 在末尾
      const size = typeof out.size === "number" ? out.size : 0;
      if (out.truncated === true && size > output.length) {
        try {
          out = unwrapObject(await ocFetch(
            server, outputPath(Math.max(0, size - 65536)), { timeoutMs: 15000 },
          ));
          if (typeof out.output === "string" && out.output) output = out.output;
        } catch { /* 取不到尾页就用已取到的 */ }
      }
      output = output.trim().slice(-2000);
    } catch { /* 取不到输出就只报退出码 */ }
  }
  return {
    status: typeof shellInfo.status === "string" ? shellInfo.status : "未知",
    exit: typeof shellInfo.exit === "number" ? shellInfo.exit : null,
    output,
  };
}

// 目录是否真的在文件系统上：shell test -d 回显标记为准（见上方 location
// 缓存误报说明）。shell 接口 404（旧版本无 V2 shell）时退回 location 判断。
async function directoryExists(server: ServerRow, directory: string): Promise<boolean> {
  const q = shellQuote(directory);
  try {
    const result = await execOcShell(server,
      `if [ -d ${q} ]; then echo __DIR_EXISTS__; else echo __DIR_ABSENT__; fi`,
      { fetchOutput: true });
    if (result.status === "exited" && result.exit === 0) {
      if (result.output.includes("__DIR_EXISTS__")) return true;
      if (result.output.includes("__DIR_ABSENT__")) return false;
    }
    throw new Error(
      `未能确认服务器「${server.name}」上目录 ${directory} 是否存在` +
      `（shell 状态 ${result.status}，退出码 ${result.exit ?? "未知"}）` +
      `${result.output ? `：${oneLine(result.output, 200)}` : ""}。`);
  } catch (e) {
    if (e instanceof OcError && e.kind === "not_found") {
      try {
        await ocFetch(server, `/api/location${locationQuery(directory)}`, { timeoutMs: 15000 });
        return true;
      } catch (e2) {
        if (e2 instanceof OcError && e2.kind === "not_found") return false;
        throw e2;
      }
    }
    throw e;
  }
}

// 路径是否已彻底不存在（文件/目录/悬空软链都不算删净）：删目录后复查专用。
async function pathAbsent(server: ServerRow, directory: string): Promise<boolean> {
  const q = shellQuote(directory);
  const result = await execOcShell(server,
    `if [ -e ${q} ] || [ -L ${q} ]; then echo __PATH_PRESENT__; else echo __PATH_ABSENT__; fi`,
    { fetchOutput: true });
  if (result.status !== "exited" || result.exit !== 0) {
    throw new Error(
      `复查目录 ${directory} 时 shell 未正常完成` +
      `（状态 ${result.status}，退出码 ${result.exit ?? "未知"}）` +
      `${result.output ? `：${oneLine(result.output, 200)}` : ""}。`);
  }
  if (result.output.includes("__PATH_ABSENT__")) return true;
  if (result.output.includes("__PATH_PRESENT__")) return false;
  throw new Error(`复查目录 ${directory} 时 shell 没有回显标记，无法确认是否删净。`);
}

// 删目录前的硬性路径校验：只允许删群配置里那个具体的项目目录本身。
// 拒绝根目录、系统目录、过浅路径（少于 3 级）和含 .. 的路径，
// 规范化后与群配置不一致的也不删。校验不过直接抛错，绝不发命令。
const SYSTEM_TOP_DIRS = new Set([
  "etc", "usr", "bin", "sbin", "proc", "sys", "dev", "boot",
  "lib", "lib64", "run", "snap", "lost+found",
]);
function validateDeletableWorkDirectory(raw: string, verb = "删除"): string {
  const dir = raw.trim();
  if (!dir) throw new Error("这个群没有设置工作目录，没有可删除的项目目录。");
  if (!dir.startsWith("/")) {
    throw new Error(`群工作目录「${dir}」不是绝对路径，为安全起见不执行${verb}。`);
  }
  if (/[\u0000-\u001f\u007f]/.test(dir)) {
    throw new Error(`群工作目录里有换行或控制字符，为安全起见不执行${verb}。`);
  }
  const rawParts = dir.split("/");
  if (rawParts.includes("..")) {
    throw new Error(`群工作目录「${dir}」含有 ..，为安全起见不执行${verb}。请先把群工作目录改成规范的绝对路径。`);
  }
  const parts = rawParts.filter((seg) => seg && seg !== ".");
  const normalized = `/${parts.join("/")}`;
  if (parts.length < 3) {
    throw new Error(
      `群工作目录「${normalized}」太浅（少于 3 级），为安全起见不执行${verb}。` +
      "项目目录请填到具体项目一层，比如 /srv/projects/my-app。",
    );
  }
  if (SYSTEM_TOP_DIRS.has(parts[0]!)) {
    throw new Error(`群工作目录「${normalized}」在系统目录下，为安全起见不执行${verb}。`);
  }
  return normalized;
}

// 在一台服务器上 rm -rf 删除群工作目录，并用 shell test 复查确认不存在
// （不用 /api/location：已解析位置在目录删除后仍可能返回 200，见上方说明）。
// 命令只有 rm 这一条、路径单引号转义、cwd 在 "/"，不拼接到其他命令；
// 等命令到终态、校验退出码，失败把 stderr 摘要带进日志与错误信息；
// rm 成功但复查仍在时隔 1 秒再 rm 一次（幂等）再复查，仍在才报错中止删群。
// 目录本不存在时 rm -rf 退出码也是 0、复查为不存在，按成功处理（可安全重试）。
async function deleteWorkDirectoryOnServer(
  ctx: Ctx, server: ServerRow, directory: string, groupId: number,
): Promise<void> {
  const fail = async (message: string): Promise<never> => {
    const flat = oneLine(message);
    await log(ctx, {
      kind: "system", groupId, serverId: server.id, status: "error",
      message: `删除群项目目录失败（服务器「${server.name}」，目录 ${directory}）：${flat}`.slice(0, 500),
    });
    throw new Error(flat);
  };
  let lastOutput = "";
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    let result: { status: string; exit: number | null; output: string };
    try {
      result = await execOcShell(server, `rm -rf -- ${shellQuote(directory)}`, {
        commandTimeoutMs: 120000, pollDeadlineMs: 110000, fetchOutput: true,
      });
    } catch (e) {
      if (e instanceof OcError && e.kind === "not_found") {
        return fail(
          `服务器「${server.name}」的 shell 接口（/api/shell）返回 404，无法删除目录 ${directory}。` +
          "请确认 OpenCode 版本支持 V2 shell 接口，或登录服务器手动删除后再删群。",
        );
      }
      return fail(
        `在服务器「${server.name}」上删除目录 ${directory} 失败：${e instanceof Error ? e.message : String(e)}`,
      );
    }
    lastOutput = result.output;
    if (result.status !== "exited" || result.exit !== 0) {
      return fail(
        `在服务器「${server.name}」上删除目录 ${directory} 失败` +
        `（rm 状态 ${result.status}，退出码 ${result.exit ?? "未知"}）` +
        `${result.output ? `：${oneLine(result.output, 300)}` : ""}。常见原因是权限不足或有文件被占用。`,
      );
    }
    // 复查确认真的没了（shell test ! -e 回显标记），不假报成功
    let absent: boolean;
    try {
      absent = await pathAbsent(server, directory);
    } catch (e) {
      return fail(
        `已在服务器「${server.name}」上执行 rm -rf ${directory} 且命令成功，` +
        `但复查时未能确认目录已删除：${e instanceof Error ? e.message : String(e)}`,
      );
    }
    if (absent) {
      await log(ctx, {
        kind: "system", groupId, serverId: server.id, status: "ok",
        message: `已删除群项目目录：${directory}（服务器「${server.name}」，rm -rf 退出码 0，shell test 复查不存在${attempt > 1 ? "，第二次尝试" : ""}）`,
      });
      return;
    }
    if (attempt === 1) await new Promise((r) => setTimeout(r, 1000));
  }
  return fail(
    `已在服务器「${server.name}」上两次执行 rm -rf ${directory}（退出码均为 0），` +
    `但 shell 复查时目录仍存在${lastOutput ? `，rm 输出：${oneLine(lastOutput, 200)}` : ""}。` +
    "可能有进程在占用或权限不足，请登录服务器确认。",
  );
}

// 一个群「同时删除项目目录」的可行性：目标服务器（群成员绑定的启用服务器）
// 与不能删的原因。群列表展示（选项禁用说明）与 deleteGroup 真正执行共用，
// 服务端执行时重新算一遍，不信任前端传来的任何路径/服务器信息。
async function groupDirectoryDeletion(
  ctx: Ctx, group: typeof schema.groups.$inferSelect,
): Promise<{ directory: string; servers: ServerRow[]; blockReason: string }> {
  const db = dbOf(ctx);
  const raw = group.workDirectory.trim();
  if (!raw) {
    return {
      directory: "", servers: [],
      blockReason: "这个群没有设置工作目录（用的是服务器默认目录），没有可单独删除的项目目录。",
    };
  }
  let directory: string;
  try {
    directory = validateDeletableWorkDirectory(raw);
  } catch (e) {
    return { directory: raw, servers: [], blockReason: e instanceof Error ? e.message : String(e) };
  }
  const memberRows = await db.select().from(schema.groupMembers)
    .where(eq(schema.groupMembers.groupId, group.id));
  const memberIds = memberRows.map((m) => m.roleId);
  const memberRoles = memberIds.length
    ? await db.select().from(schema.roles).where(inArray(schema.roles.id, memberIds))
    : [];
  const serverIds = [...new Set(
    memberRoles.filter((r) => !r.isManager && r.serverId).map((r) => r.serverId!),
  )];
  const boundServers = serverIds.length
    ? await db.select().from(schema.opencodeServers)
        .where(inArray(schema.opencodeServers.id, serverIds))
    : [];
  const servers = boundServers.filter((srv) => srv.enabled);
  if (!boundServers.length) {
    return {
      directory, servers,
      blockReason: "群内角色还没有绑定 OpenCode 服务器，无法到服务器上删除目录。",
    };
  }
  if (!servers.length) {
    return {
      directory, servers,
      blockReason: `群内角色绑定的服务器（${boundServers.map((srv) => srv.name).join("、")}）已停用，先启用再删目录。`,
    };
  }
  // 同一目录被别的群共用时不删，免得把别的项目一起删掉
  const otherGroups = await db.select().from(schema.groups)
    .where(ne(schema.groups.id, group.id));
  const shared = otherGroups.find((g) => {
    if (!g.workDirectory.trim()) return false;
    try { return normalizeWorkDirectory(g.workDirectory) === directory; }
    catch { return false; }
  });
  if (shared) {
    return {
      directory, servers,
      blockReason: `目录 ${directory} 还被群「${shared.name}」共用，为安全起见不删除。先改掉那个群的工作目录，或取消勾选只删本群。`,
    };
  }
  const defaultShared = servers.find((srv) => {
    if (!srv.defaultDirectory.trim()) return false;
    try { return normalizeWorkDirectory(srv.defaultDirectory) === directory; }
    catch { return false; }
  });
  if (defaultShared) {
    return {
      directory, servers,
      blockReason: `目录 ${directory} 是服务器「${defaultShared.name}」的默认工作目录，删掉会影响其他项目，为安全起见不删除。`,
    };
  }
  const activeTasks = await db.select().from(schema.tasks).where(and(
    eq(schema.tasks.groupId, group.id),
    inArray(schema.tasks.status, ["pending_analysis", "queued", "parsing", "running", "rework"]),
  ));
  if (activeTasks.length) {
    return {
      directory, servers,
      blockReason: `群里还有 ${activeTasks.length} 个进行中的任务，先点「停止工作」停掉，再删目录。`,
    };
  }
  return { directory, servers, blockReason: "" };
}

// ---------- 新建群克隆 Git 仓库 ----------
// 与 mkdir/rm 相同机制：POST /api/shell 直连执行 git clone，不经 Agent、无审批卡。
// 仓库地址只接受 https:// 与 git@（SSH）两种，分支按 git check-ref-format 规则校验，
// 所有参数单引号转义；含空格/分号/反引号/$() 等注入字符的输入直接拒绝。
// 地址里自带的访问令牌不保存、不进日志：日志与报错一律用脱敏形式。
function redactRepoUrl(url: string): string {
  return url.replace(/^(https?:\/\/)[^/@\s]+@/i, "$1***@");
}
function redactSecrets(text: string, repoUrl: string): string {
  let out = text;
  if (repoUrl) out = out.split(repoUrl).join(redactRepoUrl(repoUrl));
  return out.replace(/https?:\/\/[^/@\s]+@/gi, (m) =>
    `${m.slice(0, m.indexOf("://") + 3)}***@`);
}

function validateGitRepoUrl(raw: string): { url: string; repoName: string } {
  const url = raw.trim();
  if (!url) throw new Error("请填 Git 仓库地址。");
  if (url.length > 500 || /[\s;|&`$<>"'\\(){}]/.test(url) || url.startsWith("-")) {
    throw new Error("仓库地址格式不对：不要带空格或特殊符号，只填 https://… 或 git@主机:路径 形式的地址。");
  }
  let pathPart = "";
  if (/^https:\/\//i.test(url)) {
    let parsed: URL;
    try { parsed = new URL(url); } catch {
      throw new Error("仓库地址格式不对，请检查 https:// 地址是否完整。");
    }
    if (!parsed.hostname || !parsed.pathname || parsed.pathname === "/") {
      throw new Error("仓库地址缺少仓库路径，比如 https://github.com/owner/repo.git。");
    }
    pathPart = parsed.pathname;
  } else if (/^ssh:\/\//i.test(url)) {
    let parsed: URL;
    try { parsed = new URL(url); } catch {
      throw new Error("仓库地址格式不对，请检查 ssh:// 地址是否完整。");
    }
    if (!parsed.hostname || !parsed.pathname || parsed.pathname === "/") {
      throw new Error("仓库地址缺少仓库路径，比如 ssh://git@github.com/owner/repo.git。");
    }
    pathPart = parsed.pathname;
  } else {
    // git@github.com:owner/repo.git 形式的 SSH 地址
    const m = /^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+:([A-Za-z0-9._~/-]+)$/.exec(url);
    if (!m) {
      throw new Error("仓库地址只支持 https://… 或 git@主机:路径 两种形式，比如 https://github.com/owner/repo.git 或 git@github.com:owner/repo.git。");
    }
    pathPart = m[1]!;
  }
  const segments = pathPart.split("/").filter(Boolean);
  if (segments.includes("..") || !segments.length) {
    throw new Error("仓库地址路径不对，请检查后重新填写。");
  }
  const repoName = segments[segments.length - 1]!.replace(/\.git$/i, "");
  if (!/^[A-Za-z0-9._-]+$/.test(repoName) || repoName === "." || repoName === "..") {
    throw new Error("无法从仓库地址识别仓库名，请检查地址。");
  }
  return { url, repoName };
}

function validateGitBranch(raw: string): string {
  const branch = raw.trim();
  if (!branch) return "";
  // git check-ref-format 核心规则：无空格与 ~^:?*[\\、无 ..、无 //、
  // 不以 / 或 . 开头结尾、段不以 .lock 结尾、无 @{
  if (
    branch.length > 200 ||
    !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) ||
    branch.includes("..") || branch.includes("//") || branch.includes("@{") ||
    branch.endsWith("/") || branch.endsWith(".") ||
    branch.split("/").some((seg) => !seg || seg.startsWith(".") || seg.endsWith(".lock"))
  ) {
    throw new Error(`分支名「${branch}」不合法，请按 git 分支名规则填写，比如 main、feature/login。`);
  }
  return branch;
}

// 查询 OpenCode 服务器进程所属用户的家目录：默认项目目录放在
// 家目录的 workspace 下（不一定是 root，看服务器用哪个用户连接）。
// 查不到就明确报错，绝不猜 /root 兜底。
async function queryHomeDirectory(server: ServerRow): Promise<string> {
  let result: { status: string; exit: number | null; output: string };
  try {
    result = await execOcShell(server, 'printf %s "$HOME"', { fetchOutput: true });
  } catch (e) {
    throw new Error(
      `未能查询服务器「${server.name}」的用户家目录：${e instanceof Error ? e.message : String(e)}`);
  }
  const home = result.output.trim();
  const parts = home.split("/").filter((seg) => seg && seg !== ".");
  if (
    result.status !== "exited" || result.exit !== 0 ||
    !home.startsWith("/") || parts.length < 1 || parts.includes("..") ||
    /[\s\u0000-\u001f\u007f]/.test(home)
  ) {
    throw new Error(
      `未能查询服务器「${server.name}」的用户家目录（$HOME 返回「${home.slice(0, 80) || "空"}」）。` +
      "请确认 OpenCode 以正常用户启动，或手动填写绝对路径的目标目录。");
  }
  return `/${parts.join("/")}`;
}

// 解析 ~/… 形式的家目录相对路径，返回 ~ 之后的部分；不是这种形式返回 null
function homeRelativeSuffix(raw: string): string | null {
  const dir = raw.trim();
  if (dir === "~") return "";
  if (!dir.startsWith("~/")) return null;
  const suffix = dir.slice(2).replace(/\/+$/, "");
  if (/[\u0000-\u001f\u007f]/.test(suffix) || suffix.split("/").includes("..")) {
    throw new Error(`工作目录「${dir}」含有 .. 或控制字符，为安全起见不执行。`);
  }
  return suffix;
}

// 克隆前检查目标目录状态：不存在/空目录可克隆；已存在非空或同名文件则中止，
// 不覆盖、不强删已有代码。
async function cloneTargetState(
  server: ServerRow, directory: string,
): Promise<"absent" | "empty" | "nonempty" | "file"> {
  const q = shellQuote(directory);
  const result = await execOcShell(server,
    `if [ -d ${q} ]; then if [ -n "$(ls -A -- ${q} 2>/dev/null)" ]; then echo __NONEMPTY__; else echo __EMPTY__; fi; ` +
    `elif [ -e ${q} ]; then echo __FILE__; else echo __ABSENT__; fi`,
    { fetchOutput: true },
  );
  if (result.status !== "exited" || result.exit !== 0) {
    throw new Error(
      `未能确认服务器「${server.name}」上目标目录 ${directory} 的状态` +
      `（状态 ${result.status}，退出码 ${result.exit ?? "未知"}）` +
      `${result.output ? `：${oneLine(result.output, 200)}` : ""}。`,
    );
  }
  if (result.output.includes("__NONEMPTY__")) return "nonempty";
  if (result.output.includes("__EMPTY__")) return "empty";
  if (result.output.includes("__FILE__")) return "file";
  return "absent";
}

async function cloneRepoOnServer(
  ctx: Ctx, server: ServerRow,
  repoUrl: string, branch: string, directory: string,
): Promise<void> {
  const command =
    `GIT_TERMINAL_PROMPT=0 git clone${branch ? ` --branch ${shellQuote(branch)}` : ""}` +
    ` -- ${shellQuote(repoUrl)} ${shellQuote(directory)}`;
  let result: { status: string; exit: number | null; output: string };
  try {
    result = await execOcShell(server, command, {
      commandTimeoutMs: 300000, pollDeadlineMs: 290000, fetchOutput: true,
    });
  } catch (e) {
    const msg = e instanceof OcError && e.kind === "not_found"
      ? `服务器「${server.name}」的 shell 接口（/api/shell）返回 404，无法克隆。请确认 OpenCode 版本支持 V2 shell 接口。`
      : `在服务器「${server.name}」上克隆失败：${redactSecrets(e instanceof Error ? e.message : String(e), repoUrl)}`;
    await log(ctx, {
      kind: "system", serverId: server.id, status: "error",
      message: `克隆仓库失败（服务器「${server.name}」，仓库 ${redactRepoUrl(repoUrl)}，目录 ${directory}）：${msg}`.slice(0, 500),
    });
    throw new Error(oneLine(msg));
  }
  if (result.status !== "exited" || result.exit !== 0) {
    const summary = redactSecrets(result.output, repoUrl)
      .split("\n").filter(Boolean).slice(-3).join(" ").slice(0, 300);
    const msg =
      `在服务器「${server.name}」上克隆 ${redactRepoUrl(repoUrl)} 失败` +
      `（git 状态 ${result.status}，退出码 ${result.exit ?? "未知"}）` +
      `${summary ? `：${summary}` : ""}。` +
      "常见原因是地址写错、私有仓库服务器没有权限（需配 SSH 密钥或地址自带令牌）、分支不存在或网络不通。";
    await log(ctx, {
      kind: "system", serverId: server.id, status: "error",
      message: `克隆仓库失败（服务器「${server.name}」，仓库 ${redactRepoUrl(repoUrl)}${branch ? `，分支 ${branch}` : ""}，目录 ${directory}）：${summary}`.slice(0, 500),
    });
    throw new Error(oneLine(msg));
  }
  let exists = false;
  try { exists = await directoryExists(server, directory); } catch { exists = false; }
  if (!exists) {
    const msg = `已在服务器「${server.name}」上执行 git clone 且命令成功，但复查时未能确认目录 ${directory} 存在，请登录服务器确认。`;
    await log(ctx, {
      kind: "system", serverId: server.id, status: "error",
      message: `克隆后复查失败（服务器「${server.name}」，仓库 ${redactRepoUrl(repoUrl)}，目录 ${directory}）`,
    });
    throw new Error(oneLine(msg));
  }
  await log(ctx, {
    kind: "system", serverId: server.id, status: "ok",
    message: `已克隆仓库 ${redactRepoUrl(repoUrl)}${branch ? `（分支 ${branch}）` : ""} 到 ${directory}（服务器「${server.name}」）`,
  });
}

async function ensureWorkDirectory(
  ctx: Ctx, server: ServerRow, rawDirectory: string,
  opts: { groupId?: number; logExists?: boolean } = {},
): Promise<{ directory: string; created: boolean }> {
  const directory = normalizeWorkDirectory(rawDirectory);
  const fail = async (message: string): Promise<never> => {
    await log(ctx, {
      kind: "system", groupId: opts.groupId ?? null, serverId: server.id, status: "error",
      message: `工作目录检查/创建失败（服务器「${server.name}」，目录 ${directory}）：${oneLine(message)}`.slice(0, 500),
    });
    throw new Error(oneLine(message));
  };
  let exists: boolean;
  try {
    exists = await directoryExists(server, directory);
  } catch (e) {
    return fail(`未能确认服务器「${server.name}」上的工作目录 ${directory} 是否存在：${e instanceof Error ? e.message : String(e)}`);
  }
  if (exists) {
    if (opts.logExists) {
      await log(ctx, {
        kind: "system", groupId: opts.groupId ?? null, serverId: server.id, status: "ok",
        message: `工作目录已确认存在：${directory}（服务器「${server.name}」）`,
      });
    }
    return { directory, created: false };
  }
  // 不存在：用 shell 接口 mkdir -p（幂等，已存在也不报错）
  let mkdirResult: { status: string; exit: number | null; output: string };
  try {
    mkdirResult = await execOcShell(
      server, `mkdir -p -- ${shellQuote(directory)} && test -d ${shellQuote(directory)}`,
    );
  } catch (e) {
    if (e instanceof OcError && e.kind === "not_found") {
      return fail(`服务器「${server.name}」上没有工作目录 ${directory}，且它的 shell 接口（/api/shell）返回 404，无法自动创建。请确认 OpenCode 版本支持 V2 shell 接口，或先登录服务器手动执行 mkdir -p ${directory} 再保存。`);
    }
    return fail(`在服务器「${server.name}」上创建工作目录 ${directory} 失败：${e instanceof Error ? e.message : String(e)}`);
  }
  if (mkdirResult.status !== "exited" || mkdirResult.exit !== 0) {
    return fail(
      `在服务器「${server.name}」上创建工作目录 ${directory} 失败` +
      `（mkdir 状态 ${mkdirResult.status}${mkdirResult.exit != null ? `，退出码 ${mkdirResult.exit}` : ""}）` +
      `${mkdirResult.output ? `：${oneLine(mkdirResult.output, 300)}` : ""}。常见原因是上级目录权限不足或路径下已有同名文件；换一个可写路径，或登录服务器手动 mkdir -p 后再保存。`,
    );
  }
  // 复查确认（shell test -d，不用 location/agent 接口的解析缓存）
  let confirmed = false;
  try { confirmed = await directoryExists(server, directory); } catch { confirmed = false; }
  if (!confirmed) {
    return fail(`已在服务器「${server.name}」上执行 mkdir -p ${directory} 且命令成功，但复查时仍未能确认目录存在。请登录服务器确认该目录，或检查 OpenCode 版本后重试。`);
  }
  await log(ctx, {
    kind: "system", groupId: opts.groupId ?? null, serverId: server.id, status: "ok",
    message: `工作目录不存在，已自动创建：${directory}（服务器「${server.name}」，mkdir -p）`,
  });
  return { directory, created: true };
}

async function syncServerCatalog(ctx: Ctx, server: ServerRow): Promise<{ version: string; agents: OcAgent[]; models: OcModel[] }> {
  const info = unwrapObject(await ocFetch(server, "/api/info", { timeoutMs: 20000 }));
  const version = typeof info.version === "string" ? info.version : "";
  const q = locationQuery(server.defaultDirectory);
  // OpenCode V2 可能已无 Agent 列表接口：同步不到不算错误，派活固定 build
  let agents: OcAgent[] = [];
  try {
    agents = parseAgents(await ocFetch(server, `/api/agent${q}`, { timeoutMs: 30000 }));
  } catch { agents = []; }
  const models = parseModels(await ocFetch(server, `/api/model${q}`, { timeoutMs: 30000 }));
  await dbOf(ctx).update(schema.opencodeServers).set({
    version, agentsJson: JSON.stringify(agents), modelsJson: JSON.stringify(models),
    lastSyncAt: new Date(), lastTestStatus: "ok",
    lastTestMessage: `已同步 ${models.length} 个模型`,
    updatedAt: new Date(),
  }).where(eq(schema.opencodeServers.id, server.id));
  return { version, agents, models };
}

function modelRefOf(role: typeof schema.roles.$inferSelect): Record<string, string> | null {
  if (!role.modelId || !role.modelProviderId) return null;
  return {
    providerID: role.modelProviderId, id: role.modelId,
    ...(role.modelVariant ? { variant: role.modelVariant } : {}),
  };
}

// ---------- 派活与状态同步 ----------
// 派活幂等：同一任务同一轮只能建一个 OpenCode 会话、发一次 prompt。
// 以前 sessionId 要等建会话+发 prompt 全部完成才落库，并发两次派活
// （经理重复调用/前端重复点击/超时重试）都读到空 sessionId，各建一个
// 同名会话重复执行。现在派活前先原子抢占 ocDispatchClaimId，抢不到的
// 调用直接返回已有会话/正在派活，绝不新建会话、不重复发 prompt。
const DISPATCH_CLAIM_TTL_MS = 5 * 60 * 1000;

async function releaseDispatchClaim(ctx: Ctx, taskId: number, claimId: string) {
  if (!claimId) return;
  await dbOf(ctx).update(schema.tasks)
    .set({ ocDispatchClaimId: "", ocDispatchClaimAt: null })
    .where(and(eq(schema.tasks.id, taskId), eq(schema.tasks.ocDispatchClaimId, claimId)));
}

async function failDispatch(
  ctx: Ctx, task: TaskRow, roleName: string, roleId: number | null, message: string,
  claimId = "",
) {
  const db = dbOf(ctx);
  // 派活失败释放抢占，之后重试可正常再派，不会被标记永久卡死
  await db.update(schema.tasks).set({
    status: "failed", updatedAt: new Date(),
    ...(claimId ? { ocDispatchClaimId: "", ocDispatchClaimAt: null } : {}),
  }).where(claimId
    ? and(eq(schema.tasks.id, task.id), eq(schema.tasks.ocDispatchClaimId, claimId))
    : eq(schema.tasks.id, task.id));
  await db.insert(schema.messages).values({
    groupId: task.groupId, senderType: "system", senderName: "系统", kind: "system", taskId: task.id,
    content: `任务「${task.title}」派不出去：${message}`,
  });
  if (roleId) await setPresence(ctx, roleId, "error", `派活失败：${task.title}`, task.id);
  await log(ctx, {
    kind: "model_call", groupId: task.groupId, taskId: task.id, roleId,
    status: "error", message: `派活失败（${roleName}）：${message}`.slice(0, 500),
  });
  invalidateLive(ctx);
  return { ok: false, status: "failed", message };
}

async function dispatchRoleTask(
  ctx: Ctx, taskId: number, instruction: string, opts: { wait?: boolean } = {},
) {
  const db = dbOf(ctx);
  const [initial] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
  if (!initial) throw new Error("任务不存在。");
  if (initial.status === "stopped" || initial.status === "done") {
    return { ok: false, status: initial.status, message: `任务已${initial.status === "done" ? "完成" : "停止"}，不重复执行。` };
  }
  // 派活即经理在调度这个群：记为当前群，开会判定以此为准
  await setManagerActiveGroup(ctx, initial.groupId);

  // 原子抢占派活权：状态不在执行中/已结束、且没有未过期抢占标记时才抢得到。
  // 抢占覆盖「查目录→建会话→发 prompt」全程，并发重复调用只有一个能进去。
  const claimId = `claim-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  const claimNow = new Date();
  const claimed = await db.update(schema.tasks).set({
    ocDispatchClaimId: claimId, ocDispatchClaimAt: claimNow, updatedAt: claimNow,
  }).where(and(
    eq(schema.tasks.id, taskId),
    ne(schema.tasks.status, "running"),
    ne(schema.tasks.status, "done"),
    ne(schema.tasks.status, "stopped"),
    or(
      eq(schema.tasks.ocDispatchClaimId, ""),
      isNull(schema.tasks.ocDispatchClaimAt),
      lt(schema.tasks.ocDispatchClaimAt, new Date(Date.now() - DISPATCH_CLAIM_TTL_MS)),
    ),
  )).returning();

  if (!claimed.length) {
    // 重复派活被拦截：不建会话、不发 prompt，返回已有会话/当前状态。
    const [fresh] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
    if (!fresh) throw new Error("任务不存在。");
    await log(ctx, {
      kind: "task_step", groupId: fresh.groupId, taskId: fresh.id,
      roleId: fresh.assigneeRoleId, serverId: fresh.serverId, status: "deduped",
      message: fresh.sessionId
        ? `重复派活被拦截，复用会话 ${fresh.sessionId}（任务「${fresh.title}」${fresh.status === "running" ? "正在执行" : "正在派活"}，未新建会话、未重复发 prompt）`
        : `重复派活被拦截（任务「${fresh.title}」正在派活中，将复用其会话，未新建会话、未重复发 prompt）`,
    });
    invalidateLive(ctx);
    if (fresh.status === "done" || fresh.status === "stopped") {
      return { ok: false, status: fresh.status, message: `任务已${fresh.status === "done" ? "完成" : "停止"}，不重复执行。` };
    }
    // 经理重复调用且要等结果：只跟随已有会话等交付，不再发 prompt。
    // 若正处在对方抢占派活阶段（会话还没建好），先等它建好再跟随，
    // 不让经理误以为任务没派出去又重复调用。
    if (opts.wait) {
      const deadline = Date.now() + DISPATCH_CLAIM_TTL_MS;
      let cur = fresh;
      while (Date.now() < deadline) {
        if (cur.status === "review") return { ok: true, status: "review", message: cur.result.slice(0, 4000) };
        if (cur.status === "failed") return { ok: false, status: "failed", message: "OpenCode 执行失败，详情已回写群聊。" };
        if (cur.status === "done" || cur.status === "stopped") {
          return { ok: false, status: cur.status, message: "任务已结束，不重复执行。" };
        }
        if (cur.status === "running" && cur.sessionId && cur.serverId) {
          const [srv] = await db.select().from(schema.opencodeServers)
            .where(eq(schema.opencodeServers.id, cur.serverId));
          if (srv) return waitForTaskOutcome(ctx, cur, srv);
          break;
        }
        await new Promise((r) => setTimeout(r, 1000));
        const [next] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
        if (!next) break;
        cur = next;
      }
    }
    return {
      ok: true, status: fresh.status === "running" ? "running" : fresh.status,
      message: fresh.sessionId
        ? `任务已在 OpenCode 会话 ${fresh.sessionId} 执行（重复派活已拦截，未新建会话），进度会自动同步回群里。`
        : "任务正在派活中（重复派活已拦截，未新建会话），稍后用 agentSyncTask 查进度。",
    };
  }

  // 抢占成功后以最新行准（sessionId/状态可能刚被上一轮更新）
  const task = claimed[0]!;
  try {
    const [role] = task.assigneeRoleId
      ? await db.select().from(schema.roles).where(eq(schema.roles.id, task.assigneeRoleId))
      : [];
    if (!role) {
      await releaseDispatchClaim(ctx, task.id, claimId);
      throw new Error("任务还没有指派角色。");
    }
    if (role.isManager) {
      await releaseDispatchClaim(ctx, task.id, claimId);
      return { ok: false, status: task.status, message: "经理任务由 Aegis 本人执行，不走 OpenCode。" };
    }
    if (!role.enabled) return failDispatch(ctx, task, role.name, role.id, `角色「${role.name}」已停用。`, claimId);
    if (!role.serverId) {
      return failDispatch(ctx, task, role.name, role.id,
        `角色「${role.name}」还没绑定 OpenCode 服务器。先到「OpenCode 服务器」添加服务器并测试同步，再到「角色管理」给它选服务器和模型。旧的直调接口已下线，不会再走那条路。`, claimId);
    }
    // 已有会话一律复用原会话所在的服务器（哪怕角色后来改绑了别的服务器），绝不新建同名会话
    const reuseSession = !!task.sessionId;
    const serverId = reuseSession && task.serverId ? task.serverId : role.serverId;
    const [server] = await db.select().from(schema.opencodeServers)
      .where(eq(schema.opencodeServers.id, serverId));
    if (!server) {
      return failDispatch(ctx, task, role.name, role.id, reuseSession
        ? `任务原 OpenCode 会话 ${task.sessionId} 所在的服务器已被删除，无法在原会话继续；为避免重复建会话已停止派活，请 用户 确认后处理。`
        : `角色「${role.name}」绑定的 OpenCode 服务器已被删除，请重新绑定。`, claimId);
    }
    if (!server.enabled) return failDispatch(ctx, task, role.name, role.id, `OpenCode 服务器「${server.name}」已停用。`, claimId);

    const running = await db.select().from(schema.tasks).where(eq(schema.tasks.status, "running"));
    const runningOnServer = running.filter((t) => t.id !== task.id && t.serverId === server.id).length;
    if (runningOnServer >= Math.max(1, server.concurrency)) {
      await db.update(schema.tasks).set({
        status: "queued", updatedAt: new Date(), ocDispatchClaimId: "", ocDispatchClaimAt: null,
      }).where(and(eq(schema.tasks.id, task.id), eq(schema.tasks.ocDispatchClaimId, claimId)));
      return { ok: false, status: "queued", message: `服务器「${server.name}」并发已满（${server.concurrency}），任务排队中，稍后再派。` };
    }

    const [group] = await db.select().from(schema.groups).where(eq(schema.groups.id, task.groupId));
    let directory = group?.workDirectory || server.defaultDirectory;
    // 派活前确认工作目录在服务器上存在，没有就自动 mkdir -p 创建，
    // 不要等建会话时才因目录不存在报错（群保存时没绑服务器等情况靠这里兜底）
    if (directory) {
      try {
        directory = (await ensureWorkDirectory(ctx, server, directory, { groupId: task.groupId })).directory;
      } catch (e) {
        return failDispatch(ctx, task, role.name, role.id,
          `工作目录不可用，任务未派发：${e instanceof Error ? e.message : String(e)}`, claimId);
      }
    }
    // 查目录期间用户可能已停止任务：停了就释放抢占，不再建会话
    const [beforeSend] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id));
    if (!beforeSend || beforeSend.status === "stopped" || beforeSend.status === "done") {
      await releaseDispatchClaim(ctx, task.id, claimId);
      return { ok: false, status: beforeSend?.status ?? "stopped", message: "任务已被停止，未派发。" };
    }
    const recent = await db.select().from(schema.messages)
      .where(eq(schema.messages.groupId, task.groupId))
      .orderBy(desc(schema.messages.id)).limit(12);
    const atts = await db.select().from(schema.attachments)
      .where(eq(schema.attachments.groupId, task.groupId))
      .orderBy(desc(schema.attachments.id)).limit(6);
    const featurePack = atts
      .filter((a) => a.featureSummary)
      .map((a) => `【附件特征：${a.filename}】\n${a.featureSummary}\n${a.featureJson.slice(0, 3000)}`)
      .join("\n\n");
    const chatContext = recent.reverse()
      .map((m) => `${m.senderName}：${m.content.slice(0, 600)}`).join("\n");
    const promptText = [
      `你是研发中心项目群里的「${role.name}」${role.title ? `（${role.title}）` : ""}，在 OpenCode 里真正动手完成下面的任务：读代码、改文件、跑命令验证，不要只给方案。`,
      role.systemPrompt ? `角色附加提示（经理给你的岗位要求）：\n${role.systemPrompt}` : "",
      role.skills ? `你擅长：${role.skills}` : "",
      group ? `项目群：${group.name}${group.goal ? `\n群目标：${group.goal}` : ""}` : "",
      directory ? `工作目录：${directory}（只在这个目录内改文件；目录外操作先说明理由）` : "",
      `任务：${task.title}`,
      task.description ? `任务说明：${task.description}` : "",
      instruction ? `${reuseSession ? "返工/补充要求" : "经理补充要求"}：${instruction}` : "",
      featurePack ? `多媒体特征包（经理已解析，直接引用）：\n${featurePack}` : "",
      chatContext ? `群聊近况：\n${chatContext}` : "",
      "验收标准：完成后用中文汇总——改了哪些文件、做了什么、跑了什么验证命令及结果、还有什么没做完或需要 用户 拍板。不确定的地方明确标注，不要编造。",
    ].filter(Boolean).join("\n\n");

    let sessionId = reuseSession ? task.sessionId : "";
    const modelRef = modelRefOf(role);
    if (reuseSession) {
      // 返工/重试在原会话继续：同服务器时先切到默认 build / 角色当前绑定的模型再发 prompt；
      // 角色改绑了别的服务器时仍复用原会话（不切换）
      if (server.id === role.serverId) {
        await ocFetch(server, `/api/session/${encodeURIComponent(sessionId)}/agent`, {
          method: "POST", body: { agent: OC_AGENT }, timeoutMs: 30000,
        });
        if (modelRef) {
          await ocFetch(server, `/api/session/${encodeURIComponent(sessionId)}/model`, {
            method: "POST", body: { model: modelRef }, timeoutMs: 30000,
          });
        }
      }
    } else {
      const created = unwrapObject(await ocFetch(server, "/api/session", {
        method: "POST", timeoutMs: 60000,
        body: {
          title: `研发中心 · ${task.title}`.slice(0, 120),
          agent: OC_AGENT,
          ...(modelRef ? { model: modelRef } : {}),
          ...(directory ? { location: { directory } } : {}),
        },
      }));
      sessionId = typeof created.id === "string" ? created.id : "";
      if (!sessionId) throw new Error("OpenCode 建会话成功但没返回会话 ID，无法跟踪任务。");
      // 会话一建好立刻落库（仍持抢占）：后面发 prompt 若失败，重试复用这个会话，
      // 不会再建第二个同名会话留下孤儿。
      await db.update(schema.tasks).set({ serverId: server.id, sessionId, updatedAt: new Date() })
        .where(and(eq(schema.tasks.id, task.id), eq(schema.tasks.ocDispatchClaimId, claimId)));
    }
    await ocFetch(server, `/api/session/${encodeURIComponent(sessionId)}/prompt`, {
      method: "POST", body: { text: promptText }, timeoutMs: 60000,
    });

    const now = new Date();
    const started = await db.update(schema.tasks).set({
      status: "running", serverId: server.id, sessionId,
      ocPromptAt: now, ocLastSyncAt: now, ocLastProgress: "", ocLastProgressAt: null,
      ocDispatchWaiting: !!opts.wait, updatedAt: now,
      ocDispatchClaimId: "", ocDispatchClaimAt: null,
    }).where(and(
      eq(schema.tasks.id, task.id),
      eq(schema.tasks.ocDispatchClaimId, claimId),
      ne(schema.tasks.status, "stopped"),
      ne(schema.tasks.status, "done"),
    )).returning();
    if (!started.length) {
      // 发 prompt 期间任务被停止：中断刚发的会话，不把状态改回执行中
      await releaseDispatchClaim(ctx, task.id, claimId);
      await interruptSession(ctx, { ...task, serverId: server.id, sessionId });
      return { ok: false, status: "stopped", message: "任务已被停止，OpenCode 会话已中断。" };
    }
    await setPresence(ctx, role.id, "working", task.title, task.id);
    await db.insert(schema.messages).values({
      groupId: task.groupId, senderType: "system", senderName: "系统", kind: "system", taskId: task.id,
      content: `已把「${task.title}」派给 ${role.name}（${server.name}${modelLabelOf(role) ? ` · ${modelLabelOf(role)}` : ""}${directory ? ` · 目录 ${directory}` : ""}），OpenCode 会话执行中。需要跑命令等权限时会在群里弹审批卡。`,
    });
    await log(ctx, {
      kind: "model_call", groupId: task.groupId, taskId: task.id, roleId: role.id,
      serverId: server.id, model: modelLabelOf(role), status: "running",
      message: reuseSession
        ? `「${task.title}」已在原 OpenCode 会话 ${sessionId} 继续执行（复用会话，未新建）`
        : `「${task.title}」已派到 OpenCode 会话 ${sessionId}`,
    });
    invalidateLive(ctx);

    if (!opts.wait) {
      return { ok: true, status: "running", message: `已在 OpenCode 会话 ${sessionId} 执行，进度会自动同步回群里。` };
    }
    const [fresh] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id));
    return waitForTaskOutcome(ctx, fresh ?? { ...task, status: "running", sessionId, serverId: server.id, ocPromptAt: now }, server);
  } catch (e) {
    // 任何失败都释放抢占（failDispatch 内一并清），重试可正常再派
    const msg = e instanceof Error ? e.message : String(e);
    const [role] = task.assigneeRoleId
      ? await db.select().from(schema.roles).where(eq(schema.roles.id, task.assigneeRoleId))
      : [];
    await db.update(schema.tasks).set({ ocDispatchWaiting: false })
      .where(eq(schema.tasks.id, task.id));
    return failDispatch(ctx, task, role?.name ?? "角色", role?.id ?? null, msg.slice(0, 500), claimId);
  }
}

// 经理派活后等到交付/失败/超时，期间同步进度与审批卡；
// 前端轮询也会同步，但 ocDispatchWaiting 标记防止重复唤醒经理。
// 重复派活被拦截时也走这里：只跟随已有会话等结果，不发新 prompt。
async function waitForTaskOutcome(ctx: Ctx, task: TaskRow, server: ServerRow) {
  const db = dbOf(ctx);
  const deadline = Date.now() + Math.max(60, server.timeoutSecs) * 1000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 3000));
    const [fresh] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id));
    if (!fresh || fresh.status === "stopped") {
      await db.update(schema.tasks).set({ ocDispatchWaiting: false }).where(eq(schema.tasks.id, task.id));
      return { ok: false, status: "stopped", message: "任务已被停止。" };
    }
    if (fresh.status === "review" || fresh.status === "failed") {
      await db.update(schema.tasks).set({ ocDispatchWaiting: false }).where(eq(schema.tasks.id, task.id));
      return {
        ok: fresh.status === "review", status: fresh.status,
        message: fresh.status === "review" ? fresh.result.slice(0, 4000) : "OpenCode 执行失败，详情已回写群聊。",
      };
    }
    const outcome = await syncOneTask(ctx, fresh, server, null, { wakeManager: false });
    if (outcome === "review" || outcome === "failed" || outcome === "stopped") {
      const [done] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id));
      await db.update(schema.tasks).set({ ocDispatchWaiting: false }).where(eq(schema.tasks.id, task.id));
      return {
        ok: outcome === "review", status: outcome,
        message: outcome === "review"
          ? (done?.result ?? "").slice(0, 4000)
          : "OpenCode 执行未完成，详情已回写群聊。",
      };
    }
  }
  await db.update(schema.tasks).set({ ocDispatchWaiting: false }).where(eq(schema.tasks.id, task.id));
  return {
    ok: true, status: "running",
    message: `任务还在 OpenCode 会话 ${task.sessionId} 里执行（已等满 ${server.timeoutSecs} 秒）。进度与结果会自动同步回群里，交付后会再次唤醒你评审；也可以用 agentSyncTask 主动查。`,
  };
}

interface PermissionCardData {
  requestId: string; sessionId: string; serverId: number; taskId: number;
  roleId: number | null; roleName: string; action: string;
  resources: string[]; detail: string; decision: string;
  decidedBy?: string; decisionReason?: string;
}


// ---------- 权限决策策略（全自动群：经理决策，服务端红线兜底） ----------
// 群开启自动验收（全自动）后，OpenCode 权限请求由经理决策，不等 用户：
// 明确安全（任务/工作目录内常规操作）服务端策略自动批准一次并记录；
// 明确危险（破坏性命令、密钥、提权、目录外删除、外传）自动拒绝并说明；
// 拿不准的唤醒经理判断，经理经 agentReplyPermission 回复，服务端再校验
// 群开关、请求归属与红线（经理拟批准危险操作会被策略改判拒绝）。
// 关闭自动验收的群保持现状：审批卡由 用户 点。
function permissionPolicy(
  card: PermissionCardData, task: TaskRow, workDirectory: string,
): { verdict: "allow" | "deny" | "uncertain"; reason: string } {
  const text = [card.action, ...card.resources, card.detail].join("\n");
  const lower = text.toLowerCase();
  const taskText = `${task.title}\n${task.description}`;
  // 任务明确授权的路径（工作目录 + 任务说明里写明的绝对路径，如推广到全局技能目录）
  const authorized = [workDirectory, ...(taskText.match(/\/[^\s，。；、'"）)]+/g) ?? [])]
    .map((p) => p.replace(/\/+$/, "")).filter(Boolean);
  const pathsInRequest = text.match(/\/[^\s，。；、'"）)]+/g) ?? [];
  const underAuthorized = (p: string) =>
    authorized.some((a) => p === a || p.startsWith(`${a}/`));

  const denyRules: [RegExp, string][] = [
    [/\brm\s+-[a-z]*[rf][a-z]*[rf]\b|\bmkfs\b|\bdd\s+if=|:\(\)\s*\{|\bshutdown\b|\breboot\b|\bpoweroff\b/,
      "破坏性命令（rm -rf / 格式化 / 关机类）一律拒绝，请换安全做法"],
    [/\bsudo\b|\bchmod\s+777\b|\bchown\s+root\b|\buseradd\b|\busermod\b|\bvisudo\b|\bsystemctl\b|\biptables\b/,
      "提权或改服务器全局配置/权限，一律拒绝"],
    [/id_rsa|\.ssh\/|credentials|\.env\b|passwd|password|secret|api[_-]?key|private[_-]?key/,
      "涉及密钥/凭证/密码的读取或操作，一律拒绝"],
    [/\bcurl\b[^|\n]*(-d\b|--data|--upload|--form|-f\s+\S+=)|\bwget\b[^|\n]*--post|\bnc\s|\bnetcat\b|\bscp\s+\S+@|\brsync\b[^|\n]*@/,
      "疑似向外传数据，一律拒绝；确需联网请说明目标与内容后换安全做法"],
    [/>\s*\/(etc|usr|var|bin|sbin)\/|\btee\s+\/(etc|usr|var)\//,
      "覆盖系统目录文件，一律拒绝"],
  ];
  for (const [pattern, reason] of denyRules) {
    if (pattern.test(lower)) return { verdict: "deny", reason };
  }
  // 删除/移动/覆盖工作目录外文件（任务明确授权路径除外）
  const destructive = /\b(rm|unlink|truncate|mv|cp|chmod|chown)\b|删除|覆盖|写入|write|edit/i.test(text);
  const outsidePaths = pathsInRequest.filter((p) => !underAuthorized(p));
  if (destructive && outsidePaths.length &&
      outsidePaths.some((p) => /^\/(etc|usr|var|root|home|opt|srv)\//.test(p))) {
    return {
      verdict: "deny",
      reason: `删除/覆盖工作目录外文件（${outsidePaths[0]}）且不在任务授权范围内，拒绝`,
    };
  }

  const allPathsAuthorized = pathsInRequest.length > 0 && outsidePaths.length === 0;
  const safeCommand =
    /\b(npm|bun|yarn|pnpm)\s+(run|test|build|install|add|ci)\b/.test(lower) ||
    /\bgit\s+(status|diff|log|show|branch)\b/.test(lower) ||
    /\b(ls|cat|head|tail|grep|find|pwd|which|echo)\b/.test(lower) ||
    /\b(tsc|eslint|prettier|pytest|vitest|jest)\b/.test(lower) ||
    /\b(go|cargo)\s+(test|build|vet)\b/.test(lower) ||
    /\bmkdir\s+-p\b/.test(lower);
  const globalInstall = /\b(npm|bun|yarn|pnpm)\s+(install|add)\s+(-g|--global)\b/.test(lower);
  if (globalInstall) {
    return { verdict: "uncertain", reason: "全局安装依赖影响服务器环境，需经理判断是否任务必需" };
  }
  if (safeCommand && (allPathsAuthorized || pathsInRequest.length === 0)) {
    return { verdict: "allow", reason: "任务范围内的常规操作（构建/测试/查看/目录内文件），批准一次" };
  }
  if (allPathsAuthorized && /\b(read|write|edit|create|modify|读取|写入|编辑|创建|修改)\b/i.test(text)) {
    return { verdict: "allow", reason: "工作目录/任务授权路径内的文件操作，批准一次" };
  }
  if (pathsInRequest.length && allPathsAuthorized) {
    return { verdict: "allow", reason: "操作路径都在工作目录/任务授权范围内，批准一次" };
  }
  return { verdict: "uncertain", reason: "无法仅凭策略确认安全性，需经理结合任务判断" };
}

async function replyPermissionCore(
  ctx: Ctx, msg: typeof schema.messages.$inferSelect, card: PermissionCardData,
  decision: "once" | "always" | "reject",
  decidedBy: "owner" | "manager" | "policy", reason: string,
): Promise<string> {
  const db = dbOf(ctx);
  const [server] = await db.select().from(schema.opencodeServers)
    .where(eq(schema.opencodeServers.id, card.serverId));
  if (!server) throw new Error("对应的 OpenCode 服务器已被删除，无法审批。");
  await ocFetch(server,
    `/api/session/${encodeURIComponent(card.sessionId)}/permission/${encodeURIComponent(card.requestId)}/reply`,
    { method: "POST", body: { decision }, timeoutMs: 30000 });
  const label = decision === "once" ? "已允许一次"
    : decision === "always" ? "已总是允许" : "已拒绝";
  const who = decidedBy === "owner" ? "用户 审批"
    : decidedBy === "manager" ? "经理决策" : "经理策略自动决策";
  card.decision = decision;
  card.decidedBy = decidedBy;
  card.decisionReason = reason.slice(0, 500);
  await db.update(schema.messages).set({
    permissionJson: JSON.stringify(card),
    content: `${msg.content}\n\n${label}（${who}）${reason ? `理由：${reason.slice(0, 300)}` : ""}`,
  }).where(eq(schema.messages.id, msg.id));
  if (card.roleId) {
    await setPresence(ctx, card.roleId, "working",
      decision === "reject" ? "权限被拒绝，调整做法中" : "审批通过，继续执行",
      card.taskId);
  }
  await log(ctx, {
    kind: "task_step", groupId: msg.groupId, taskId: card.taskId,
    roleId: card.roleId, serverId: server.id, status: decision,
    message: `${who}权限（${card.roleName} · ${card.action}）：${label}${reason ? `，理由：${reason.slice(0, 200)}` : ""}`,
  });
  invalidateLive(ctx);
  return label;
}

// 全自动群的一张权限卡：策略明确的直接裁决并记录，拿不准唤醒经理决策。
async function autoDecidePermissionCard(
  ctx: Ctx, msg: typeof schema.messages.$inferSelect, card: PermissionCardData,
  wakeDedupeKey?: string,
): Promise<"approved" | "rejected" | "waiting_manager" | "already"> {
  if (card.decision) return "already";
  const db = dbOf(ctx);
  const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, card.taskId));
  const [group] = await db.select().from(schema.groups).where(eq(schema.groups.id, msg.groupId));
  const [server] = await db.select().from(schema.opencodeServers)
    .where(eq(schema.opencodeServers.id, card.serverId));
  if (!task || !group?.autoAccept) return "already";
  const policy = permissionPolicy(card, task, group.workDirectory || server?.defaultDirectory || "");
  if (policy.verdict === "allow" || policy.verdict === "deny") {
    try {
      await replyPermissionCore(ctx, msg, card,
        policy.verdict === "allow" ? "once" : "reject", "policy", policy.reason);
      return policy.verdict === "allow" ? "approved" : "rejected";
    } catch (e) {
      await log(ctx, {
        kind: "task_step", groupId: msg.groupId, taskId: card.taskId, status: "permission_reply_failed",
        message: `经理策略裁决权限回复 OpenCode 失败，将由自检重试：${e instanceof Error ? e.message : String(e)}`.slice(0, 500),
      });
      return "waiting_manager";
    }
  }
  if (card.roleId) {
    await setPresence(ctx, card.roleId, "waiting_approval",
      `等待经理决策权限：${card.action}`, card.taskId);
  }
  await wakeManagerReliably(ctx, {
    groupId: msg.groupId, taskId: card.taskId, kind: "permission",
    reason: `全自动群权限请求待你决策：${card.roleName} 请求「${card.action}」${card.resources.length ? `（${card.resources.join("、")}）` : ""}，审批卡消息 #${msg.id}。请结合任务判断后调用 agentReplyPermission {messageId:${msg.id}, decision, reason}：任务/工作目录内常规操作批准 once（同类安全重复才 always）；任务明确授权的目录外操作按授权批准；破坏性命令、密钥、提权、目录外删除、外传一律拒绝并说明；拿不准且不可逆的拒绝该次并让角色换安全做法，不要转交 用户。`,
    dedupeKey: wakeDedupeKey ?? `permission-${msg.id}`,
  });
  return "waiting_manager";
}

async function ensurePermissionCards(
  ctx: Ctx, task: TaskRow, server: ServerRow, requests: Record<string, unknown>[],
) {
  const db = dbOf(ctx);
  const existing = await db.select().from(schema.messages)
    .where(and(eq(schema.messages.taskId, task.id), eq(schema.messages.kind, "permission_card")));
  // 只对未决的卡去重：已决的旧卡不能挡住返工时新一轮权限请求
  // （哪怕服务器复用了相同 requestId，也要重新弹卡）。
  const known = new Set(existing.map((m) => {
    try {
      const c = JSON.parse(m.permissionJson) as PermissionCardData;
      return c.decision ? "" : c.requestId;
    } catch { return ""; }
  }));
  const [role] = task.assigneeRoleId
    ? await db.select().from(schema.roles).where(eq(schema.roles.id, task.assigneeRoleId))
    : [];
  const created: { msg: typeof schema.messages.$inferSelect; card: PermissionCardData }[] = [];
  for (const req of requests) {
    const requestId = String(req.id ?? "");
    if (!requestId || known.has(requestId)) continue;
    const action = String(req.action ?? "操作");
    const resources = Array.isArray(req.resources) ? req.resources.map(String) : [];
    const detail = typeof req.message === "string" ? req.message : "";
    const card: PermissionCardData = {
      requestId, sessionId: task.sessionId, serverId: server.id, taskId: task.id,
      roleId: role?.id ?? null, roleName: role?.name ?? "角色",
      action, resources, detail, decision: "",
    };
    const [msg] = await db.insert(schema.messages).values({
      groupId: task.groupId, senderType: "system", senderName: "系统",
      kind: "permission_card", taskId: task.id, roleId: role?.id ?? null,
      content: `${card.roleName} 在 OpenCode 里请求权限：${action}${resources.length ? `\n${resources.join("\n")}` : ""}${detail ? `\n${detail}` : ""}`,
      permissionJson: JSON.stringify(card),
    }).returning();
    if (msg) created.push({ msg, card });
    await log(ctx, {
      kind: "task_step", groupId: task.groupId, taskId: task.id, roleId: role?.id ?? null,
      serverId: server.id, status: "waiting_approval",
      message: `「${task.title}」等待权限审批：${action} ${resources.join(" ")}`.slice(0, 500),
    });
  }
  const [group] = await db.select().from(schema.groups)
    .where(eq(schema.groups.id, task.groupId));
  if (group?.autoAccept && created.length) {
    // 全自动群：权限由经理决策——策略明确的直接裁决，拿不准唤醒经理，
    // 不等 用户 点卡；决策与理由写回审批卡和运行日志。
    for (const { msg, card } of created) {
      await autoDecidePermissionCard(ctx, msg, card);
    }
  } else if (role) {
    const first = requests[0];
    await setPresence(ctx, role.id, "waiting_approval",
      group?.autoAccept
        ? `等待经理决策权限：${String(first?.action ?? "权限请求")}`
        : `等待审批：${String(first?.action ?? "权限请求")}`, task.id);
  }
  invalidateLive(ctx);
}

function assistantTextOf(messages: Record<string, unknown>[], promptAtMs: number): { text: string; tokens: number | null; error: string } {
  let text = "";
  let tokens: number | null = null;
  let error = "";
  for (const m of messages) {
    if (m.type !== "assistant") continue;
    const created = (m.time as Record<string, unknown> | undefined)?.created;
    if (typeof created === "number" && created < promptAtMs - 5000) continue;
    const parts = Array.isArray(m.content) ? m.content : [];
    const texts = parts
      .filter((p): p is Record<string, unknown> => !!p && typeof p === "object")
      .filter((p) => p.type === "text" && typeof p.text === "string")
      .map((p) => String(p.text));
    if (texts.length) text = texts.join("\n");
    if (typeof m.text === "string" && m.text) text = m.text;
    const tk = m.tokens as Record<string, unknown> | undefined;
    if (tk) {
      const sum = ["input", "output", "reasoning"]
        .reduce((s, k) => s + (typeof tk[k] === "number" ? Number(tk[k]) : 0), 0);
      if (sum > 0) tokens = sum;
    }
    const err = m.error as Record<string, unknown> | undefined;
    if (err) error = String(err.message ?? err.name ?? "模型返回错误");
    if (m.finish === "error" && !error) error = "模型执行出错（finish=error）";
  }
  return { text: text.trim(), tokens, error };
}

function progressTextOf(messages: Record<string, unknown>[], promptAtMs: number): string {
  for (const m of messages) {
    if (m.type !== "assistant") continue;
    const created = (m.time as Record<string, unknown> | undefined)?.created;
    if (typeof created === "number" && created < promptAtMs - 5000) continue;
    const parts = Array.isArray(m.content) ? m.content : [];
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i] as Record<string, unknown> | undefined;
      if (!p || typeof p !== "object") continue;
      if (p.type === "tool") {
        const name = String(p.tool ?? p.name ?? "工具");
        const state = (p.state && typeof p.state === "object" ? p.state : {}) as Record<string, unknown>;
        const title = typeof state.title === "string" ? state.title : "";
        return `正在用 ${name}${title ? `：${title}` : ""}`.slice(0, 160);
      }
      if (p.type === "text" && typeof p.text === "string" && p.text.trim()) {
        return p.text.trim().split("\n")[0]!.slice(0, 160);
      }
    }
  }
  return "";
}

async function diffSummaryOf(server: ServerRow, sessionId: string): Promise<string> {
  try {
    const data = await ocFetch(server, `/api/session/${encodeURIComponent(sessionId)}/diff`, { timeoutMs: 30000 });
    const files = unwrapList(data, ["data", "files", "items"]);
    if (!files.length) return "本轮没有文件变更（或 OpenCode 未记录 diff）。";
    const lines = files.slice(0, 30).map((f) => {
      const status = String(f.status ?? "modified");
      const label = status === "added" ? "新增" : status === "deleted" ? "删除" : "修改";
      return `- ${label} ${String(f.file ?? "")}（+${Number(f.additions ?? 0)} / -${Number(f.deletions ?? 0)}）`;
    });
    if (files.length > 30) lines.push(`- ……共 ${files.length} 个文件变更`);
    return lines.join("\n");
  } catch {
    return "文件变更摘要获取失败（diff 接口未返回），请在 OpenCode 会话里查看。";
  }
}

// 同步一个进行中任务的 OpenCode 状态。返回任务新状态（running/review/failed/stopped）。
async function syncOneTask(
  ctx: Ctx, task: TaskRow, server: ServerRow,
  activeIds: Set<string> | null, opts: { wakeManager: boolean },
): Promise<string> {
  const db = dbOf(ctx);
  if (!task.sessionId) return task.status;
  // 防重复完成回写：调用方可能拿着旧行（上一轮返工/已收尾后又被同步），
  // 先核对最新行：状态已不在执行中、或会话/prompt 轮次已换，都不再处理，
  // 避免同一轮完成写两次交付、唤醒两次经理。
  const [latest] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id));
  if (!latest) return task.status;
  if (!["running", "rework"].includes(latest.status)) return latest.status;
  if (latest.sessionId !== task.sessionId ||
      (latest.ocPromptAt?.getTime() ?? 0) !== (task.ocPromptAt?.getTime() ?? 0)) {
    return latest.status;
  }
  task = latest;
  const promptAtMs = task.ocPromptAt?.getTime() ?? task.updatedAt.getTime();
  const [role] = task.assigneeRoleId
    ? await db.select().from(schema.roles).where(eq(schema.roles.id, task.assigneeRoleId))
    : [];

  let permissions: Record<string, unknown>[] = [];
  try {
    const data = await ocFetch(server, `/api/session/${encodeURIComponent(task.sessionId)}/permission`, { timeoutMs: 15000 });
    permissions = unwrapList(data, ["data", "requests", "items"]);
  } catch { /* 权限接口失败不阻塞状态同步 */ }
  if (permissions.length) {
    await ensurePermissionCards(ctx, task, server, permissions);
    return "running";
  }

  let isActive: boolean | null = activeIds ? activeIds.has(task.sessionId) : null;
  if (isActive === null) {
    try {
      const data = await ocFetch(server, "/api/session/active", { timeoutMs: 15000 });
      const map = unwrapObject(data);
      isActive = Object.prototype.hasOwnProperty.call(map, task.sessionId);
    } catch {
      if (role) await setPresence(ctx, role.id, "working", `连接 OpenCode 失败，重试中：${task.title}`, task.id);
      return "running";
    }
  }

  let messages: Record<string, unknown>[] = [];
  try {
    const data = await ocFetch(server,
      `/api/session/${encodeURIComponent(task.sessionId)}/message?limit=30&order=desc`,
      { timeoutMs: 20000 });
    messages = unwrapList(data, ["data", "messages", "items"]);
  } catch { /* 消息拉不到时靠 session outcome 判断 */ }

  if (isActive) {
    const progress = progressTextOf(messages, promptAtMs);
    if (role) {
      await setPresence(ctx, role.id, "working",
        progress ? `${task.title} · ${progress}`.slice(0, 120) : task.title, task.id);
    }
    // 进度消息节流：内容变化且距上条至少 45 秒才发，避免刷屏
    const lastAt = task.ocLastProgressAt?.getTime() ?? 0;
    if (progress && progress !== task.ocLastProgress && Date.now() - lastAt > 45000) {
      await db.update(schema.tasks)
        .set({ ocLastProgress: progress, ocLastProgressAt: new Date() })
        .where(eq(schema.tasks.id, task.id));
      await db.insert(schema.messages).values({
        groupId: task.groupId, senderType: "role", roleId: role?.id ?? null,
        senderName: role?.name ?? "角色", kind: "text", taskId: task.id,
        content: `【进度：${task.title}】${progress}`,
      });
      invalidateLive(ctx);
    }
    return "running";
  }

  // 不在 active 列表：可能刚派活还没启动，也可能已结束。用 idle 消息 / outcome / assistant 回复判定。
  const idle = messages.find((m) => {
    if (m.type !== "idle") return false;
    const created = (m.time as Record<string, unknown> | undefined)?.created;
    return typeof created !== "number" || created >= promptAtMs - 5000;
  });
  let outcome = typeof idle?.outcome === "string" ? idle.outcome : "";
  let sessionTokens: number | null = null;
  if (!outcome) {
    try {
      const sess = unwrapObject(await ocFetch(server, `/api/session/${encodeURIComponent(task.sessionId)}`, { timeoutMs: 15000 }));
      if (typeof sess.outcome === "string") outcome = sess.outcome;
      const tk = sess.tokens as Record<string, unknown> | undefined;
      if (tk) {
        const sum = ["input", "output", "reasoning"]
          .reduce((s, k) => s + (typeof tk[k] === "number" ? Number(tk[k]) : 0), 0);
        if (sum > 0) sessionTokens = sum;
      }
    } catch { /* 会话详情拉不到就等下一轮 */ }
  }
  const assistant = assistantTextOf(messages, promptAtMs);
  const ageMs = Date.now() - promptAtMs;
  if (!outcome && !assistant.text && !assistant.error) {
    if (ageMs < 30000) return "running"; // 刚入队，OpenCode 还没开始
    if (ageMs > Math.max(60, server.timeoutSecs) * 1000) {
      outcome = "failed";
      assistant.error = `超过服务器超时（${server.timeoutSecs} 秒）仍无结果，会话可能卡住。可在任务看板停止后重试。`;
    } else {
      return "running";
    }
  }
  if (!outcome) outcome = assistant.error ? "failed" : "succeeded";

  // 原子抢占收尾：前端轮询与经理等待循环可能同时同步，只让一个写交付消息、
  // 只唤醒一次经理；且必须仍是同一会话同一轮 prompt，旧轮次的同步抢不到。
  const finalStatus = outcome === "succeeded" ? "review" : outcome === "interrupted" ? "stopped" : "failed";
  const claimed = await db.update(schema.tasks)
    .set({ status: finalStatus, updatedAt: new Date() })
    .where(and(
      eq(schema.tasks.id, task.id),
      inArray(schema.tasks.status, ["running", "rework"]),
      eq(schema.tasks.sessionId, task.sessionId),
      ...(task.ocPromptAt ? [eq(schema.tasks.ocPromptAt, task.ocPromptAt)] : []),
    ))
    .returning();
  if (!claimed.length) {
    const [fresh] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id));
    return fresh?.status ?? finalStatus;
  }

  const durationMs = Math.max(0, Date.now() - promptAtMs);
  if (finalStatus === "review") {
    const diff = await diffSummaryOf(server, task.sessionId);
    const result = [
      assistant.text || "（OpenCode 会话已完成，但没有返回文字汇总）",
      `\n【文件变更】\n${diff}`,
    ].join("\n");
    await db.update(schema.tasks).set({ result, diffSummary: diff, updatedAt: new Date() })
      .where(eq(schema.tasks.id, task.id));
    await db.insert(schema.messages).values({
      groupId: task.groupId, senderType: "role", roleId: role?.id ?? null,
      senderName: role?.name ?? "角色", kind: "text", taskId: task.id,
      content: `【任务交付：${task.title}】\n\n${result}`,
    });
    if (role) await setPresence(ctx, role.id, "reviewing", `等待评审：${task.title}`, task.id);
    await log(ctx, {
      kind: "model_call", groupId: task.groupId, taskId: task.id, roleId: role?.id ?? null,
      serverId: server.id, model: role ? modelLabelOf(role) : "", status: "ok", durationMs,
      totalTokens: assistant.tokens ?? sessionTokens,
      message: `「${task.title}」OpenCode 执行完成，待经理评审`,
    });
  } else {
    const reason = finalStatus === "stopped"
      ? "OpenCode 会话已被中断。"
      : (assistant.error || (typeof (idle?.error as Record<string, unknown> | undefined)?.message === "string"
          ? String((idle!.error as Record<string, unknown>).message) : "OpenCode 执行失败，未返回具体原因。"));
    await db.insert(schema.messages).values({
      groupId: task.groupId, senderType: "system", senderName: "系统", kind: "system", taskId: task.id,
      content: `角色「${role?.name ?? ""}」执行「${task.title}」${finalStatus === "stopped" ? "已停止" : "失败"}：${reason.slice(0, 400)}。可在任务看板重试（原会话继续），或换模型后重试。`,
    });
    if (role) await setPresence(ctx, role.id, finalStatus === "stopped" ? "idle" : "error",
      finalStatus === "stopped" ? "任务已被停止" : `执行失败：${task.title}`, task.id);
    await log(ctx, {
      kind: "model_call", groupId: task.groupId, taskId: task.id, roleId: role?.id ?? null,
      serverId: server.id, model: role ? modelLabelOf(role) : "",
      status: finalStatus === "stopped" ? "stopped" : "error", durationMs,
      totalTokens: assistant.tokens ?? sessionTokens,
      message: `「${task.title}」${reason}`.slice(0, 500),
    });
  }
  invalidateLive(ctx);
  // 交付/失败必须可靠唤醒经理评审：唤醒先落发件箱再执行，与经理是否在场解耦。
  // 经理正在派活等待循环里时给 60 秒宽限让他先评审（处理掉就自动取消唤醒），
  // 超时仍待评审则补唤醒——等待标记再也不会把完成唤醒吞掉。
  // opts.wakeManager 只表示调用方是前端轮询；经理自己同步到的交付同样入队兜底。
  void opts;
  if (finalStatus !== "stopped") {
    await wakeManagerReliably(ctx, {
      groupId: task.groupId, taskId: task.id, kind: "completion",
      reason: finalStatus === "review"
        ? `OpenCode 任务 #${task.id}「${task.title}」已交付待评审`
        : `OpenCode 任务 #${task.id}「${task.title}」执行失败`,
      dedupeKey: `rd-task-${task.id}-${promptAtMs}`,
      delayMs: task.ocDispatchWaiting ? WAKE_GRACE_MS : 0,
    });
  }
  return finalStatus;
}

// 前端轮询时节流同步所有进行中任务（每任务至少间隔 6 秒真正请求 OpenCode）
async function syncRunningTasks(ctx: Ctx) {
  try {
    const db = dbOf(ctx);
    const running = await db.select().from(schema.tasks)
      .where(inArray(schema.tasks.status, ["running", "rework"]));
    const due = running.filter((t) =>
      t.sessionId && t.serverId &&
      Date.now() - (t.ocLastSyncAt?.getTime() ?? 0) > 6000);
    const servers = await db.select().from(schema.opencodeServers);
    const activeByServer = new Map<number, Set<string> | null>();
    for (const task of due) {
      const server = servers.find((s) => s.id === task.serverId);
      if (!server) continue;
      // 先占位更新同步时间，并发轮询不会重复打 OpenCode
      await db.update(schema.tasks).set({ ocLastSyncAt: new Date() })
        .where(eq(schema.tasks.id, task.id));
      if (!activeByServer.has(server.id)) {
        try {
          const data = await ocFetch(server, "/api/session/active", { timeoutMs: 8000 });
          activeByServer.set(server.id, new Set(Object.keys(unwrapObject(data))));
        } catch {
          activeByServer.set(server.id, null);
        }
      }
      await syncOneTask(ctx, task, server, activeByServer.get(server.id) ?? null, { wakeManager: true });
    }
    // 卡死自检与到期唤醒：没有进行中任务时也要跑（queued 汇总、待评审交付都靠它推进）
    await healStuckWork(ctx);
  } catch { /* 同步失败不影响页面读取，下一轮轮询再试 */ }
}

async function interruptSession(ctx: Ctx, task: TaskRow): Promise<boolean> {
  if (!task.sessionId || !task.serverId) return false;
  const [server] = await dbOf(ctx).select().from(schema.opencodeServers)
    .where(eq(schema.opencodeServers.id, task.serverId));
  if (!server) return false;
  try {
    await ocFetch(server, `/api/session/${encodeURIComponent(task.sessionId)}/interrupt`, {
      method: "POST", body: {}, timeoutMs: 15000,
    });
    return true;
  } catch {
    return false;
  }
}


// ---------- 经理唤醒发件箱 + 卡死自愈 ----------
// 背景（2026-12-30 项目群卡死）：任务交付后唤醒经理曾被「经理正在派活等待」
// 标记吞掉，经理回合又恰好结束，queued 的评审汇总任务便永远没人推进，
// presence 还停在「等待评审」数小时。现在完成事件与经理在场彻底解耦：
// 唤醒先落发件箱（dedupe_key 唯一，同一轮交付只唤醒一次，新一轮交付
// prompt 时间不同、key 不同，可再次唤醒），再由认领者执行 spawn；
// spawn 失败留待重试，轮询自检还会补唤醒、纠正 presence 并在群里提示。

type WakeRow = typeof schema.managerWakes.$inferSelect;
const WAKE_GRACE_MS = 60 * 1000; // 经理正在等待派活结果时给他的评审宽限
const WAKE_RETRY_MS = 2 * 60 * 1000; // spawn 失败后的重试冷却
const HEAL_SCAN_MS = 60 * 1000; // 自检扫描节流
const HEAL_WAKE_COOLDOWN_MS = 10 * 60 * 1000; // 同一卡死问题补唤醒的冷却桶

function isManagerOwnedTask(task: TaskRow, managerId: number | null): boolean {
  return task.assigneeRoleId != null
    ? task.assigneeRoleId === managerId
    : task.createdBy === "manager";
}

// 经理自有 queued 任务是否已可推进：同群更早创建的任务没有还在
// 排队/执行/待评审的（done/acceptance/failed/stopped 都算已了结，
// 失败的也需要经理善后，所以同样唤醒而不是永远等）。
function managerTaskReady(task: TaskRow, groupTasks: TaskRow[]): boolean {
  const blocking = ["pending_analysis", "decomposed", "queued", "parsing", "running", "rework", "review"];
  return !groupTasks.some((t) => t.id < task.id && blocking.includes(t.status));
}

async function enqueueManagerWake(
  ctx: Ctx,
  args: {
    groupId: number; taskId: number | null;
    kind: WakeRow["kind"]; reason: string; dedupeKey: string;
    delayMs?: number; announce?: string;
  },
): Promise<{ wake: WakeRow | null; inserted: boolean }> {
  const db = dbOf(ctx);
  const now = new Date();
  const insertedRows = await db.insert(schema.managerWakes).values({
    groupId: args.groupId, taskId: args.taskId, kind: args.kind,
    reason: args.reason.slice(0, 500), dedupeKey: args.dedupeKey,
    status: "pending",
    notBeforeAt: args.delayMs ? new Date(now.getTime() + args.delayMs) : null,
    createdAt: now, updatedAt: now,
  }).onConflictDoNothing({ target: schema.managerWakes.dedupeKey }).returning();
  const inserted = insertedRows[0] ?? null;
  if (inserted) {
    if (args.announce) {
      await db.insert(schema.messages).values({
        groupId: args.groupId, senderType: "system", senderName: "系统",
        kind: "system", taskId: args.taskId, content: args.announce,
      });
    }
    await log(ctx, {
      kind: "manager", groupId: args.groupId, taskId: args.taskId, status: "wake_queued",
      message: `经理唤醒已入队（${args.kind}）：${args.reason}`.slice(0, 500),
    });
    invalidateLive(ctx);
    return { wake: inserted, inserted: true };
  }
  const [existing] = await db.select().from(schema.managerWakes)
    .where(eq(schema.managerWakes.dedupeKey, args.dedupeKey));
  return { wake: existing ?? null, inserted: false };
}

// 执行一条发件箱唤醒：原子认领防并发重复 spawn；执行前复核任务状态，
// 经理已自行处理（评审转 acceptance、汇总已开工等）就取消，不重复拉人。
async function processManagerWake(
  ctx: Ctx, wakeId: number,
): Promise<{ ok: boolean; spawned: boolean; deduped: boolean; message: string }> {
  const db = dbOf(ctx);
  const [wake] = await db.select().from(schema.managerWakes)
    .where(eq(schema.managerWakes.id, wakeId));
  if (!wake) return { ok: false, spawned: false, deduped: false, message: "唤醒记录不存在。" };
  if (wake.status === "spawned" || wake.status === "cancelled") {
    return { ok: true, spawned: false, deduped: true, message: "该唤醒已处理，不重复唤醒经理。" };
  }
  const nowMs = Date.now();
  if (wake.notBeforeAt && wake.notBeforeAt.getTime() > nowMs) {
    return { ok: true, spawned: false, deduped: false, message: "唤醒在宽限期内，稍后由轮询执行。" };
  }
  if (wake.status === "failed" && wake.attempts >= 5) {
    return { ok: false, spawned: false, deduped: true, message: "唤醒多次失败，已停止重试，等待自检补唤醒。" };
  }
  if (wake.lastAttemptAt && nowMs - wake.lastAttemptAt.getTime() < WAKE_RETRY_MS &&
      wake.status !== "pending") {
    return { ok: true, spawned: false, deduped: true, message: "唤醒重试冷却中。" };
  }
  // 复核：问题已被经理/用户自行解决就取消唤醒
  if (wake.taskId != null && wake.kind !== "heal") {
    const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, wake.taskId));
    const stillActionable = !!task && (
      wake.kind === "completion"
        ? ["review", "failed"].includes(task.status)
        : wake.kind === "permission"
          ? ["running", "rework", "queued"].includes(task.status)
          : ["queued", "pending_analysis", "decomposed"].includes(task.status)
    );
    if (!stillActionable) {
      await db.update(schema.managerWakes)
        .set({ status: "cancelled", updatedAt: new Date() })
        .where(eq(schema.managerWakes.id, wake.id));
      await log(ctx, {
        kind: "manager", groupId: wake.groupId, taskId: wake.taskId, status: "wake_cancelled",
        message: `经理唤醒已取消（任务已被处理，无需重复唤醒）：${wake.reason}`.slice(0, 500),
      });
      return { ok: true, spawned: false, deduped: true, message: "任务已被处理，唤醒取消。" };
    }
  }
  const claimed = await db.update(schema.managerWakes).set({
    status: "spawning", attempts: wake.attempts + 1,
    lastAttemptAt: new Date(), updatedAt: new Date(),
  }).where(and(
    eq(schema.managerWakes.id, wake.id),
    or(
      inArray(schema.managerWakes.status, ["pending", "failed"]),
      and(
        eq(schema.managerWakes.status, "spawning"),
        lt(schema.managerWakes.lastAttemptAt, new Date(nowMs - 5 * 60 * 1000)),
      ),
    ),
  )).returning();
  if (!claimed.length) {
    return { ok: true, spawned: false, deduped: true, message: "唤醒已被其他轮询认领，不重复唤醒。" };
  }
  // spawn 的 dedupeKey 带尝试次数：同一轮交付的首次唤醒只发生一次（发件箱认领保证），
  // 失败重试或经理回合中途死掉后的补唤醒不会被 spawnTask 的去重吞掉。
  const res = await spawnManager(ctx, wake.groupId, 0, wake.reason,
    `${wake.dedupeKey}-attempt-${wake.attempts + 1}`);
  await db.update(schema.managerWakes).set({
    status: res.ok ? "spawned" : "failed", updatedAt: new Date(),
  }).where(eq(schema.managerWakes.id, wake.id));
  return {
    ok: res.ok, spawned: res.ok, deduped: false,
    message: res.ok ? "已唤醒经理继续处理。" : `唤醒经理失败，将自动重试：${res.error}`,
  };
}

async function wakeManagerReliably(
  ctx: Ctx,
  args: Parameters<typeof enqueueManagerWake>[1],
): Promise<{ ok: boolean; spawned: boolean; deduped: boolean; message: string }> {
  const { wake } = await enqueueManagerWake(ctx, args);
  if (!wake) return { ok: false, spawned: false, deduped: false, message: "唤醒入队失败。" };
  return processManagerWake(ctx, wake.id);
}

// 群里有可推进的经理自有 queued 任务（或未派活的排队任务）时唤醒经理。
// 验收通过、经理评审转 acceptance 后都走这里，依赖链不会断在排队里。
async function wakeForReadyQueuedTasks(
  ctx: Ctx, groupId: number, trigger: string, dedupePrefix: string, delayMs = 0,
): Promise<boolean> {
  const db = dbOf(ctx);
  const manager = await managerRole(ctx);
  const groupTasks = await db.select().from(schema.tasks)
    .where(eq(schema.tasks.groupId, groupId));
  const ready = groupTasks
    .filter((t) => ["queued", "pending_analysis", "decomposed"].includes(t.status))
    .filter((t) => isManagerOwnedTask(t, manager?.id ?? null) && managerTaskReady(t, groupTasks))
    .sort((a, b) => a.id - b.id);
  const first = ready[0];
  if (first) {
    const res = await wakeManagerReliably(ctx, {
      groupId, taskId: first.id, kind: "dependency",
      reason: `${trigger}；经理自有任务 #${first.id}「${first.title}」的前置任务已了结，请立即执行它（汇总/评审等），不要让它继续排队`,
      dedupeKey: `${dedupePrefix}-queued-${first.id}`,
      delayMs,
    });
    return res.spawned;
  }
  // 没有经理自有任务，但还有排队未派活的角色任务且群里没在跑/待评审的：
  // 依赖链断在这里，同样唤醒经理派活，不要等新消息。
  const anyBusy = groupTasks.some((t) =>
    ["running", "rework", "parsing", "review"].includes(t.status));
  if (anyBusy) return false;
  const queued = groupTasks
    .filter((t) => t.status === "queued")
    .sort((a, b) => a.id - b.id)[0];
  if (!queued) return false;
  const res = await wakeManagerReliably(ctx, {
    groupId, taskId: queued.id, kind: "dependency",
    reason: `${trigger}；任务 #${queued.id}「${queued.title}」还在排队未派活，请派给角色执行或在群里说明卡在哪里`,
    dedupeKey: `${dedupePrefix}-queued-${queued.id}`,
    delayMs,
  });
  return res.spawned;
}

function staleMinutesOf(task: TaskRow): number {
  const nowMs = Date.now();
  if (["queued", "pending_analysis", "decomposed", "parsing", "review"].includes(task.status)) {
    const mins = Math.floor((nowMs - task.updatedAt.getTime()) / 60000);
    return mins >= 10 ? mins : 0;
  }
  if (["running", "rework"].includes(task.status)) {
    const lastProgress = Math.max(
      task.ocLastProgressAt?.getTime() ?? 0,
      task.ocPromptAt?.getTime() ?? 0,
      task.updatedAt.getTime(),
    );
    const mins = Math.floor((nowMs - lastProgress) / 60000);
    return mins >= 15 ? mins : 0;
  }
  return 0;
}

// 卡死自检（轮询时节流运行）：补唤醒、纠正 presence、群里明确提示，全部记日志。
async function healStuckWork(ctx: Ctx) {
  const db = dbOf(ctx);
  const nowMs = Date.now();
  // 原子节流：60 秒内只有一个轮询真正扫描
  const scanKey = "heal_last_scan_at";
  const insertedScan = await db.insert(schema.settings)
    .values({ key: scanKey, value: new Date(nowMs).toISOString() })
    .onConflictDoNothing({ target: schema.settings.key }).returning();
  if (!insertedScan.length) {
    const claimed = await db.update(schema.settings)
      .set({ value: new Date(nowMs).toISOString() })
      .where(and(
        eq(schema.settings.key, scanKey),
        lt(schema.settings.value, new Date(nowMs - HEAL_SCAN_MS).toISOString()),
      )).returning();
    if (!claimed.length) {
      // 节流期内仍要执行到期的发件箱唤醒（宽限期/重试到期）
      await processDueWakes(ctx);
      return;
    }
  }

  const [roles, tasks, wakes] = await Promise.all([
    db.select().from(schema.roles),
    db.select().from(schema.tasks),
    db.select().from(schema.managerWakes).orderBy(desc(schema.managerWakes.id)).limit(200),
  ]);
  const manager = roles.find((r) => r.isManager) ?? null;
  const managerActiveRecently = !!manager &&
    ["thinking", "parsing", "meeting", "working", "reviewing"].includes(manager.presenceStatus) &&
    nowMs - manager.updatedAt.getTime() < 5 * 60 * 1000;
  const bucket = Math.floor(nowMs / HEAL_WAKE_COOLDOWN_MS);
  const byGroup = new Map<number, TaskRow[]>();
  for (const t of tasks) {
    const list = byGroup.get(t.groupId) ?? [];
    list.push(t);
    byGroup.set(t.groupId, list);
  }

  // 0) 全自动群权限卡长时间未决：策略可裁决的直接裁决，拿不准补唤醒经理
  //    （10 分钟冷却桶），权限不卡死等 用户。
  {
    const [allGroups, permCards] = await Promise.all([
      db.select().from(schema.groups),
      db.select().from(schema.messages)
        .where(eq(schema.messages.kind, "permission_card"))
        .orderBy(desc(schema.messages.id)).limit(100),
    ]);
    const autoGroupIds = new Set(allGroups.filter((g) => g.autoAccept).map((g) => g.id));
    for (const m of permCards) {
      if (!autoGroupIds.has(m.groupId)) continue;
      if (nowMs - m.createdAt.getTime() < 2 * 60 * 1000) continue;
      try {
        const card = JSON.parse(m.permissionJson) as PermissionCardData;
        if (card.decision) continue;
        await log(ctx, {
          kind: "manager", groupId: m.groupId, taskId: card.taskId, status: "healed",
          message: `自愈：全自动群权限请求「${card.action}」已等待超过 2 分钟，系统已转经理决策`,
        });
        await autoDecidePermissionCard(ctx, m, card, `heal-permission-${m.id}-${bucket}`);
      } catch { /* 单卡损坏跳过 */ }
    }
  }

  // 1) 派活等待标记过期：经理等待回合 presumed 已结束，清除标记，
  //    之后交付完成走立即唤醒，不再被等待标记吞掉。
  for (const t of tasks) {
    if (!t.ocDispatchWaiting) continue;
    const promptAge = nowMs - (t.ocPromptAt?.getTime() ?? t.updatedAt.getTime());
    if (!["running", "rework"].includes(t.status) || promptAge > 20 * 60 * 1000) {
      await db.update(schema.tasks).set({ ocDispatchWaiting: false })
        .where(eq(schema.tasks.id, t.id));
      t.ocDispatchWaiting = false;
      await log(ctx, {
        kind: "manager", groupId: t.groupId, taskId: t.id, status: "healed",
        message: `自愈：任务「${t.title}」的派活等待标记已过期清除，交付后将直接唤醒经理评审`,
      });
    }
  }

  // 2) 有交付待评审/执行失败但经理没在处理：补唤醒（10 分钟冷却桶防刷屏）
  if (!managerActiveRecently) {
    for (const t of tasks) {
      const actionable = t.status === "review" || t.status === "failed";
      if (!actionable) continue;
      const ageMs = nowMs - t.updatedAt.getTime();
      if (ageMs < 3 * 60 * 1000) continue;
      const mins = Math.max(3, Math.floor(ageMs / 60000));
      await wakeManagerReliably(ctx, {
        groupId: t.groupId, taskId: t.id, kind: "completion",
        reason: t.status === "review"
          ? `自检发现 OpenCode 任务 #${t.id}「${t.title}」已交付 ${mins} 分钟仍待评审，请立即评审并推进后续任务`
          : `自检发现任务 #${t.id}「${t.title}」执行失败已 ${mins} 分钟无人善后，请立即处理（重试/换角色/向 用户 说明）`,
        dedupeKey: `heal-completion-${t.id}-${bucket}`,
        announce: `任务「${t.title}」已 ${mins} 分钟无进展（${t.status === "review" ? "交付待评审" : "执行失败待善后"}），系统已自动唤醒经理继续处理。`,
      });
    }
  }

  // 3) 经理自有 queued 任务前置已了结却一直排队：自动推进
  if (!managerActiveRecently) {
    for (const [groupId, groupTasks] of byGroup) {
      const ready = groupTasks
        .filter((t) => ["queued", "pending_analysis", "decomposed"].includes(t.status))
        .filter((t) => isManagerOwnedTask(t, manager?.id ?? null) && managerTaskReady(t, groupTasks))
        .filter((t) => nowMs - t.updatedAt.getTime() > 2 * 60 * 1000)
        .sort((a, b) => a.id - b.id);
      const first = ready[0];
      if (!first) continue;
      const mins = Math.max(2, Math.floor((nowMs - first.updatedAt.getTime()) / 60000));
      await wakeManagerReliably(ctx, {
        groupId, taskId: first.id, kind: "dependency",
        reason: `自检发现经理自有任务 #${first.id}「${first.title}」前置任务已全部了结，却已排队 ${mins} 分钟，请立即执行它`,
        dedupeKey: `heal-dependency-${first.id}-${bucket}`,
        announce: `任务「${first.title}」已排队 ${mins} 分钟无进展（前置任务已完成），系统已自动唤醒经理继续处理。`,
      });
    }
    // 4) 角色排队任务长时间未派活且群里没在跑的：唤醒经理派活/说明
    for (const [groupId, groupTasks] of byGroup) {
      const anyRunning = groupTasks.some((t) => ["running", "rework", "parsing"].includes(t.status));
      if (anyRunning) continue;
      const stuck = groupTasks
        .filter((t) => t.status === "queued" && !isManagerOwnedTask(t, manager?.id ?? null))
        .filter((t) => nowMs - t.updatedAt.getTime() > 15 * 60 * 1000)
        .sort((a, b) => a.id - b.id)[0];
      if (!stuck) continue;
      const mins = Math.floor((nowMs - stuck.updatedAt.getTime()) / 60000);
      await wakeManagerReliably(ctx, {
        groupId, taskId: stuck.id, kind: "heal",
        reason: `自检发现任务 #${stuck.id}「${stuck.title}」已排队 ${mins} 分钟未派活，请派给角色执行或在群里说明卡在哪里`,
        dedupeKey: `heal-queued-${stuck.id}-${bucket}`,
        announce: `任务「${stuck.title}」已 ${mins} 分钟无进展（排队未派活），系统已自动唤醒经理继续处理。`,
      });
    }
  }

  // 5) presence 与任务状态不一致：经理长时间停在等待已了结任务 → 纠正。
  // 评审收尾单独快纠正：评审决定已做完（没有待评审/失败待决策/经理
  // 排队任务）却还停在 reviewing/done 超过 3 分钟，直接回办公室待命；
  // 返工任务还在跑不构成留在评审区的理由（旧逻辑被 anyActive 挡住，
  // 经理会在评审区站到返工结束）。
  const managerReviewish = manager != null &&
    ["reviewing", "done"].includes(manager.presenceStatus);
  if (manager && manager.presenceStatus !== "idle" &&
      nowMs - manager.updatedAt.getTime() >
        (managerReviewish ? 3 * 60 * 1000 : 10 * 60 * 1000)) {
    const current = tasks.find((t) => t.id === manager.currentTaskId);
    const anyActive = tasks.some((t) =>
      ["pending_analysis", "decomposed", "queued", "parsing", "running", "rework", "review"].includes(t.status));
    const currentSettled = !current ||
      ["acceptance", "done", "failed", "stopped"].includes(current.status);
    if (managerReviewish || !anyActive || currentSettled) {
      const hasActionable = tasks.some((t) =>
        t.status === "review" || t.status === "failed" ||
        (["queued", "pending_analysis", "decomposed"].includes(t.status) &&
          isManagerOwnedTask(t, manager.id) &&
          managerTaskReady(t, byGroup.get(t.groupId) ?? [])));
      if (!hasActionable) {
        await setPresence(ctx, manager.id, "idle", "在工位待命");
        await log(ctx, {
          kind: "manager", roleId: manager.id, status: "healed",
          message: `自愈：经理状态长时间停在「${manager.presenceNote || manager.presenceStatus}」与任务状态不一致，已纠正为在工位待命`,
        });
        invalidateLive(ctx);
      }
    }
  }
  // 角色 presence 同理：当前任务已了结且状态久未更新 → 回待命/刚完成
  for (const r of roles) {
    if (r.isManager || r.presenceStatus === "idle") continue;
    if (nowMs - r.updatedAt.getTime() < 10 * 60 * 1000) continue;
    const current = tasks.find((t) => t.id === r.currentTaskId);
    if (current && ["running", "rework", "review", "queued", "parsing"].includes(current.status)) continue;
    const next = current && ["acceptance", "done"].includes(current.status) ? "done" : "idle";
    await setPresence(ctx, r.id, next, next === "done" ? `已验收：${current!.title}` : "在工位待命",
      current?.id ?? null);
    await log(ctx, {
      kind: "manager", roleId: r.id, taskId: current?.id ?? null, status: "healed",
      message: `自愈：角色 ${r.name} 状态长时间停在「${r.presenceNote || r.presenceStatus}」与任务状态不一致，已纠正`,
    });
  }

  await processDueWakes(ctx, wakes);
}

// 执行到期唤醒：宽限期已过、失败重试到期、认领后进程中断的 spawning。
async function processDueWakes(ctx: Ctx, known?: WakeRow[]) {
  const db = dbOf(ctx);
  const nowMs = Date.now();
  const rows = known ?? await db.select().from(schema.managerWakes)
    .where(inArray(schema.managerWakes.status, ["pending", "failed", "spawning"]))
    .orderBy(asc(schema.managerWakes.id)).limit(50);
  let processed = 0;
  for (const w of rows) {
    if (processed >= 5) break;
    if (!["pending", "failed", "spawning"].includes(w.status)) continue;
    if (w.notBeforeAt && w.notBeforeAt.getTime() > nowMs) continue;
    if (w.status === "failed" && w.attempts >= 5) continue;
    if (w.lastAttemptAt && nowMs - w.lastAttemptAt.getTime() < WAKE_RETRY_MS &&
        w.status !== "pending") continue;
    if (w.status === "spawning" && w.lastAttemptAt &&
        nowMs - w.lastAttemptAt.getTime() < 5 * 60 * 1000) continue;
    processed += 1;
    await processManagerWake(ctx, w.id);
  }
}

// ---------- 唤醒研发经理 ----------
async function spawnManager(
  ctx: Ctx, groupId: number, messageId: number, reason: string, dedupeKey?: string,
) {
  const manager = await managerRole(ctx);
  const [wakeGroup] = await dbOf(ctx).select().from(schema.groups)
    .where(eq(schema.groups.id, groupId));
  const autoAccept = wakeGroup?.autoAccept ?? false;
  const autoDispatch = (await getSetting(ctx, "auto_dispatch", "1")) === "1";
  const prompt = [
    `你是 Aegis，研发中心空间（slug: yan-fa-zhong-xin）的研发经理。项目群 #${groupId} 有新情况（消息 #${messageId}，触发原因：${reason}）。`,
    "",
    "请用 artifact.invoke_action 工具调用本空间（slug 填 yan-fa-zhong-xin）的动作来工作，不要只在聊天里回复。可用动作：",
    "- agentGetContext {groupId}：读群目标、群工作目录、成员角色（含服务器/模型绑定与专长）、最近消息、附件特征包、现有任务。先调用它。",
    "- agentSetPresence {status, note, taskId?}：更新你在大厅的状态（thinking/parsing/meeting/reviewing/waiting_approval/working/idle/error）。开始工作先设 thinking，结束设 idle。thinking/meeting 期间本群待命成员会自动到会议区围桌开会（正在执行的成员留在工位），离开这两个状态会议结束、全员回位。reviewing 只在评审进行中用：评审决定做完系统会自动把你切回经理办公室（working），还要评审下一项再重新设 reviewing，不要评审完还停在评审区。",
    "- analyzeAttachment {attachmentId}：附件特征未解析时调用（图片/视频帧由服务端解析）。",
    "- agentPostMessage {groupId, content}：以经理身份在群里发言（先发一句接单与拆解思路）。",
    "- agentCreateTasks {groupId, tasks:[{title, description, assigneeRoleId, priority, idempotencyKey}]}：拆子任务并指派给群内角色；idempotencyKey 用 groupId+需求要点+子任务名拼唯一串，防重复派活。指派给自己的任务 assigneeRoleId 填你的角色 id。任务说明里写清验收标准，角色在 OpenCode 里按它交付。",
    "- agentDispatchRole {taskId, instruction}：把任务派到角色绑定的 OpenCode 服务器会话执行（角色真读代码、改文件、跑命令，工作目录为群工作目录）。它会等到交付/失败才返回，返回值含交付内容与文件变更摘要；任务转待评审。若返回 status=running，说明等满超时还没完，之后用 agentSyncTask 查，交付时系统会再次唤醒你。",
    "- agentSyncTask {taskId}：主动同步一个 OpenCode 任务的最新状态（进度/等待审批/交付/失败）。",
    autoAccept
      ? "- agentUpdateTask {taskId, status, result?}：本群已开启自动验收。评审通过→acceptance（系统会自动转 done 并在群里说明，不等 用户 批准）；你自己完成的汇总任务写 result 并设 acceptance 同样自动收尾。要返工→rework 后再 agentDispatchRole 并在 instruction 写清返工要求（返工在原 OpenCode 会话继续，最多两轮）。"
      : "- agentUpdateTask {taskId, status, result?}：评审后更新状态：通过→acceptance（等 用户 验收）或 done；要返工→rework 后再 agentDispatchRole 并在 instruction 写清返工要求（返工在原 OpenCode 会话继续，上下文保留）；你自己完成的任务直接写 result 并设 acceptance。",
    ...(autoAccept
      ? ["- agentReplyPermission {messageId, decision, reason}：本群全自动，OpenCode 权限请求由你决策（审批卡消息 id 在唤醒原因/群消息里）。任务/工作目录内常规操作批准 once，同类安全重复才 always；任务明确授权的目录外操作按授权批准；破坏性命令、读密钥、提权、目录外删除、数据外传一律 reject 并写清理由；拿不准且不可逆的 reject 该次让角色换安全做法，不要转交 用户。服务端有红线策略兜底，拟批准危险操作会被改判拒绝。"]
      : []),
    "- agentSaveFeature {attachmentId, summary, featureJson}：补充/纠正附件特征卡（如音频转写要点）。",
    "- agentFinish {groupId, summary}：全部完成后发交付汇总并把状态设回 idle（回经理办公室待命）。",
    "",
    "工作要求：",
    "1. 先读上下文和附件特征包；特征包里的不确定项要向 用户 说明，不要当事实分派。",
    autoDispatch
      ? "2. 设置为「解析后自动分派」：拆完任务直接派给角色执行，不必等 用户 确认。"
      : "2. 设置为「确认后分派」：先在群里发拆解方案和拟派角色，等 用户 回复确认后再执行；本次只发方案，不要派活。",
    "3. 角色没绑定 OpenCode（bound=false）、服务器停用或派活报错时，不要假装派活、不要默默自己冒充角色完成：在群里明确说明缺什么（去「OpenCode 服务器」加服务器并测试同步、去「角色管理」绑服务器/模型、给群设工作目录），等 用户 处理；你自己能做的分析/方案可以做，但要标明是经理做的。",
    autoAccept
      ? "4. 本群全自动：OpenCode 权限请求由你决策，不等 用户。明确安全的常规操作系统会按策略自动批准并记录；拿不准的会唤醒你用 agentReplyPermission 决策并写理由，审批卡留记录供 用户 事后查看。拒绝后让角色调整方案继续或明确报失败，不要卡死等 用户；最终汇总里列出被拒绝的权限项。"
      : "4. 执行中 OpenCode 需要跑命令等权限时，群里会弹审批卡由 用户 点「允许一次/总是允许/拒绝」，你不用也不能替他批准；派活等待期间出现审批是正常的，等 用户 处理后任务会继续。",
    autoAccept
      ? "5. 本群自动验收（全自动）：评审每个交付，结合交付文字与文件变更摘要判断；合格转 acceptance，系统自动验收完成并推进排队任务/汇总，不等 用户 批准；不合格返工（最多两轮）。返工耗尽、执行失败或需要 用户 决策时，在群里明确 @用户 说明并停在待处理，不要无限返工、不要假报完成。最后 agentFinish 汇总，汇总里列出被拒绝的权限项（如有）。"
      : "5. 评审每个交付：结合交付文字与文件变更摘要判断，不合格就返工（最多两轮），合格转 acceptance 等 用户 验收；最后 agentFinish 汇总：做了什么、每个角色交付了什么、改了哪些文件、还剩什么、需要 用户 拍板什么。",
    "6. 触发原因是某个 OpenCode 任务已交付/失败时，只处理那个任务的评审或善后，不要重复拆任务、不要重复派同一个任务。",
    "6b. 触发原因是验收通过/前置完成/自检发现排队无进展时，先读上下文确认：经理自有 queued 任务（如评审汇总）前置已了结就立即执行它并 agentFinish 汇总；排队未派活的角色任务就派活；已经处理过的不要重复做。",
    "7. 需求不清楚时，在群里提问并把状态设为 reviewing，不要硬猜着派活。",
    "8. 永远不要在群聊或日志里输出 OpenCode 服务器密码或任何 API Key。",
  ].join("\n");
  const res = await ctx.agent.spawnTask(prompt, {
    dedupeKey: dedupeKey ?? `rd-manager-${groupId}-${messageId}`,
  });
  // 唤醒成功才把经理状态设为思考中；失败不留假忙碌状态，发件箱会重试。
  // 同时记下经理当前群：思考/开会分派期间该群成员全员去会议区。
  if (res.ok && manager) {
    await setManagerActiveGroup(ctx, groupId);
    await setPresence(ctx, manager.id, "thinking", "收到新需求，正在分析");
  }
  await log(ctx, {
    kind: "manager", groupId, roleId: manager?.id ?? null,
    status: res.ok ? "spawned" : "spawn_failed",
    message: res.ok ? `已唤醒研发经理处理（${reason}）`.slice(0, 500) : `唤醒经理失败：${res.error}`,
  });
  invalidateLive(ctx);
  return res;
}

function parsePermissionCard(json: string) {
  try {
    const c = JSON.parse(json) as PermissionCardData;
    return {
      requestId: c.requestId ?? "", roleName: c.roleName ?? "角色",
      action: c.action ?? "", resources: Array.isArray(c.resources) ? c.resources : [],
      detail: c.detail ?? "", decision: c.decision ?? "",
      decidedBy: c.decidedBy ?? "", decisionReason: c.decisionReason ?? "",
    };
  } catch {
    return { requestId: "", roleName: "角色", action: "", resources: [], detail: "", decision: "", decidedBy: "", decisionReason: "" };
  }
}

export const Actions = {
  getBootstrap: defineAction({
    description: "读取研发中心概览：角色、统计、设置（界面外壳与顶部状态栏用）。",
    request: z.object({}),
    response: z.object({
      roles: z.array(roleOut),
      stats: z.object({
        activeTasks: z.number(), reviewTasks: z.number(), idleRoles: z.number(),
        todayTokens: z.number(), groupCount: z.number(), serverCount: z.number(),
      }),
      autoDispatch: z.boolean(),
      isOwner: z.boolean(),
      siteName: z.string(),
      siteLogoVersion: z.number(),
    }),
    async handler(ctx) {
      await ensureSeed(ctx);
      await syncRunningTasks(ctx);
      const db = dbOf(ctx);
      const roles = await roleRows(ctx);
      const tasks = await db.select().from(schema.tasks);
      const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
      const todayLogs = await db.select().from(schema.runLogs)
        .where(gte(schema.runLogs.createdAt, startOfDay));
      const groups = await db.select().from(schema.groups);
      const servers = await db.select().from(schema.opencodeServers);
      return {
        roles,
        stats: {
          activeTasks: tasks.filter((t) => ["running", "queued", "parsing", "pending_analysis", "decomposed", "rework"].includes(t.status)).length,
          reviewTasks: tasks.filter((t) => t.status === "review" || t.status === "acceptance").length,
          // 开会中的待命成员不算空闲（人在会议区，不在工位刷手机）
          idleRoles: roles.filter((r) => r.enabled && r.presenceStatus === "idle" && !r.inMeeting).length,
          todayTokens: todayLogs.reduce((s, l) => s + (l.totalTokens ?? 0), 0),
          groupCount: groups.length,
          serverCount: servers.length,
        },
        autoDispatch: (await getSetting(ctx, "auto_dispatch", "1")) === "1",
        isOwner: isOwner(ctx),
        ...(await siteBranding(ctx).then((b) => ({
          siteName: b.siteName, siteLogoVersion: b.logoVersion,
        }))),
      };
    },
  }),

  getSiteLogo: defineAction({
    description: "读取站点 LOGO 图片地址（按版本号单独取，不进 bootstrap 轮询）；未上传时 url 为 null。",
    request: z.object({}),
    response: z.object({ url: z.string().nullable(), version: z.number() }),
    async handler(ctx) {
      const b = await siteBranding(ctx);
      if (!b.logoBlobKey) return { url: null, version: 0 };
      try {
        return { url: await ctx.blobs.getUrl(b.logoBlobKey), version: b.logoVersion };
      } catch {
        return { url: null, version: b.logoVersion };
      }
    },
  }),

  getHall: defineAction({
    description: "读取办公大厅数据：角色在场状态、统计与最近动态。",
    request: z.object({}),
    response: z.object({
      roles: z.array(roleOut),
      recent: z.array(z.object({
        id: z.number(), text: z.string(), status: z.string(), createdAt: z.string(),
      })),
    }),
    async handler(ctx) {
      await ensureSeed(ctx);
      await syncRunningTasks(ctx);
      const logs = await dbOf(ctx).select().from(schema.runLogs)
        .orderBy(desc(schema.runLogs.id)).limit(12);
      return {
        roles: await roleRows(ctx),
        recent: logs.map((l) => ({
          id: l.id, text: l.message, status: l.status, createdAt: l.createdAt.toISOString(),
        })),
      };
    },
  }),

  // ----- OpenCode 服务器 -----
  listServers: defineAction({
    description: "列出 OpenCode 服务器（密码只回掩码，含已同步的模型列表）。",
    request: z.object({}),
    response: z.object({ servers: z.array(serverOut) }),
    async handler(ctx) {
      await ensureSeed(ctx);
      const rows = await dbOf(ctx).select().from(schema.opencodeServers)
        .orderBy(asc(schema.opencodeServers.id));
      return {
        servers: rows.map((srv) => ({
          id: srv.id, name: srv.name, baseUrl: srv.baseUrl,
          passwordMasked: maskKey(srv.password), hasPassword: !!srv.password,
          defaultDirectory: srv.defaultDirectory, concurrency: srv.concurrency,
          timeoutSecs: srv.timeoutSecs, enabled: srv.enabled, version: srv.version,
          agents: cachedAgents(srv), models: cachedModels(srv),
          lastSyncAt: srv.lastSyncAt ? srv.lastSyncAt.toISOString() : null,
          lastTestStatus: srv.lastTestStatus, lastTestMessage: srv.lastTestMessage,
        })),
      };
    },
  }),

  saveServer: defineAction({
    description: "新增或编辑 OpenCode 服务器；编辑时 password 留空表示不改原密码。默认工作目录保存时到服务器上检查、没有则自动 mkdir -p 创建。http 非本地地址会返回安全提示。",
    request: z.object({
      id: z.number().nullable().default(null),
      name: z.string().trim().min(1, "请填服务器名称").max(60),
      baseUrl: z.string().trim().min(1, "请填服务器地址").max(300),
      password: z.string().max(500).default(""),
      defaultDirectory: z.string().trim().max(500).default(""),
      concurrency: z.number().int().min(1).max(20).default(2),
      timeoutSecs: z.number().int().min(60).max(7200).default(900),
      enabled: z.boolean().default(true),
    }),
    response: z.object({ id: z.number(), warning: z.string() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = dbOf(ctx);
      const baseUrl = args.baseUrl.replace(/\/+$/, "");
      let url: URL;
      try {
        url = new URL(baseUrl);
      } catch {
        throw new Error("服务器地址格式不对，应形如 https://oc.example.com 或 http://1.2.3.4:4096。");
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        throw new Error("服务器地址只支持 http:// 或 https:// 开头。");
      }
      if (url.pathname !== "/" && url.pathname !== "") {
        throw new Error("服务器地址只填到域名/IP 和端口，不要带路径（不要加 /api）。");
      }
      const defaultDirectory = args.defaultDirectory
        ? normalizeWorkDirectory(args.defaultDirectory) : "";
      const host = url.hostname.toLowerCase();
      const isLocal = host === "localhost" || host === "::1" || host.endsWith(".local") ||
        /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host);
      let warning = url.protocol === "http:" && !isLocal
        ? "注意：这是公网 http 地址，密码和代码内容会明文传输。建议给 OpenCode 加 HTTPS 反代或隧道后再填 https 地址，不要把 4096 端口裸奔公网。"
        : "";
      const [old] = args.id
        ? await db.select().from(schema.opencodeServers)
            .where(eq(schema.opencodeServers.id, args.id))
        : [];
      if (args.id && !old) throw new Error("服务器不存在。");
      // 默认工作目录与群目录走同样的检查+创建：目录改了却失败则不保存；
      // 目录没改只是暂时连不上则照常保存并明确提示未能确认。
      if (defaultDirectory && args.enabled) {
        const candidate: ServerRow = {
          ...(old ?? {
            id: 0, version: "", agentsJson: "[]", modelsJson: "[]",
            lastSyncAt: null, lastTestStatus: null, lastTestMessage: "",
            createdAt: new Date(), updatedAt: new Date(),
          }),
          name: args.name, baseUrl,
          password: args.password ? args.password : (old?.password ?? ""),
          defaultDirectory, concurrency: args.concurrency,
          timeoutSecs: args.timeoutSecs, enabled: args.enabled,
        };
        try {
          const ensured = await ensureWorkDirectory(ctx, candidate, defaultDirectory, { logExists: true });
          warning = [warning, ensured.created
            ? `默认工作目录 ${defaultDirectory} 不存在，已在服务器上自动创建。`
            : `默认工作目录 ${defaultDirectory} 已确认在服务器上存在。`,
          ].filter(Boolean).join(" ");
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e);
          if (!old || old.defaultDirectory !== defaultDirectory) {
            throw new Error(oneLine(`默认工作目录未能确认/创建，服务器未保存：${msg}`));
          }
          warning = [warning, `服务器已保存，但默认工作目录 ${defaultDirectory} 未能确认：${msg}`]
            .filter(Boolean).join(" ");
        }
      }
      if (args.id && old) {
        await db.update(schema.opencodeServers).set({
          name: args.name, baseUrl, defaultDirectory,
          password: args.password ? args.password : old.password,
          concurrency: args.concurrency, timeoutSecs: args.timeoutSecs,
          enabled: args.enabled, updatedAt: new Date(),
        }).where(eq(schema.opencodeServers.id, args.id));
        invalidateConfig(ctx);
        return { id: args.id, warning };
      }
      const [row] = await db.insert(schema.opencodeServers).values({
        name: args.name, baseUrl, password: args.password,
        defaultDirectory, concurrency: args.concurrency,
        timeoutSecs: args.timeoutSecs, enabled: args.enabled,
      }).returning();
      if (!row) throw new Error("保存失败。");
      invalidateConfig(ctx);
      return { id: row.id, warning };
    },
  }),

  deleteServer: defineAction({
    description: "删除 OpenCode 服务器；绑定它的角色会变为待绑定（旧直调接口归档数据不受影响）。",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = dbOf(ctx);
      await db.update(schema.roles)
        .set({ serverId: null, agentId: OC_AGENT, modelProviderId: "", modelId: "", modelVariant: "" })
        .where(eq(schema.roles.serverId, args.id));
      await db.delete(schema.opencodeServers).where(eq(schema.opencodeServers.id, args.id));
      invalidateConfig(ctx);
      return { ok: true };
    },
  }),

  revealServerPassword: defineAction({
    description: "仅所有者：取回 OpenCode 服务器密码原文（供界面复制按钮写剪贴板，不展开显示）。",
    request: z.object({ id: z.number() }),
    response: z.object({ password: z.string() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const [srv] = await dbOf(ctx).select().from(schema.opencodeServers)
        .where(eq(schema.opencodeServers.id, args.id));
      if (!srv) throw new Error("服务器不存在。");
      await log(ctx, {
        kind: "key_copy", serverId: srv.id, status: "ok",
        message: `所有者复制了 OpenCode 服务器「${srv.name}」的密码`,
      });
      return { password: srv.password };
    },
  }),

  serverHomeDirectory: defineAction({
    description: "查询一台 OpenCode 服务器进程所属用户的家目录（shell 接口 printf $HOME），供新建群克隆/空目录默认路径 ~/workspace/<项目> 预览展开；查不到明确报错，不猜 /root。",
    request: z.object({ id: z.number() }),
    response: z.object({ home: z.string(), serverName: z.string() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const [server] = await dbOf(ctx).select().from(schema.opencodeServers)
        .where(eq(schema.opencodeServers.id, args.id));
      if (!server) throw new Error("服务器不存在。");
      const home = await queryHomeDirectory(server);
      return { home, serverName: server.name };
    },
  }),

  testServer: defineAction({
    description: "测试 OpenCode 服务器连接并同步版本与模型列表（Basic Auth，用户名 opencode）。",
    request: z.object({ id: z.number() }),
    response: z.object({
      ok: z.boolean(), message: z.string(), latencyMs: z.number(),
      version: z.string(), agentCount: z.number(), modelCount: z.number(),
    }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = dbOf(ctx);
      const [srv] = await db.select().from(schema.opencodeServers)
        .where(eq(schema.opencodeServers.id, args.id));
      if (!srv) throw new Error("服务器不存在。");
      const started = Date.now();
      if (!srv.password) {
        const message = `服务器「${srv.name}」待填写密码：点「编辑」填入 OpenCode 服务器密码（启动时 OPENCODE_SERVER_PASSWORD 设的那个，用户名固定 opencode），保存后再测试连接。`;
        await db.update(schema.opencodeServers)
          .set({ lastTestStatus: "error", lastTestMessage: message, updatedAt: new Date() })
          .where(eq(schema.opencodeServers.id, srv.id));
        invalidateConfig(ctx);
        return { ok: false, message, latencyMs: Date.now() - started, version: srv.version, agentCount: 0, modelCount: 0 };
      }
      try {
        // 默认目录不存在先自动创建，否则同步模型会因目录不存在 404
        let directoryNote = "";
        if (srv.defaultDirectory) {
          const ensured = await ensureWorkDirectory(ctx, srv, srv.defaultDirectory, { logExists: true });
          directoryNote = ensured.created
            ? `默认工作目录 ${ensured.directory} 不存在，已自动创建。`
            : `默认工作目录 ${ensured.directory} 已确认存在。`;
        }
        const { version, agents, models } = await syncServerCatalog(ctx, srv);
        const latencyMs = Date.now() - started;
        const message = `连接正常${version ? `，OpenCode ${version}` : ""}，已同步 ${models.length} 个模型。${directoryNote}现在可以到「角色管理」给角色绑定服务器与模型了。`;
        await log(ctx, {
          kind: "provider_test", serverId: srv.id, status: "ok", durationMs: latencyMs,
          message: `测试 OpenCode 服务器「${srv.name}」：${message}`.slice(0, 500),
        });
        invalidateConfig(ctx);
        return { ok: true, message, latencyMs, version, agentCount: agents.length, modelCount: models.length };
      } catch (e) {
        const latencyMs = Date.now() - started;
        const raw = e instanceof Error ? e.message : String(e);
        const message = raw;
        await db.update(schema.opencodeServers)
          .set({ lastTestStatus: "error", lastTestMessage: message.slice(0, 500), updatedAt: new Date() })
          .where(eq(schema.opencodeServers.id, srv.id));
        await log(ctx, {
          kind: "provider_test", serverId: srv.id, status: "error", durationMs: latencyMs,
          message: `测试 OpenCode 服务器「${srv.name}」失败：${message}`.slice(0, 500),
        });
        invalidateConfig(ctx);
        return { ok: false, message, latencyMs, version: srv.version, agentCount: 0, modelCount: 0 };
      }
    },
  }),

  // ----- 角色 -----
  listRoles: defineAction({
    description: "列出全部角色（含经理与在场状态）。",
    request: z.object({}),
    response: z.object({ roles: z.array(roleOut) }),
    async handler(ctx) {
      await ensureSeed(ctx);
      return { roles: await roleRows(ctx) };
    },
  }),

  saveRole: defineAction({
    description: "新增或编辑角色，绑定 OpenCode 服务器 + 模型（派活固定默认 build；经理角色只能改提示词等，不可改身份）。",
    request: z.object({
      id: z.number().nullable().default(null),
      name: z.string().trim().min(1, "请填角色名称").max(40),
      title: z.string().trim().max(60).default(""),
      color: z.string().regex(/^#[0-9a-fA-F]{6}$/).default("#2f7f6f"),
      // 大厅动物形象：空=新建时随机分配/编辑时保持不变，random=重新随机
      avatarKind: z.enum(["", "random", ...AVATAR_KINDS]).default(""),
      serverId: z.number().nullable().default(null),
      modelProviderId: z.string().trim().max(120).default(""),
      modelId: z.string().trim().max(200).default(""),
      modelVariant: z.string().trim().max(80).default(""),
      systemPrompt: z.string().max(8000).default(""),
      skills: z.string().max(500).default(""),
      enabled: z.boolean().default(true),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = dbOf(ctx);
      if (args.id) {
        const [old] = await db.select().from(schema.roles).where(eq(schema.roles.id, args.id));
        if (!old) throw new Error("角色不存在。");
        let avatarKind = old.avatarKind;
        if (args.avatarKind === "random") {
          const all = await db.select().from(schema.roles);
          avatarKind = pickAvatarKind(
            all.filter((r) => r.id !== old.id).map((r) => r.avatarKind), old.avatarKind);
        } else if (args.avatarKind) {
          avatarKind = args.avatarKind;
        }
        await db.update(schema.roles).set({
          name: old.isManager ? old.name : args.name,
          title: args.title, color: args.color, avatarKind,
          serverId: old.isManager ? null : args.serverId,
          agentId: old.isManager ? "" : OC_AGENT,
          modelProviderId: old.isManager ? "" : args.modelProviderId,
          modelId: old.isManager ? "" : args.modelId,
          modelVariant: old.isManager ? "" : args.modelVariant,
          systemPrompt: args.systemPrompt, skills: args.skills,
          enabled: old.isManager ? true : args.enabled,
          updatedAt: new Date(),
        }).where(eq(schema.roles.id, args.id));
        invalidateConfig(ctx);
        return { id: args.id };
      }
      const existingRoles = await db.select().from(schema.roles);
      const avatarKind = args.avatarKind && args.avatarKind !== "random"
        ? args.avatarKind
        : pickAvatarKind(existingRoles.map((r) => r.avatarKind));
      const [row] = await db.insert(schema.roles).values({
        name: args.name, title: args.title, color: args.color, avatarKind,
        serverId: args.serverId, agentId: OC_AGENT,
        modelProviderId: args.modelProviderId, modelId: args.modelId,
        modelVariant: args.modelVariant,
        systemPrompt: args.systemPrompt, skills: args.skills, enabled: args.enabled,
        presenceNote: "在工位待命",
      }).returning();
      if (!row) throw new Error("保存失败。");
      invalidateConfig(ctx);
      return { id: row.id };
    },
  }),

  deleteRole: defineAction({
    description: "删除角色（研发经理不可删除）；同时移出所有群。",
    request: z.object({ id: z.number() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = dbOf(ctx);
      const [role] = await db.select().from(schema.roles).where(eq(schema.roles.id, args.id));
      if (!role) throw new Error("角色不存在。");
      if (role.isManager) throw new Error("研发经理 Aegis 不能删除。");
      await runBatch(ctx, [
        db.delete(schema.groupMembers).where(eq(schema.groupMembers.roleId, args.id)),
        db.delete(schema.roles).where(eq(schema.roles.id, args.id)),
      ]);
      invalidateConfig(ctx);
      return { ok: true };
    },
  }),

  // ----- 群聊 -----
  listGroups: defineAction({
    description: "列出项目群（含成员、在办任务数与最后一条消息）。",
    request: z.object({}),
    response: z.object({
      groups: z.array(z.object({
        id: z.number(), name: z.string(), goal: z.string(), workDirectory: z.string(), isExample: z.boolean(),
        autoAccept: z.boolean(), pinned: z.boolean(), sortOrder: z.number(),
        memberIds: z.array(z.number()), activeTasks: z.number(),
        lastMessage: z.string(), lastAt: z.string().nullable(),
        // 删群时「同时删除项目目录」选项用：目标服务器与不能删的原因（服务端算好）
        directoryServers: z.array(z.object({ id: z.number(), name: z.string() })),
        directoryDeleteBlockReason: z.string(),
      })),
    }),
    async handler(ctx) {
      await ensureSeed(ctx);
      const db = dbOf(ctx);
      const groups = await db.select().from(schema.groups).orderBy(...groupOrder);
      const members = await db.select().from(schema.groupMembers);
      const tasks = await db.select().from(schema.tasks);
      const out = [];
      for (const g of groups) {
        const [last] = await db.select().from(schema.messages)
          .where(eq(schema.messages.groupId, g.id)).orderBy(desc(schema.messages.id)).limit(1);
        const deletion = await groupDirectoryDeletion(ctx, g);
        out.push({
          id: g.id, name: g.name, goal: g.goal, workDirectory: g.workDirectory, isExample: g.isExample,
          autoAccept: g.autoAccept, pinned: g.pinned, sortOrder: g.sortOrder,
          memberIds: members.filter((m) => m.groupId === g.id).map((m) => m.roleId),
          activeTasks: tasks.filter((t) => t.groupId === g.id && ["running", "queued", "review", "rework", "pending_analysis", "parsing"].includes(t.status)).length,
          lastMessage: last ? `${last.senderName}：${last.content.slice(0, 60)}` : "",
          lastAt: last ? last.createdAt.toISOString() : null,
          directoryServers: deletion.servers.map((srv) => ({ id: srv.id, name: srv.name })),
          directoryDeleteBlockReason: deletion.blockReason,
        });
      }
      return { groups: out };
    },
  }),

  saveGroup: defineAction({
    description: "新建或编辑项目群：成员（经理默认在群内）、OpenCode 工作目录（保存时自动检查/创建）与自动验收开关（开启后全自动：经理评审通过直接完成，OpenCode 权限也由经理决策（红线策略兜底），不等用户介入）。开启时已有待验收任务一并自动验收。新建群可传 cloneRepoUrl/cloneBranch 克隆现成 Git 仓库到工作目录（经成员绑定服务器 shell 接口 git clone，目标已存在非空则中止不覆盖，失败不建群；编辑已有群不支持重新克隆）。",
    request: z.object({
      id: z.number().nullable().default(null),
      name: z.string().trim().min(1, "请填群名称").max(60),
      goal: z.string().max(1000).default(""),
      workDirectory: z.string().trim().max(500).default(""),
      autoAccept: z.boolean().default(false),
      memberIds: z.array(z.number()).max(50).default([]),
      cloneRepoUrl: z.string().trim().max(500).default(""),
      cloneBranch: z.string().trim().max(200).default(""),
    }),
    response: z.object({ id: z.number(), directoryMessage: z.string() }),
    async handler(ctx, args) {
      await ensureSeed(ctx);
      const db = dbOf(ctx);
      // 克隆模式（仅新建群）：先校验仓库地址/分支。目标目录默认
      // ~/workspace/<仓库名>，保存时按每台绑定服务器进程用户的家目录展开
      // （不一定是 root），群里存展开后的绝对路径。编辑已有群不重新克隆。
      const cloning = !!args.cloneRepoUrl;
      let cloneUrl = "";
      let cloneBranch = "";
      let cloneRepoName = "";
      if (cloning) {
        if (args.id) {
          throw new Error("编辑已有群不支持重新克隆（避免覆盖已有代码）。要克隆新仓库请新建群。");
        }
        const validated = validateGitRepoUrl(args.cloneRepoUrl);
        cloneUrl = validated.url;
        cloneRepoName = validated.repoName;
        cloneBranch = validateGitBranch(args.cloneBranch);
      } else if (args.cloneBranch) {
        throw new Error("填了克隆分支但没有仓库地址，请补上仓库地址或清空分支。");
      }
      const rawDirectory = cloning
        ? (args.workDirectory || `~/workspace/${cloneRepoName}`)
        : args.workDirectory;
      const homeSuffix = rawDirectory ? homeRelativeSuffix(rawDirectory) : null;
      if (homeSuffix != null && cloning && homeSuffix.split("/").filter(Boolean).length < 2) {
        throw new Error("克隆目标目录请填到具体项目一层，比如 ~/workspace/my-app。");
      }
      if (homeSuffix != null && !homeSuffix) {
        throw new Error("工作目录不能只填 ~，请填到具体项目一层，比如 ~/workspace/my-app。");
      }
      // 手填绝对路径立即校验；~/… 等查到各服务器家目录后再展开校验
      let workDirectory = homeSuffix != null
        ? rawDirectory
        : cloning
          ? validateDeletableWorkDirectory(rawDirectory, "克隆")
          : rawDirectory ? normalizeWorkDirectory(rawDirectory) : "";
      const manager = await managerRole(ctx);
      const memberIds = [...new Set([...(manager ? [manager.id] : []), ...args.memberIds])];
      const [oldGroup] = args.id
        ? await db.select().from(schema.groups).where(eq(schema.groups.id, args.id))
        : [];
      const boundServers = async (): Promise<ServerRow[]> => {
        const memberRoles = memberIds.length
          ? await db.select().from(schema.roles).where(inArray(schema.roles.id, memberIds))
          : [];
        const serverIds = [...new Set(
          memberRoles.filter((r) => !r.isManager && r.serverId).map((r) => r.serverId!),
        )];
        if (!serverIds.length) return [];
        return (await db.select().from(schema.opencodeServers)
          .where(inArray(schema.opencodeServers.id, serverIds)))
          .filter((srv) => srv.enabled);
      };
      // 每台服务器的目标目录：手填绝对路径各台相同；~/… 各按自己用户家目录展开。
      // 家目录查不到明确报错中止，不猜 /root。
      const directoryPlans = async (
        servers: ServerRow[], verb: string,
      ): Promise<{ srv: ServerRow; directory: string }[]> => {
        if (homeSuffix == null) {
          return servers.map((srv) => ({ srv, directory: workDirectory }));
        }
        const results = await Promise.allSettled(servers.map(async (srv) => {
          const home = await queryHomeDirectory(srv);
          const expanded = `${home}/${homeSuffix}`;
          return {
            srv,
            directory: cloning
              ? validateDeletableWorkDirectory(expanded, "克隆")
              : normalizeWorkDirectory(expanded),
          };
        }));
        const failures = results
          .filter((r): r is PromiseRejectedResult => r.status === "rejected")
          .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)));
        if (failures.length) {
          throw new Error(oneLine(`${verb}失败，群未${args.id ? "保存" : "创建"}：${failures.join("；")}`));
        }
        return results
          .filter((r): r is PromiseFulfilledResult<{ srv: ServerRow; directory: string }> =>
            r.status === "fulfilled")
          .map((r) => r.value);
      };
      // 保存前先到成员角色绑定的每台服务器上确认/创建工作目录：
      // 目录改了却创建失败 → 不保存、明确报错；目录没改只是服务器暂时连不上
      // → 照常保存其他设置，但把「未能确认」明确告诉用户，不假报成功。
      let directoryMessage = "";
      if (cloning) {
        // 克隆到群成员绑定的每台启用服务器；任一台失败中止建群，
        // 已克隆成功的那台保留并在错误信息中说明。先全查冲突再克隆，
        // 目标已存在非空绝不覆盖、不强删。
        const servers = await boundServers();
        if (!servers.length) {
          throw new Error(
            "克隆失败，群未创建：群内还没有绑定 OpenCode 服务器的角色（或绑定的服务器已停用）。" +
            "先拉一个已绑定服务器的角色进群，或改用「新建空目录」。",
          );
        }
        const plans = await directoryPlans(servers, "克隆");
        const stateResults = await Promise.allSettled(
          plans.map(async (plan) => ({ ...plan, state: await cloneTargetState(plan.srv, plan.directory) })),
        );
        const stateProblems: string[] = [];
        for (const r of stateResults) {
          if (r.status === "rejected") {
            stateProblems.push(r.reason instanceof Error ? r.reason.message : String(r.reason));
          } else if (r.value.state === "nonempty") {
            stateProblems.push(
              `服务器「${r.value.srv.name}」上目标目录 ${r.value.directory} 已存在且非空，不覆盖已有代码。请换一个目标目录。`);
          } else if (r.value.state === "file") {
            stateProblems.push(
              `服务器「${r.value.srv.name}」上 ${r.value.directory} 已存在同名文件，无法克隆到这里。请换一个目标目录。`);
          }
        }
        if (stateProblems.length) {
          throw new Error(oneLine(`克隆失败，群未创建：${stateProblems.join("；")}`));
        }
        // 先把 workspace（目标上级目录）建好，没有就自动 mkdir -p 创建
        const mkdirResults = await Promise.allSettled(plans.map(async (plan) => {
          const parent = plan.directory.slice(0, plan.directory.lastIndexOf("/")) || "/";
          const result = await execOcShell(plan.srv, `mkdir -p -- ${shellQuote(parent)}`, {
            fetchOutput: true,
          });
          if (result.status !== "exited" || result.exit !== 0) {
            throw new Error(
              `在服务器「${plan.srv.name}」上创建目录 ${parent} 失败` +
              `（状态 ${result.status}，退出码 ${result.exit ?? "未知"}）` +
              `${result.output ? `：${oneLine(result.output, 200)}` : ""}。`);
          }
          return plan;
        }));
        const mkdirFailures = mkdirResults
          .filter((r): r is PromiseRejectedResult => r.status === "rejected")
          .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)));
        if (mkdirFailures.length) {
          throw new Error(oneLine(`克隆失败，群未创建：${mkdirFailures.join("；")}`));
        }
        const cloneResults = await Promise.allSettled(
          plans.map(async (plan) => {
            await cloneRepoOnServer(ctx, plan.srv, cloneUrl, cloneBranch, plan.directory);
            return plan;
          }),
        );
        const succeeded = cloneResults
          .filter((r): r is PromiseFulfilledResult<{ srv: ServerRow; directory: string }> =>
            r.status === "fulfilled")
          .map((r) => r.value);
        const failures = cloneResults
          .filter((r): r is PromiseRejectedResult => r.status === "rejected")
          .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)));
        if (failures.length) {
          throw new Error(oneLine(
            `克隆失败，群未创建：${failures.join("；")}` +
            (succeeded.length
              ? `已在${succeeded.map((x) => `服务器「${x.srv.name}」的 ${x.directory}`).join("、")}克隆成功并保留，重试前请换目标目录或先处理那份代码。`
              : "改好地址/分支/权限后可直接重试。"),
          ));
        }
        // 群里存展开后的绝对路径（多台家目录不同时以第一台为准，消息里逐台列明）
        workDirectory = plans[0]!.directory;
        const distinctDirs = [...new Set(plans.map((x) => x.directory))];
        directoryMessage =
          `已克隆仓库 ${redactRepoUrl(cloneUrl)}${cloneBranch ? `（分支 ${cloneBranch}）` : ""} 到 ` +
          (distinctDirs.length === 1
            ? `${workDirectory}（服务器：${plans.map((x) => x.srv.name).join("、")}）。`
            : `${plans.map((x) => `服务器「${x.srv.name}」的 ${x.directory}`).join("、")}。群工作目录按第一台保存为 ${workDirectory}。`);
      } else if (workDirectory) {
        const servers = await boundServers();
        if (!servers.length) {
          if (homeSuffix != null) {
            throw new Error(
              `工作目录 ${rawDirectory} 需要按绑定服务器的用户家目录展开，但群内还没有绑定 OpenCode 服务器的角色（或绑定的服务器已停用）。` +
              "先拉一个已绑定服务器的角色进群，或改填绝对路径。群未保存。",
            );
          }
          directoryMessage = `工作目录 ${workDirectory} 已保存，但群内还没有绑定 OpenCode 服务器的角色，未能到服务器上确认/创建；绑定角色后，保存群设置或派活前会自动检查并创建。`;
        } else {
          const plans = await directoryPlans(servers, "保存");
          const results: string[] = [];
          for (const plan of plans) {
            try {
              const ensured = await ensureWorkDirectory(ctx, plan.srv, plan.directory, {
                groupId: args.id ?? undefined, logExists: true,
              });
              results.push(ensured.created
                ? `已在服务器「${plan.srv.name}」上自动创建 ${plan.directory}`
                : `已确认在服务器「${plan.srv.name}」上存在 ${plan.directory}`);
            } catch (e) {
              const msg = e instanceof Error ? e.message : String(e);
              if (!oldGroup || oldGroup.workDirectory !== plan.directory) {
                throw new Error(oneLine(`工作目录未能确认/创建，群设置未保存：${msg}`));
              }
              directoryMessage = `群设置已保存，但工作目录 ${plan.directory} 未能确认：${msg}`;
            }
          }
          workDirectory = plans[0]!.directory;
          if (!directoryMessage && results.length) {
            directoryMessage = `工作目录 ${results.join("；")}。`;
          }
        }
      }
      let groupId = args.id;
      if (groupId) {
        const gid = groupId;
        await runBatch(ctx, [
          db.update(schema.groups)
            .set({ name: args.name, goal: args.goal, workDirectory, autoAccept: args.autoAccept, isExample: false, updatedAt: new Date() })
            .where(eq(schema.groups.id, gid)),
          db.delete(schema.groupMembers).where(eq(schema.groupMembers.groupId, gid)),
          ...memberIds.map((roleId) =>
            db.insert(schema.groupMembers).values({ groupId: gid, roleId })),
        ]);
      } else {
        // 新群默认排在非置顶区最前，方便找到；置顶区不受影响
        const existingGroups = await db.select().from(schema.groups);
        const nonPinnedOrders = existingGroups.filter((g) => !g.pinned).map((g) => g.sortOrder);
        const sortOrder = nonPinnedOrders.length ? Math.min(...nonPinnedOrders) - 1 : 0;
        const [row] = await db.insert(schema.groups)
          .values({ name: args.name, goal: args.goal, workDirectory, autoAccept: args.autoAccept, sortOrder }).returning();
        if (!row) throw new Error("建群失败。");
        groupId = row.id;
        const gid = groupId;
        await runBatch(ctx, [
          db.insert(schema.messages).values({
            groupId: gid, senderType: "system", senderName: "系统", kind: "system",
            content: `群「${args.name}」已创建。在这里发布需求，我（研发经理）会拆任务并安排群内角色。`,
          }),
          ...memberIds.map((roleId) =>
            db.insert(schema.groupMembers).values({ groupId: gid, roleId })),
        ]);
      }
      // 自动验收开关即时生效：开启时已有 acceptance 是经理已评审通过的，
      // 直接自动验收转 done 并在群里说明，再唤醒经理推进排队任务；
      // 关闭后新任务恢复等 用户 批准，已自动验收的不回滚。
      if (args.autoAccept && !(oldGroup?.autoAccept ?? false)) {
        const pendingAccept = await db.select().from(schema.tasks).where(and(
          eq(schema.tasks.groupId, groupId), eq(schema.tasks.status, "acceptance")));
        for (const t of pendingAccept) {
          const doneRows = await db.update(schema.tasks)
            .set({ status: "done", updatedAt: new Date() })
            .where(and(eq(schema.tasks.id, t.id), eq(schema.tasks.status, "acceptance")))
            .returning();
          if (!doneRows.length) continue;
          if (t.assigneeRoleId) {
            await setPresence(ctx, t.assigneeRoleId, "done", `已自动验收：${t.title}`, t.id);
          }
          await db.insert(schema.messages).values({
            groupId, senderType: "system", senderName: "系统", kind: "system", taskId: t.id,
            content: `本群已开启自动验收，任务「${t.title}」经理此前已评审通过，现已自动验收完成，无需 用户 再批准。`,
          });
          await log(ctx, {
            kind: "task_step", groupId, taskId: t.id, status: "auto_accepted",
            message: `开启自动验收，存量待验收任务「${t.title}」已自动验收`,
          });
        }
        // 开启全自动时，存量未决权限卡也转经理决策，不再等 用户 点
        const pendingPerms = await db.select().from(schema.messages).where(and(
          eq(schema.messages.groupId, groupId), eq(schema.messages.kind, "permission_card")));
        let permHandled = 0;
        for (const m of pendingPerms) {
          try {
            const card = JSON.parse(m.permissionJson) as PermissionCardData;
            if (card.decision) continue;
            await autoDecidePermissionCard(ctx, m, card);
            permHandled += 1;
          } catch { /* 单卡损坏不挡保存 */ }
        }
        if (permHandled) {
          directoryMessage = `${directoryMessage ? `${directoryMessage} ` : ""}${permHandled} 个待审批权限已转经理决策。`;
        }
        if (pendingAccept.length) {
          directoryMessage = `${directoryMessage ? `${directoryMessage} ` : ""}已开启自动验收，${pendingAccept.length} 个待验收任务已自动验收。`;
          await wakeForReadyQueuedTasks(ctx, groupId,
            "本群刚开启自动验收且存量待验收任务已收尾",
            `auto-accept-on-${groupId}-${Date.now()}`);
        } else {
          directoryMessage = `${directoryMessage ? `${directoryMessage} ` : ""}已开启自动验收（全自动）：经理评审通过直接完成，OpenCode 权限也由经理决策并留记录，不再等你介入。`;
        }
      } else if (!args.autoAccept && (oldGroup?.autoAccept ?? false)) {
        directoryMessage = `${directoryMessage ? `${directoryMessage} ` : ""}已关闭自动验收：新任务恢复等你批准，已自动验收的不回滚。`;
      }
      invalidateLive(ctx);
      return { id: groupId, directoryMessage };
    },
  }),

  reorderGroups: defineAction({
    description: "保存项目群聊的置顶与拖拽排序：传入全部群按目标顺序排列的 id 与置顶标记，服务端校验无缺漏后统一落库，刷新与换设备都保留。",
    request: z.object({
      items: z.array(z.object({ id: z.number(), pinned: z.boolean() })).max(500),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = dbOf(ctx);
      const all = await db.select().from(schema.groups);
      const wantIds = args.items.map((i) => i.id);
      if (wantIds.length !== all.length || new Set(wantIds).size !== wantIds.length ||
          !all.every((g) => wantIds.includes(g.id))) {
        throw new Error("群列表已变化，排序未保存，请刷新后重试。");
      }
      // 置顶群必须排在非置顶之前，不允许拖进置顶区冒充置顶
      let seenNonPinned = false;
      for (const item of args.items) {
        if (!item.pinned) seenNonPinned = true;
        else if (seenNonPinned) throw new Error("置顶群必须排在最前面，排序未保存。");
      }
      await runBatch(ctx, args.items.map((item, idx) =>
        db.update(schema.groups)
          .set({ pinned: item.pinned, sortOrder: idx, updatedAt: new Date() })
          .where(eq(schema.groups.id, item.id))));
      ctx.invalidateQueries({ queryKeys: [["groups"], ["tasks"]] });
      return { ok: true };
    },
  }),

  deleteGroup: defineAction({
    description: "删除项目群及其消息、任务记录。可选同时删除服务器上的项目工作目录（deleteDirectory=true）：先经群成员绑定的每台启用 OpenCode 服务器 shell 接口 rm -rf 删除群配置的工作目录（路径硬校验：拒系统目录/过浅/含 ..，共用目录不删），全部成功才删群；任一台失败则中止删群并报错，可取消勾选后重试只删群。",
    request: z.object({
      id: z.number(),
      deleteDirectory: z.boolean().default(false),
    }),
    response: z.object({
      ok: z.boolean(), message: z.string(),
      directoryDeleted: z.boolean(), directory: z.string(),
      servers: z.array(z.string()),
    }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = dbOf(ctx);
      const [group] = await db.select().from(schema.groups)
        .where(eq(schema.groups.id, args.id));
      if (!group) throw new Error("群不存在，可能已经删除了。");
      let directoryDeleted = false;
      let directory = "";
      let serverNames: string[] = [];
      if (args.deleteDirectory) {
        // 先删目录、全部成功再删群；失败中止，群保留，用户可取消勾选重试
        const deletion = await groupDirectoryDeletion(ctx, group);
        if (deletion.blockReason) {
          throw new Error(`项目目录未删除，群也未删除：${deletion.blockReason}`);
        }
        directory = deletion.directory;
        serverNames = deletion.servers.map((srv) => srv.name);
        const results = await Promise.allSettled(
          deletion.servers.map((srv) =>
            deleteWorkDirectoryOnServer(ctx, srv, directory, group.id)),
        );
        const failures = results
          .filter((r): r is PromiseRejectedResult => r.status === "rejected")
          .map((r) => (r.reason instanceof Error ? r.reason.message : String(r.reason)));
        if (failures.length) {
          throw new Error(oneLine(
            `项目目录删除失败，群未删除：${failures.join("；")}` +
            "处理好后重试，或取消勾选「同时删除项目目录」只删群。",
          ));
        }
        directoryDeleted = true;
      }
      await runBatch(ctx, [
        db.delete(schema.messages).where(eq(schema.messages.groupId, args.id)),
        db.delete(schema.tasks).where(eq(schema.tasks.groupId, args.id)),
        db.delete(schema.managerWakes).where(eq(schema.managerWakes.groupId, args.id)),
        db.delete(schema.attachments).where(eq(schema.attachments.groupId, args.id)),
        db.delete(schema.groupMembers).where(eq(schema.groupMembers.groupId, args.id)),
        db.delete(schema.groups).where(eq(schema.groups.id, args.id)),
      ]);
      await log(ctx, {
        kind: "system", groupId: args.id, status: "ok",
        message: directoryDeleted
          ? `已删除群「${group.name}」，项目目录 ${directory} 已从服务器（${serverNames.join("、")}）删除`
          : `已删除群「${group.name}」（未删除服务器上的项目目录）`,
      });
      invalidateLive(ctx);
      return {
        ok: true,
        message: directoryDeleted
          ? `群已删除，项目目录已删除：${directory}（服务器：${serverNames.join("、")}）`
          : "群已删除。",
        directoryDeleted, directory, servers: serverNames,
      };
    },
  }),

  getGroup: defineAction({
    description: "读取一个群的成员、消息（含附件与特征卡）和任务。",
    request: z.object({
      groupId: z.number(),
      limit: z.number().int().min(10).max(300).default(120),
    }),
    response: z.object({
      group: z.object({ id: z.number(), name: z.string(), goal: z.string(), workDirectory: z.string(), isExample: z.boolean(), autoAccept: z.boolean() }),
      members: z.array(roleOut),
      messages: z.array(messageOut),
      tasks: z.array(taskOut),
    }),
    async handler(ctx, args) {
      await ensureSeed(ctx);
      await syncRunningTasks(ctx);
      const db = dbOf(ctx);
      const [group] = await db.select().from(schema.groups).where(eq(schema.groups.id, args.groupId));
      if (!group) throw new Error("群不存在。");
      const memberRows = await db.select().from(schema.groupMembers)
        .where(eq(schema.groupMembers.groupId, args.groupId));
      const allRoles = await roleRows(ctx);
      const members = allRoles.filter((r) => memberRows.some((m) => m.roleId === r.id));
      const msgs = await db.select().from(schema.messages)
        .where(eq(schema.messages.groupId, args.groupId))
        .orderBy(desc(schema.messages.id)).limit(args.limit);
      const atts = await db.select().from(schema.attachments)
        .where(eq(schema.attachments.groupId, args.groupId));
      const messages = [];
      for (const m of msgs.reverse()) {
        const att = m.attachmentId ? atts.find((a) => a.id === m.attachmentId) : undefined;
        messages.push({
          id: m.id, groupId: m.groupId, senderType: m.senderType, roleId: m.roleId,
          senderName: m.senderName,
          senderColor: allRoles.find((r) => r.id === m.roleId)?.color ?? "#6f6a5f",
          kind: m.kind, content: m.content, taskId: m.taskId,
          permission: m.kind === "permission_card" ? parsePermissionCard(m.permissionJson) : null,
          attachment: att ? await attachmentView(ctx, att) : null,
          createdAt: m.createdAt.toISOString(),
        });
      }
      const taskList = await db.select().from(schema.tasks)
        .where(eq(schema.tasks.groupId, args.groupId)).orderBy(desc(schema.tasks.id));
      return {
        group: { id: group.id, name: group.name, goal: group.goal, workDirectory: group.workDirectory, isExample: group.isExample, autoAccept: group.autoAccept },
        members, messages, tasks: await taskRows(ctx, taskList),
      };
    },
  }),

  uploadAttachment: defineAction({
    description: "上传图片/视频/音频附件到群，存入空间并解析多媒体特征（同指纹只解析一次）。",
    request: z.object({
      groupId: z.number(),
      filename: z.string().min(1).max(200),
      mime: z.string().min(1).max(100),
      dataBase64: z.string().min(1).max(40_000_000),
      width: z.number().int().nullable().default(null),
      height: z.number().int().nullable().default(null),
      durationSecs: z.number().nullable().default(null),
      analysisImages: z.array(z.object({
        dataBase64: z.string().max(6_000_000), mimeType: z.string(),
      })).max(6).default([]),
      audioPeaks: z.array(z.number()).max(200).default([]),
    }),
    response: z.object({ attachment: attachmentOut }),
    async handler(ctx, args) {
      await ensureSeed(ctx);
      const db = dbOf(ctx);
      const bytes = base64ToBytes(args.dataBase64);
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const fingerprint = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
      const kind = args.mime.startsWith("image/") ? "image"
        : args.mime.startsWith("video/") ? "video"
        : args.mime.startsWith("audio/") ? "audio" : "file";
      const blobKey = `attachments/${fingerprint}-${args.filename.replace(/[^\w.\-]+/g, "_")}`;
      await ctx.blobs.put(blobKey, bytes, { contentType: args.mime });

      const [same] = await db.select().from(schema.attachments)
        .where(eq(schema.attachments.fingerprint, fingerprint))
        .orderBy(desc(schema.attachments.id)).limit(1);
      const reuse = same && (same.featureStatus === "done" || same.featureStatus === "confirmed");

      const [row] = await db.insert(schema.attachments).values({
        groupId: args.groupId, filename: args.filename, mime: args.mime, size: bytes.length,
        blobKey, fingerprint, kind, width: args.width, height: args.height,
        durationSecs: args.durationSecs,
        featureStatus: reuse ? same.featureStatus : "pending",
        featureSummary: reuse ? same.featureSummary : "",
        featureJson: reuse ? same.featureJson : "",
      }).returning();
      if (!row) throw new Error("上传失败。");
      if (!reuse) {
        await analyzeAttachmentCore(ctx, row.id, args.analysisImages, { peaks: args.audioPeaks, note: "" });
      } else {
        const manager = await managerRole(ctx);
        if (manager) {
          await db.insert(schema.messages).values({
            groupId: args.groupId, senderType: "manager", roleId: manager.id, senderName: manager.name,
            kind: "feature_card", attachmentId: row.id, content: row.featureSummary,
          });
        }
      }
      const [fresh] = await db.select().from(schema.attachments).where(eq(schema.attachments.id, row.id));
      invalidateLive(ctx);
      return { attachment: await attachmentView(ctx, fresh ?? row) };
    },
  }),

  analyzeAttachment: defineAction({
    description: "重新解析附件多媒体特征并更新群内特征卡。",
    request: z.object({
      attachmentId: z.number(),
      analysisImages: z.array(z.object({
        dataBase64: z.string().max(6_000_000), mimeType: z.string(),
      })).max(6).default([]),
    }),
    response: z.object({ status: z.string(), summary: z.string() }),
    async handler(ctx, args) {
      const db = dbOf(ctx);
      const [att] = await db.select().from(schema.attachments).where(eq(schema.attachments.id, args.attachmentId));
      if (!att) throw new Error("附件不存在。");
      let images = args.analysisImages;
      if (!images.length && att.kind === "image" && (att.mime === "image/jpeg" || att.mime === "image/png")) {
        try {
          const url = await ctx.blobs.getUrl(att.blobKey);
          const res = await fetch(url);
          const buf = new Uint8Array(await res.arrayBuffer());
          images = [{ dataBase64: bytesToBase64(buf), mimeType: att.mime }];
        } catch { /* 保持空，解析会给出 partial 说明 */ }
      }
      return analyzeAttachmentCore(ctx, att.id, images);
    },
  }),

  confirmFeature: defineAction({
    description: "用户确认或纠正附件特征卡；确认后按设置决定是否唤醒经理分派。",
    request: z.object({
      attachmentId: z.number(),
      summary: z.string().max(4000).default(""),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = dbOf(ctx);
      const [att] = await db.select().from(schema.attachments).where(eq(schema.attachments.id, args.attachmentId));
      if (!att) throw new Error("附件不存在。");
      const summary = args.summary.trim() || att.featureSummary;
      await db.update(schema.attachments)
        .set({ featureStatus: "confirmed", featureSummary: summary })
        .where(eq(schema.attachments.id, att.id));
      await db.update(schema.messages).set({ content: summary })
        .where(and(eq(schema.messages.attachmentId, att.id), eq(schema.messages.kind, "feature_card")));
      invalidateLive(ctx);
      return { ok: true };
    },
  }),

  postMessage: defineAction({
    description: "用户在群里发布需求（可带已上传附件），并唤醒研发经理拆任务分派。",
    request: z.object({
      groupId: z.number(),
      content: z.string().max(8000).default(""),
      attachmentIds: z.array(z.number()).max(10).default([]),
      triggerManager: z.boolean().default(true),
    }),
    response: z.object({
      messageId: z.number(), managerSpawned: z.boolean(), spawnError: z.string().nullable(),
    }),
    async handler(ctx, args) {
      await ensureSeed(ctx);
      if (!args.content.trim() && !args.attachmentIds.length) {
        throw new Error("写点需求内容，或带上附件再发送。");
      }
      const db = dbOf(ctx);
      const [msg] = await db.insert(schema.messages).values({
        groupId: args.groupId, senderType: "user", senderName: "用户", kind: "text",
        content: args.content.trim(),
        attachmentId: args.attachmentIds[0] ?? null,
      }).returning();
      if (!msg) throw new Error("发送失败。");
      for (const attId of args.attachmentIds) {
        await db.update(schema.attachments).set({ messageId: msg.id })
          .where(eq(schema.attachments.id, attId));
      }
      // 其余附件各发一条消息承载预览
      for (const attId of args.attachmentIds.slice(1)) {
        await db.insert(schema.messages).values({
          groupId: args.groupId, senderType: "user", senderName: "用户", kind: "text",
          content: "", attachmentId: attId,
        });
      }
      invalidateLive(ctx);
      if (!args.triggerManager) return { messageId: msg.id, managerSpawned: false, spawnError: null };
      const res = await spawnManager(ctx, args.groupId, msg.id, "用户发布需求");
      return {
        messageId: msg.id,
        managerSpawned: res.ok,
        spawnError: res.ok ? null : res.error,
      };
    },
  }),

  // ----- 任务 -----
  listTasks: defineAction({
    description: "分页列出任务（按群聊/状态分组/标题关键词筛选），供任务管理表格使用；同时返回各群任务数与状态计数。",
    request: z.object({
      groupId: z.number().nullable().default(null),
      statusGroup: z.enum(["all", "pending", "running", "review", "done", "abnormal"]).default("all"),
      keyword: z.string().trim().max(100).default(""),
      page: z.number().int().min(1).max(100000).default(1),
      pageSize: z.number().int().min(5).max(100).default(20),
    }),
    response: z.object({
      tasks: z.array(taskListOut),
      total: z.number(), page: z.number(), pageSize: z.number(), totalPages: z.number(),
      groups: z.array(z.object({
        id: z.number(), name: z.string(), total: z.number(), active: z.number(),
      })),
      statusCounts: z.object({
        all: z.number(), pending: z.number(), running: z.number(),
        review: z.number(), done: z.number(), abnormal: z.number(),
      }),
    }),
    async handler(ctx, args) {
      await ensureSeed(ctx);
      await syncRunningTasks(ctx);
      const db = dbOf(ctx);
      const conditions = [];
      if (args.groupId) conditions.push(eq(schema.tasks.groupId, args.groupId));
      if (args.statusGroup !== "all") {
        conditions.push(inArray(schema.tasks.status, [...TASK_STATUS_GROUPS[args.statusGroup]]));
      }
      if (args.keyword) {
        const pattern = `%${args.keyword.replace(/[%_\\]/g, "\\$&")}%`;
        conditions.push(sql`${schema.tasks.title} LIKE ${pattern} ESCAPE '\\'`);
      }
      const where = conditions.length ? and(...conditions) : undefined;
      const [totalRow] = await db.select({ n: count() }).from(schema.tasks).where(where);
      const total = totalRow?.n ?? 0;
      const totalPages = Math.max(1, Math.ceil(total / args.pageSize));
      const page = Math.min(args.page, totalPages);
      const rows = await db.select().from(schema.tasks).where(where)
        .orderBy(desc(schema.tasks.updatedAt), desc(schema.tasks.id))
        .limit(args.pageSize).offset((page - 1) * args.pageSize);
      const [roles, groups, agg] = await Promise.all([
        db.select().from(schema.roles),
        db.select().from(schema.groups).orderBy(...groupOrder),
        db.select({
          groupId: schema.tasks.groupId, status: schema.tasks.status, n: count(),
        }).from(schema.tasks).groupBy(schema.tasks.groupId, schema.tasks.status),
      ]);
      const activeStatuses = new Set<string>([
        ...TASK_STATUS_GROUPS.pending, ...TASK_STATUS_GROUPS.running, ...TASK_STATUS_GROUPS.review,
      ]);
      const groupStats = groups.map((g) => {
        const mine = agg.filter((a) => a.groupId === g.id);
        return {
          id: g.id, name: g.name,
          total: mine.reduce((s, a) => s + a.n, 0),
          active: mine.filter((a) => activeStatuses.has(a.status)).reduce((s, a) => s + a.n, 0),
        };
      });
      // 状态计数跟随当前选中的群（选全部群时统计全部），不跟随状态/关键词筛选
      const scoped = args.groupId ? agg.filter((a) => a.groupId === args.groupId) : agg;
      const countGroup = (statuses: readonly string[]) =>
        scoped.filter((a) => statuses.includes(a.status)).reduce((s, a) => s + a.n, 0);
      return {
        tasks: rows.map((t) => ({
          id: t.id, groupId: t.groupId,
          groupName: groups.find((g) => g.id === t.groupId)?.name ?? "",
          title: t.title,
          assigneeName: roles.find((r) => r.id === t.assigneeRoleId)?.name ?? null,
          status: t.status, priority: t.priority,
          hasResult: t.result.trim().length > 0,
          createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
          staleMinutes: staleMinutesOf(t),
        })),
        total, page, pageSize: args.pageSize, totalPages,
        groups: groupStats,
        statusCounts: {
          all: scoped.reduce((s, a) => s + a.n, 0),
          pending: countGroup(TASK_STATUS_GROUPS.pending),
          running: countGroup(TASK_STATUS_GROUPS.running),
          review: countGroup(TASK_STATUS_GROUPS.review),
          done: countGroup(TASK_STATUS_GROUPS.done),
          abnormal: countGroup(TASK_STATUS_GROUPS.abnormal),
        },
      };
    },
  }),

  getTaskDetail: defineAction({
    description: "取单个任务的完整详情（说明、交付内容、OpenCode 会话与 diff 摘要），供任务表格的详情弹窗使用。",
    request: z.object({ id: z.number() }),
    response: z.object({ task: taskOut }),
    async handler(ctx, args) {
      const [row] = await dbOf(ctx).select().from(schema.tasks)
        .where(eq(schema.tasks.id, args.id));
      if (!row) throw new Error("任务不存在，可能已被删除。");
      const [task] = await taskRows(ctx, [row]);
      if (!task) throw new Error("任务不存在，可能已被删除。");
      return { task };
    },
  }),

  createTask: defineAction({
    description: "手动新建任务并指派角色。",
    request: z.object({
      groupId: z.number(),
      title: z.string().trim().min(1, "请填任务标题").max(200),
      description: z.string().max(4000).default(""),
      assigneeRoleId: z.number().nullable().default(null),
      priority: z.number().int().min(1).max(3).default(2),
    }),
    response: z.object({ id: z.number() }),
    async handler(ctx, args) {
      const [row] = await dbOf(ctx).insert(schema.tasks).values({
        groupId: args.groupId, title: args.title, description: args.description,
        assigneeRoleId: args.assigneeRoleId, priority: args.priority, status: "queued",
        idempotencyKey: `manual-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        createdBy: "user",
      }).returning();
      if (!row) throw new Error("创建失败。");
      invalidateLive(ctx);
      return { id: row.id };
    },
  }),

  updateTask: defineAction({
    description: "用户操作任务：批准验收、停止（中断 OpenCode 会话）、重试（原会话继续执行）、删除。",
    request: z.object({
      taskId: z.number(),
      action: z.enum(["approve", "stop", "retry", "delete"]),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      const db = dbOf(ctx);
      const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, args.taskId));
      if (!task) throw new Error("任务不存在。");
      if (args.action === "delete") {
        if (task.status === "running" || task.status === "rework") await interruptSession(ctx, task);
        await db.update(schema.managerWakes).set({ status: "cancelled", updatedAt: new Date() })
          .where(and(eq(schema.managerWakes.taskId, task.id),
            inArray(schema.managerWakes.status, ["pending", "failed", "spawning"])));
        await db.delete(schema.tasks).where(eq(schema.tasks.id, task.id));
        invalidateLive(ctx);
        return { ok: true, message: "任务已删除。" };
      }
      if (args.action === "approve") {
        // 条件更新防重复点击：只有待评审/待验收能批准，已验收的不重复发消息/唤醒
        const approved = await db.update(schema.tasks).set({ status: "done", updatedAt: new Date() })
          .where(and(eq(schema.tasks.id, task.id),
            inArray(schema.tasks.status, ["review", "acceptance"])))
          .returning();
        if (!approved.length) {
          const [fresh] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id));
          return {
            ok: fresh?.status === "done",
            message: fresh?.status === "done" ? "这个任务已经验收过了。" : `任务当前状态为 ${fresh?.status ?? task.status}，不能批准验收。`,
          };
        }
        if (task.assigneeRoleId) await setPresence(ctx, task.assigneeRoleId, "done", `已验收：${task.title}`);
        // 经理若在评审区等这次验收，验收后回经理办公室（后续汇总唤醒会再拉起）
        await managerBackToOffice(ctx, "在工位待命", null, "idle");
        await db.insert(schema.messages).values({
          groupId: task.groupId, senderType: "system", senderName: "系统", kind: "system", taskId: task.id,
          content: `任务「${task.title}」已通过验收。`,
        });
        invalidateLive(ctx);
        // 验收后若群里还有 queued 的经理自有任务（如评审汇总）或未派活的
        // 依赖链，立即唤醒经理继续，不要等新消息才发现卡死。
        const woke = await wakeForReadyQueuedTasks(ctx, task.groupId,
          `用户 已验收任务 #${task.id}「${task.title}」`,
          `approve-${task.id}-${task.updatedAt.getTime()}`);
        return {
          ok: true,
          message: woke ? "已验收通过，并已唤醒经理继续后续任务。" : "已验收通过。",
        };
      }
      if (args.action === "stop") {
        const interrupted = await interruptSession(ctx, task);
        await db.update(schema.managerWakes).set({ status: "cancelled", updatedAt: new Date() })
          .where(and(eq(schema.managerWakes.taskId, task.id),
            inArray(schema.managerWakes.status, ["pending", "failed", "spawning"])));
        await db.update(schema.tasks)
          .set({ status: "stopped", ocDispatchWaiting: false, ocDispatchClaimId: "", ocDispatchClaimAt: null, updatedAt: new Date() })
          .where(eq(schema.tasks.id, task.id));
        if (task.assigneeRoleId) await setPresence(ctx, task.assigneeRoleId, "idle", "任务已被停止");
        await db.insert(schema.messages).values({
          groupId: task.groupId, senderType: "system", senderName: "系统", kind: "system", taskId: task.id,
          content: `任务「${task.title}」已被 用户 停止${task.sessionId ? (interrupted ? "，OpenCode 会话已中断。" : "（OpenCode 会话中断请求未确认，任务状态已停止，不会再同步结果）。") : "。"}`,
        });
        await log(ctx, {
          kind: "task_step", groupId: task.groupId, taskId: task.id, serverId: task.serverId,
          status: "stopped", message: `用户停止了任务「${task.title}」${interrupted ? "，已中断 OpenCode 会话" : ""}`,
        });
        invalidateLive(ctx);
        return { ok: true, message: interrupted || !task.sessionId ? "任务已停止，OpenCode 会话已中断。" : "任务已停止，但 OpenCode 中断请求未确认，请到服务器上确认会话状态。" };
      }
      // retry：只允许从失败/已停止重试，条件更新防重复点击把执行中任务打回排队再派一次
      const retried = await db.update(schema.tasks).set({ status: "queued", updatedAt: new Date() })
        .where(and(eq(schema.tasks.id, task.id), inArray(schema.tasks.status, ["failed", "stopped"])))
        .returning();
      if (!retried.length) {
        const [fresh] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id));
        await log(ctx, {
          kind: "task_step", groupId: task.groupId, taskId: task.id,
          roleId: task.assigneeRoleId, serverId: task.serverId, status: "deduped",
          message: `重复重试被拦截（任务「${task.title}」当前状态 ${fresh?.status ?? task.status}${fresh?.sessionId ? `，复用会话 ${fresh.sessionId}` : ""}，未重复派活）`,
        });
        return {
          ok: true,
          message: fresh?.status === "running"
            ? "任务已在 OpenCode 执行中（重复重试已拦截），进度会自动同步回群里。"
            : `任务当前状态为 ${fresh?.status ?? task.status}，不需要重试。`,
        };
      }
      const [role] = task.assigneeRoleId
        ? await db.select().from(schema.roles).where(eq(schema.roles.id, task.assigneeRoleId))
        : [];
      invalidateLive(ctx);
      if (role && !role.isManager) {
        const res = await dispatchRoleTask(ctx, task.id,
          "用户要求重试，请重新完成这个任务（结合之前的上下文，修正上次失败/未完成之处）。",
          { wait: false });
        return { ok: res.ok, message: res.ok ? "已在 OpenCode 重新执行，进度会自动同步回群里。" : res.message };
      }
      const res = await spawnManager(ctx, task.groupId, 0, `用户重试任务「${task.title}」`);
      return { ok: res.ok, message: res.ok ? "已唤醒经理重新处理。" : `唤醒经理失败：${res.error}` };
    },
  }),

  stopGroupWork: defineAction({
    description: "停止一个群里所有进行中的任务，并中断对应的 OpenCode 会话（群聊里的显眼停止按钮）。",
    request: z.object({ groupId: z.number() }),
    response: z.object({ stopped: z.number() }),
    async handler(ctx, args) {
      const db = dbOf(ctx);
      const active = await db.select().from(schema.tasks).where(and(
        eq(schema.tasks.groupId, args.groupId),
        inArray(schema.tasks.status, ["running", "queued", "parsing", "pending_analysis", "rework"]),
      ));
      for (const t of active) {
        await interruptSession(ctx, t);
        await db.update(schema.tasks)
          .set({ status: "stopped", ocDispatchWaiting: false, ocDispatchClaimId: "", ocDispatchClaimAt: null, updatedAt: new Date() })
          .where(eq(schema.tasks.id, t.id));
        if (t.assigneeRoleId) await setPresence(ctx, t.assigneeRoleId, "idle", "工作已被停止");
      }
      await db.update(schema.managerWakes).set({ status: "cancelled", updatedAt: new Date() })
        .where(and(eq(schema.managerWakes.groupId, args.groupId),
          inArray(schema.managerWakes.status, ["pending", "failed", "spawning"])));
      const manager = await managerRole(ctx);
      if (manager) await setPresence(ctx, manager.id, "idle", "工作已被 用户 停止");
      await db.insert(schema.messages).values({
        groupId: args.groupId, senderType: "system", senderName: "系统", kind: "system",
        content: `用户 停止了本群进行中的工作（${active.length} 个任务），对应的 OpenCode 会话已中断。`,
      });
      invalidateLive(ctx);
      return { stopped: active.length };
    },
  }),

  replyPermission: defineAction({
    description: "仅所有者：审批 OpenCode 权限请求（允许一次 / 总是允许 / 拒绝），结果回写群聊审批卡。全自动群的权限由经理决策，无需 用户 点。",
    request: z.object({
      messageId: z.number(),
      decision: z.enum(["once", "always", "reject"]),
    }),
    response: z.object({ ok: z.boolean(), message: z.string() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = dbOf(ctx);
      const [msg] = await db.select().from(schema.messages).where(eq(schema.messages.id, args.messageId));
      if (!msg || msg.kind !== "permission_card") throw new Error("审批卡不存在。");
      let card: PermissionCardData;
      try { card = JSON.parse(msg.permissionJson) as PermissionCardData; }
      catch { throw new Error("审批卡数据损坏，无法审批。"); }
      if (card.decision) {
        return { ok: true, message: "这个权限请求已经处理过了。" };
      }
      const label = await replyPermissionCore(ctx, msg, card, args.decision, "owner", "");
      // 经理若在评审区等这次审批，批完回经理办公室待命
      await managerBackToOffice(ctx, "在工位待命", null, "idle");
      return { ok: true, message: `${label}，${card.roleName} 会继续执行。` };
    },
  }),

  agentReplyPermission: defineAction({
    description: "经理专用：全自动（自动验收）群里决策 OpenCode 权限请求并写理由。服务端校验群开关与请求归属，红线策略会把拟批准的危险操作改判拒绝；未开启自动验收的群经理无权代批。",
    request: z.object({
      messageId: z.number(),
      decision: z.enum(["once", "always", "reject"]),
      reason: z.string().trim().min(1).max(500),
    }),
    response: z.object({ ok: z.boolean(), decision: z.string(), message: z.string() }),
    async handler(ctx, args) {
      const db = dbOf(ctx);
      const [msg] = await db.select().from(schema.messages).where(eq(schema.messages.id, args.messageId));
      if (!msg || msg.kind !== "permission_card") throw new Error("审批卡不存在。");
      const [group] = await db.select().from(schema.groups).where(eq(schema.groups.id, msg.groupId));
      if (!group?.autoAccept) {
        throw new Error("本群未开启自动验收，权限审批须由 用户 决策，经理无权代批。");
      }
      let card: PermissionCardData;
      try { card = JSON.parse(msg.permissionJson) as PermissionCardData; }
      catch { throw new Error("审批卡数据损坏，无法审批。"); }
      const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, card.taskId));
      if (!task || task.groupId !== msg.groupId) {
        throw new Error("权限请求与群/任务归属不一致，拒绝越权决策。");
      }
      if (card.decision) {
        return { ok: true, decision: card.decision, message: "这个权限请求已经处理过了。" };
      }
      const [server] = await db.select().from(schema.opencodeServers)
        .where(eq(schema.opencodeServers.id, card.serverId));
      const policy = permissionPolicy(card, task, group.workDirectory || server?.defaultDirectory || "");
      let decision: "once" | "always" | "reject" = args.decision;
      let reason = args.reason;
      if (policy.verdict === "deny" && decision !== "reject") {
        decision = "reject";
        reason = `服务端红线策略拒绝：${policy.reason}（经理原拟${args.decision === "always" ? "总是允许" : "允许一次"}：${args.reason}）`;
      } else if (decision === "always" && policy.verdict !== "allow") {
        decision = "once";
        reason = `${args.reason}（策略未确认可长期放行，降为允许一次）`;
      }
      const label = await replyPermissionCore(ctx, msg, card, decision, "manager", reason);
      await managerBackToOffice(ctx, "权限已决策，回经理办公室处理后续", card.taskId);
      return {
        ok: true, decision,
        message: `${label}（经理决策）。${decision === "reject" ? "请让角色调整方案继续或明确报失败，最终汇总列出被拒项。" : `${card.roleName} 会继续执行。`}`,
      };
    },
  }),

  // ----- 日志与设置 -----
  listLogs: defineAction({
    description: "列出运行日志（OpenCode 执行、任务步骤、经理调度、密码复制审计；不含密码与密钥）。",
    request: z.object({
      kind: z.string().nullable().default(null),
      limit: z.number().int().min(10).max(300).default(100),
    }),
    response: z.object({ logs: z.array(logOut) }),
    async handler(ctx, args) {
      await ensureSeed(ctx);
      const db = dbOf(ctx);
      const rows = args.kind
        ? await db.select().from(schema.runLogs)
            .where(eq(schema.runLogs.kind, args.kind as typeof schema.runLogs.$inferSelect["kind"]))
            .orderBy(desc(schema.runLogs.id)).limit(args.limit)
        : await db.select().from(schema.runLogs).orderBy(desc(schema.runLogs.id)).limit(args.limit);
      const roles = await db.select().from(schema.roles);
      const servers = await db.select().from(schema.opencodeServers);
      const legacyProviders = await db.select().from(schema.providers);
      return {
        logs: rows.map((l) => ({
          id: l.id, kind: l.kind, groupId: l.groupId, taskId: l.taskId,
          roleName: roles.find((r) => r.id === l.roleId)?.name ?? null,
          serverName: servers.find((srv) => srv.id === l.serverId)?.name
            ?? legacyProviders.find((p) => p.id === l.providerId)?.name ?? null,
          model: l.model, status: l.status, durationMs: l.durationMs,
          totalTokens: l.totalTokens, promptTokens: l.promptTokens,
          completionTokens: l.completionTokens, message: l.message,
          createdAt: l.createdAt.toISOString(),
        })),
      };
    },
  }),

  saveSettings: defineAction({
    description: "保存系统设置：解析后自动分派 / 确认后分派。",
    request: z.object({ autoDispatch: z.boolean() }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      const db = dbOf(ctx);
      const value = args.autoDispatch ? "1" : "0";
      const [old] = await db.select().from(schema.settings).where(eq(schema.settings.key, "auto_dispatch"));
      if (old) await db.update(schema.settings).set({ value }).where(eq(schema.settings.key, "auto_dispatch"));
      else await db.insert(schema.settings).values({ key: "auto_dispatch", value });
      ctx.invalidateQueries({ queryKeys: [["bootstrap"]] });
      return { ok: true };
    },
  }),

  saveSiteName: defineAction({
    description: "保存网站名称（系统设置「站点外观」）：侧边栏、顶部状态栏与浏览器标签标题同步更新。",
    request: z.object({ siteName: z.string().trim().min(1, "网站名称不能为空。").max(30) }),
    response: z.object({ ok: z.boolean(), siteName: z.string() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      await setSetting(ctx, "site_name", args.siteName);
      ctx.invalidateQueries({ queryKeys: [["bootstrap"]] });
      return { ok: true, siteName: args.siteName };
    },
  }),

  uploadSiteLogo: defineAction({
    description: "上传站点 LOGO 图片（png/jpg/webp/svg，最大 2MB）：存入空间，侧边栏等 LOGO 位同步替换。",
    request: z.object({
      mime: z.enum(["image/png", "image/jpeg", "image/webp", "image/svg+xml"]),
      // 2MB 图片 base64 约 2.8M 字符，留一点余量，字节数在 handler 里再卡死
      dataBase64: z.string().min(1).max(2_900_000),
    }),
    response: z.object({ ok: z.boolean(), version: z.number(), url: z.string().nullable() }),
    async handler(ctx, args) {
      requireOwner(ctx);
      let bytes: Uint8Array;
      try { bytes = base64ToBytes(args.dataBase64); }
      catch { throw new Error("图片数据损坏，换一张再试。"); }
      if (bytes.length > SITE_LOGO_MAX_BYTES) throw new Error("LOGO 图片不能超过 2MB。");
      if (!looksLikeLogo(args.mime, bytes)) {
        throw new Error("这张图片的格式对不上，请上传 png、jpg、webp 或 svg 图片。");
      }
      const prev = await siteBranding(ctx);
      const version = Date.now();
      const blobKey = `site-logo/logo-${version}.${SITE_LOGO_MIME_EXT[args.mime]}`;
      await ctx.blobs.put(blobKey, bytes, { contentType: args.mime });
      await setSetting(ctx, "site_logo_blob_key", blobKey);
      await setSetting(ctx, "site_logo_version", String(version));
      if (prev.logoBlobKey && prev.logoBlobKey !== blobKey) {
        try { await ctx.blobs.delete(prev.logoBlobKey); } catch { /* 旧图删不掉不影响新图 */ }
      }
      ctx.invalidateQueries({ queryKeys: [["bootstrap"]] });
      let url: string | null = null;
      try { url = await ctx.blobs.getUrl(blobKey); } catch { url = null; }
      return { ok: true, version, url };
    },
  }),

  resetSiteLogo: defineAction({
    description: "恢复默认 LOGO：清除已上传的站点 LOGO 图片。",
    request: z.object({}),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx) {
      requireOwner(ctx);
      const prev = await siteBranding(ctx);
      await setSetting(ctx, "site_logo_blob_key", "");
      await setSetting(ctx, "site_logo_version", "0");
      if (prev.logoBlobKey) {
        try { await ctx.blobs.delete(prev.logoBlobKey); } catch { /* 删不掉也不影响恢复默认 */ }
      }
      ctx.invalidateQueries({ queryKeys: [["bootstrap"]] });
      return { ok: true };
    },
  }),

  // ----- 经理 Agent 专用 -----
  agentGetContext: defineAction({
    description: "经理专用：读取群上下文（工作目录、成员 OpenCode 绑定、最近消息、附件特征包、任务）。不含服务器密码与任何 API Key。",
    request: z.object({ groupId: z.number() }),
    response: z.object({
      group: z.object({ id: z.number(), name: z.string(), goal: z.string(), workDirectory: z.string(), autoAccept: z.boolean() }),
      managerRoleId: z.number().nullable(),
      autoDispatch: z.boolean(),
      members: z.array(z.object({
        id: z.number(), name: z.string(), title: z.string(), skills: z.string(),
        isManager: z.boolean(), enabled: z.boolean(), bound: z.boolean(),
        serverName: z.string().nullable(),
        modelLabel: z.string(), presenceStatus: z.string(),
      })),
      recentMessages: z.array(z.object({
        id: z.number(), senderName: z.string(), senderType: z.string(),
        kind: z.string(), content: z.string(), attachmentId: z.number().nullable(),
      })),
      attachments: z.array(z.object({
        id: z.number(), filename: z.string(), kind: z.string(),
        featureStatus: z.string(), featureSummary: z.string(), featureJson: z.string(),
      })),
      tasks: z.array(taskOut),
    }),
    async handler(ctx, args) {
      await ensureSeed(ctx);
      const db = dbOf(ctx);
      const [group] = await db.select().from(schema.groups).where(eq(schema.groups.id, args.groupId));
      if (!group) throw new Error("群不存在。");
      // 经理在读这个群的上下文：记为当前群，大厅开会全员到场以此为准
      await setManagerActiveGroup(ctx, args.groupId);
      const memberRows = await db.select().from(schema.groupMembers)
        .where(eq(schema.groupMembers.groupId, args.groupId));
      const roles = await roleRows(ctx);
      const members = roles
        .filter((r) => memberRows.some((m) => m.roleId === r.id))
        .map((r) => ({
          id: r.id, name: r.name, title: r.title, skills: r.skills,
          isManager: r.isManager, enabled: r.enabled, bound: r.bound,
          serverName: r.serverName,
          modelLabel: r.modelLabel, presenceStatus: r.presenceStatus,
        }));
      const msgs = await db.select().from(schema.messages)
        .where(eq(schema.messages.groupId, args.groupId))
        .orderBy(desc(schema.messages.id)).limit(30);
      const atts = await db.select().from(schema.attachments)
        .where(eq(schema.attachments.groupId, args.groupId))
        .orderBy(desc(schema.attachments.id)).limit(10);
      const taskList = await db.select().from(schema.tasks)
        .where(eq(schema.tasks.groupId, args.groupId)).orderBy(desc(schema.tasks.id)).limit(50);
      const manager = await managerRole(ctx);
      return {
        group: { id: group.id, name: group.name, goal: group.goal, workDirectory: group.workDirectory, autoAccept: group.autoAccept },
        managerRoleId: manager?.id ?? null,
        autoDispatch: (await getSetting(ctx, "auto_dispatch", "1")) === "1",
        members,
        recentMessages: msgs.reverse().map((m) => ({
          id: m.id, senderName: m.senderName, senderType: m.senderType, kind: m.kind,
          content: m.content.slice(0, 4000), attachmentId: m.attachmentId,
        })),
        attachments: atts.map((a) => ({
          id: a.id, filename: a.filename, kind: a.kind, featureStatus: a.featureStatus,
          featureSummary: a.featureSummary, featureJson: a.featureJson.slice(0, 6000),
        })),
        tasks: await taskRows(ctx, taskList),
      };
    },
  }),

  agentPostMessage: defineAction({
    description: "经理专用：以研发经理身份在群里发言。",
    request: z.object({
      groupId: z.number(),
      content: z.string().trim().min(1).max(12000),
    }),
    response: z.object({ messageId: z.number() }),
    async handler(ctx, args) {
      const manager = await managerRole(ctx);
      await setManagerActiveGroup(ctx, args.groupId);
      const [msg] = await dbOf(ctx).insert(schema.messages).values({
        groupId: args.groupId, senderType: "manager", roleId: manager?.id ?? null,
        senderName: manager?.name ?? "Aegis", kind: "text", content: args.content,
      }).returning();
      if (!msg) throw new Error("发送失败。");
      invalidateLive(ctx);
      return { messageId: msg.id };
    },
  }),

  agentCreateTasks: defineAction({
    description: "经理专用：批量拆子任务并指派角色（idempotencyKey 防重复派活）。",
    request: z.object({
      groupId: z.number(),
      tasks: z.array(z.object({
        title: z.string().trim().min(1).max(200),
        description: z.string().max(4000).default(""),
        assigneeRoleId: z.number().nullable().default(null),
        priority: z.number().int().min(1).max(3).default(2),
        idempotencyKey: z.string().min(1).max(200),
      })).min(1).max(20),
    }),
    response: z.object({
      created: z.array(z.object({ id: z.number(), title: z.string(), deduped: z.boolean() })),
    }),
    async handler(ctx, args) {
      const db = dbOf(ctx);
      const created = [];
      for (const t of args.tasks) {
        const [existing] = await db.select().from(schema.tasks)
          .where(eq(schema.tasks.idempotencyKey, t.idempotencyKey));
        if (existing) {
          created.push({ id: existing.id, title: existing.title, deduped: true });
          continue;
        }
        const [row] = await db.insert(schema.tasks).values({
          groupId: args.groupId, title: t.title, description: t.description,
          assigneeRoleId: t.assigneeRoleId, priority: t.priority, status: "queued",
          idempotencyKey: t.idempotencyKey, createdBy: "manager",
        }).returning();
        if (row) created.push({ id: row.id, title: row.title, deduped: false });
      }
      const manager = await managerRole(ctx);
      await setManagerActiveGroup(ctx, args.groupId);
      if (manager) await setPresence(ctx, manager.id, "meeting", `已拆解 ${created.length} 个子任务`);
      await log(ctx, {
        kind: "task_step", groupId: args.groupId, roleId: manager?.id ?? null, status: "decomposed",
        message: `经理拆解任务：${created.map((c) => c.title).join("；")}`.slice(0, 500),
      });
      invalidateLive(ctx);
      return { created };
    },
  }),

  agentDispatchRole: defineAction({
    description: "经理专用：把任务派到角色绑定的 OpenCode 会话执行并等到交付/失败（返工在原会话继续）；未绑定会明确报错回群里。",
    request: z.object({
      taskId: z.number(),
      instruction: z.string().max(4000).default(""),
    }),
    response: z.object({ ok: z.boolean(), status: z.string(), message: z.string() }),
    async handler(ctx, args) {
      return dispatchRoleTask(ctx, args.taskId, args.instruction, { wait: true });
    },
  }),

  agentSyncTask: defineAction({
    description: "经理专用：主动同步一个 OpenCode 任务的最新状态（进度/等待审批/交付/失败）。",
    request: z.object({ taskId: z.number() }),
    response: z.object({ ok: z.boolean(), status: z.string(), message: z.string() }),
    async handler(ctx, args) {
      const db = dbOf(ctx);
      const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, args.taskId));
      if (!task) throw new Error("任务不存在。");
      if (!task.sessionId || !task.serverId) {
        return { ok: false, status: task.status, message: "任务还没有 OpenCode 会话（未派活或派活失败）。" };
      }
      if (!["running", "rework"].includes(task.status)) {
        return {
          ok: task.status === "review" || task.status === "acceptance" || task.status === "done",
          status: task.status,
          message: task.result ? task.result.slice(0, 4000) : `任务当前状态：${task.status}`,
        };
      }
      const [server] = await db.select().from(schema.opencodeServers)
        .where(eq(schema.opencodeServers.id, task.serverId));
      if (!server) return { ok: false, status: task.status, message: "任务的 OpenCode 服务器已被删除。" };
      const status = await syncOneTask(ctx, task, server, null, { wakeManager: false });
      const [fresh] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, task.id));
      return {
        ok: status === "review" || status === "running",
        status,
        message: status === "review"
          ? (fresh?.result ?? "").slice(0, 4000)
          : status === "running"
            ? "还在 OpenCode 里执行（或等待 用户 审批权限），稍后再同步。"
            : "OpenCode 执行未完成，详情已回写群聊。",
      };
    },
  }),

  agentUpdateTask: defineAction({
    description: "经理专用：评审后更新任务状态（acceptance/rework/done/failed 等）与结果。本群开启自动验收时，acceptance 自动转 done 并在群里说明；返工最多两轮，耗尽停在待评审并 @用户。",
    request: z.object({
      taskId: z.number(),
      status: z.enum(TASK_STATUS),
      result: z.string().max(20000).default(""),
      note: z.string().max(1000).default(""),
    }),
    response: z.object({ ok: z.boolean(), status: z.string(), message: z.string() }),
    async handler(ctx, args) {
      const db = dbOf(ctx);
      const [task] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, args.taskId));
      if (!task) throw new Error("任务不存在。");
      await setManagerActiveGroup(ctx, task.groupId);
      const [group] = await db.select().from(schema.groups)
        .where(eq(schema.groups.id, task.groupId));
      const autoAccept = group?.autoAccept ?? false;

      // 返工轮次上限（服务端强制）：已返工两轮还不合格，停在待评审 @用户，
      // 不无限返工、不假报完成。
      if (args.status === "rework") {
        const priorReworks = await db.select({ n: count() }).from(schema.runLogs)
          .where(and(eq(schema.runLogs.taskId, task.id), eq(schema.runLogs.status, "rework")));
        if ((priorReworks[0]?.n ?? 0) >= 2) {
          await db.update(schema.tasks).set({
            status: "review",
            result: args.result || task.result,
            updatedAt: new Date(),
          }).where(eq(schema.tasks.id, task.id));
          if (task.assigneeRoleId) {
            await setPresence(ctx, task.assigneeRoleId, "reviewing",
              `返工已达上限，等待 用户 决策：${task.title}`, task.id);
          }
          await db.insert(schema.messages).values({
            groupId: task.groupId, senderType: "system", senderName: "系统",
            kind: "system", taskId: task.id,
            content: `@用户 任务「${task.title}」已返工两轮仍未通过经理评审，已停在待处理，不再自动返工。${args.note ? `经理说明：${args.note}` : "请你决策：继续返工、换角色/模型、降低验收标准，或停止这个任务。"}`,
          });
          await log(ctx, {
            kind: "task_step", groupId: task.groupId, taskId: task.id, status: "rework_exhausted",
            message: `任务「${task.title}」返工已达两轮上限，停在待评审并 @用户 决策`,
          });
          // 评审决定已做完（交 用户 决策）：经理回办公室，不留在评审区
          await managerBackToOffice(ctx, "评审完成，返工上限已交 用户 决策，回经理办公室", task.id);
          invalidateLive(ctx);
          return {
            ok: false, status: "review",
            message: "返工已达两轮上限，任务停在待评审并已在群里 @用户 决策，不要再派返工。",
          };
        }
      }

      // 自动验收：经理评审通过（acceptance）直接转 done，经理自有汇总同样收尾；
      // 关闭时保持 acceptance 等 用户 批准。已 done 的不重复发消息。
      const effectiveStatus = autoAccept && args.status === "acceptance" ? "done" : args.status;
      const autoAccepted = autoAccept && effectiveStatus === "done" && task.status !== "done" &&
        (args.status === "acceptance" || args.status === "done");
      await db.update(schema.tasks).set({
        status: effectiveStatus,
        result: args.result || task.result,
        updatedAt: new Date(),
      }).where(eq(schema.tasks.id, task.id));
      const manager = await managerRole(ctx);
      const assigneeIsManager = manager != null && task.assigneeRoleId === manager.id;
      if (task.assigneeRoleId) {
        // 经理自有任务（评审汇总等）收尾不去休息角：回经理办公室
        // 处理后续（working），agentFinish 再转 idle 待命。
        const presence = assigneeIsManager
          ? (effectiveStatus === "failed" ? "error"
            : ["acceptance", "done", "rework"].includes(effectiveStatus) ? "working" : "idle")
          : effectiveStatus === "acceptance" || effectiveStatus === "done" ? "done"
          : effectiveStatus === "rework" ? "working"
          : effectiveStatus === "failed" ? "error" : "idle";
        await setPresence(ctx, task.assigneeRoleId, presence as (typeof PRESENCE)[number],
          assigneeIsManager && presence === "working"
            ? `评审/汇总完成，回经理办公室处理后续`
            : autoAccepted ? `已自动验收：${task.title}` : (args.note || task.title), task.id);
      }
      // 评审决定做完（通过/返工/失败）且没有其他待评审交付：
      // 经理自动回经理办公室，不停留在评审区。还有下一项待评审时
      // 留在评审区继续评审（状态文案更新为继续评审）。
      if (!assigneeIsManager &&
          ["acceptance", "done", "rework", "failed"].includes(effectiveStatus)) {
        const othersInReview = await db.select({ id: schema.tasks.id })
          .from(schema.tasks)
          .where(and(eq(schema.tasks.status, "review"),
            ne(schema.tasks.id, task.id)));
        if (othersInReview.length === 0) {
          await managerBackToOffice(ctx,
            `评审完成：${task.title}，回经理办公室`, task.id);
        } else if (manager?.presenceStatus === "reviewing") {
          await setPresence(ctx, manager.id, "reviewing",
            `继续评审下一项交付（还有 ${othersInReview.length} 项待评审）`, task.id);
        }
      }
      if (autoAccepted) {
        await db.insert(schema.messages).values({
          groupId: task.groupId, senderType: "system", senderName: "系统",
          kind: "system", taskId: task.id,
          content: `经理已自动验收：任务「${task.title}」评审通过并完成（本群已开启自动验收，无需 用户 批准）。`,
        });
      }
      if (effectiveStatus === "failed") {
        await db.insert(schema.messages).values({
          groupId: task.groupId, senderType: "system", senderName: "系统",
          kind: "system", taskId: task.id,
          content: `@用户 任务「${task.title}」已标记失败并停在待处理。${args.note ? `经理说明：${args.note}` : "请你决策：重试、换角色/模型，或停止这个任务。"}`,
        });
      }
      await log(ctx, {
        kind: "task_step", groupId: task.groupId, taskId: task.id,
        status: autoAccepted ? "auto_accepted" : effectiveStatus,
        message: autoAccepted
          ? `任务「${task.title}」经理评审通过，已自动验收完成${args.note ? `：${args.note}` : ""}`.slice(0, 500)
          : `任务「${task.title}」→ ${effectiveStatus}${args.note ? `：${args.note}` : ""}`.slice(0, 500),
      });
      invalidateLive(ctx);
      if (effectiveStatus === "acceptance" || effectiveStatus === "done") {
        // 评审通过/自动验收后依赖链可能就绪：延迟入队唤醒，经理若在本回合内
        // 自行推进汇总/派活，唤醒到期复核时会自动取消，不重复拉人。
        // 自动验收群全链路不依赖 用户 在线，唤醒丢失由自检补唤醒。
        await wakeForReadyQueuedTasks(ctx, task.groupId,
          `任务 #${task.id}「${task.title}」已${effectiveStatus === "done" ? "完成" : "通过经理评审"}`,
          `update-${task.id}-${task.ocPromptAt?.getTime() ?? task.updatedAt.getTime()}`,
          WAKE_GRACE_MS);
      }
      return {
        ok: true, status: effectiveStatus,
        message: autoAccepted
          ? "已自动验收完成（本群开启自动验收），请继续推进排队任务/汇总。"
          : `任务已更新为 ${effectiveStatus}。`,
      };
    },
  }),

  agentSetPresence: defineAction({
    description: "经理专用：更新自己在大厅的状态与气泡文案。",
    request: z.object({
      status: z.enum(PRESENCE),
      note: z.string().max(120).default(""),
      taskId: z.number().nullable().default(null),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const manager = await managerRole(ctx);
      if (args.taskId != null) {
        const [task] = await dbOf(ctx).select().from(schema.tasks)
          .where(eq(schema.tasks.id, args.taskId));
        if (task) await setManagerActiveGroup(ctx, task.groupId);
      }
      if (manager) await setPresence(ctx, manager.id, args.status, args.note, args.taskId);
      invalidateLive(ctx);
      return { ok: true };
    },
  }),

  agentSaveFeature: defineAction({
    description: "经理专用：补充或纠正附件特征卡（摘要与结构化特征包）。",
    request: z.object({
      attachmentId: z.number(),
      summary: z.string().trim().min(1).max(4000),
      featureJson: z.string().max(20000).default(""),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = dbOf(ctx);
      const [att] = await db.select().from(schema.attachments).where(eq(schema.attachments.id, args.attachmentId));
      if (!att) throw new Error("附件不存在。");
      await db.update(schema.attachments).set({
        featureStatus: "done", featureSummary: args.summary,
        featureJson: args.featureJson || att.featureJson,
      }).where(eq(schema.attachments.id, att.id));
      await db.update(schema.messages).set({ content: args.summary })
        .where(and(eq(schema.messages.attachmentId, att.id), eq(schema.messages.kind, "feature_card")));
      invalidateLive(ctx);
      return { ok: true };
    },
  }),

  agentFinish: defineAction({
    description: "经理专用：发布交付汇总并回到空闲状态。",
    request: z.object({
      groupId: z.number(),
      summary: z.string().trim().min(1).max(12000),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const manager = await managerRole(ctx);
      await dbOf(ctx).insert(schema.messages).values({
        groupId: args.groupId, senderType: "manager", roleId: manager?.id ?? null,
        senderName: manager?.name ?? "Aegis", kind: "text",
        content: `【交付汇总】\n\n${args.summary}`,
      });
      if (manager) await setPresence(ctx, manager.id, "idle", "在工位待命");
      // 一轮处理收尾：清掉当前群，会议结束全员按各自状态回位
      await setManagerActiveGroup(ctx, null);
      await log(ctx, {
        kind: "manager", groupId: args.groupId, roleId: manager?.id ?? null, status: "done",
        message: "经理完成一轮需求处理并发布交付汇总",
      });
      invalidateLive(ctx);
      return { ok: true };
    },
  }),
} satisfies ActionsModule;
