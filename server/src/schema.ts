// 研发中心 schema: opencode_servers / roles / groups / messages / attachments / tasks / logs.
// providers 为旧 OpenAI 直调接口的归档表，不再用于派活，保留数据不删除。
import { integer, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

const now = () => new Date();

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});

export const providers = sqliteTable("providers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  kind: text("kind", { enum: ["openai", "anthropic", "gemini"] }).notNull().default("openai"),
  baseUrl: text("base_url").notNull(),
  apiKey: text("api_key").notNull().default(""),
  model: text("model").notNull(),
  temperature: real("temperature").notNull().default(0.7),
  maxTokens: integer("max_tokens").notNull().default(4096),
  concurrency: integer("concurrency").notNull().default(2),
  timeoutSecs: integer("timeout_secs").notNull().default(180),
  retries: integer("retries").notNull().default(1),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  lastTestStatus: text("last_test_status"),
  lastTestAt: integer("last_test_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
});

export const opencodeServers = sqliteTable("opencode_servers", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  baseUrl: text("base_url").notNull(),
  password: text("password").notNull().default(""),
  defaultDirectory: text("default_directory").notNull().default(""),
  concurrency: integer("concurrency").notNull().default(2),
  timeoutSecs: integer("timeout_secs").notNull().default(900),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  version: text("version").notNull().default(""),
  agentsJson: text("agents_json").notNull().default("[]"),
  modelsJson: text("models_json").notNull().default("[]"),
  lastSyncAt: integer("last_sync_at", { mode: "timestamp_ms" }),
  lastTestStatus: text("last_test_status"),
  lastTestMessage: text("last_test_message").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
});

export const roles = sqliteTable("roles", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  title: text("title").notNull().default(""),
  color: text("color").notNull().default("#d9551e"),
  // 大厅动物形象（cow 小牛 / frog 青蛙 / kangaroo 袋鼠 / hippo 小河马）：
  // 创建时洗牌式随机分配并持久化，刷新/轮询不换脸，角色管理可改选。
  avatarKind: text("avatar_kind").notNull().default(""),
  providerId: integer("provider_id"),
  serverId: integer("server_id"),
  agentId: text("agent_id").notNull().default(""),
  modelProviderId: text("model_provider_id").notNull().default(""),
  modelId: text("model_id").notNull().default(""),
  modelVariant: text("model_variant").notNull().default(""),
  systemPrompt: text("system_prompt").notNull().default(""),
  skills: text("skills").notNull().default(""),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  isManager: integer("is_manager", { mode: "boolean" }).notNull().default(false),
  presenceStatus: text("presence_status", {
    enum: ["idle", "parsing", "thinking", "working", "meeting", "reviewing", "waiting_approval", "error", "done"],
  })
    .notNull()
    .default("idle"),
  presenceNote: text("presence_note").notNull().default(""),
  currentTaskId: integer("current_task_id"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
});

export const groups = sqliteTable("groups", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  goal: text("goal").notNull().default(""),
  workDirectory: text("work_directory").notNull().default(""),
  // 自动验收：开启后经理评审通过直接 done，不等 用户 批准（权限审批卡仍由 用户 点）
  autoAccept: integer("auto_accept", { mode: "boolean" }).notNull().default(false),
  // 群列表排序：置顶群排最前（pinned 优先），同区内按 sortOrder 升序，
  // 用户拖拽/置顶/上移下移后由 reorderGroups 统一重写序号并持久化。
  pinned: integer("pinned", { mode: "boolean" }).notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
  isExample: integer("is_example", { mode: "boolean" }).notNull().default(false),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
});

export const groupMembers = sqliteTable("group_members", {
  groupId: integer("group_id").notNull(),
  roleId: integer("role_id").notNull(),
});

export const messages = sqliteTable("messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  groupId: integer("group_id").notNull(),
  senderType: text("sender_type", { enum: ["user", "manager", "role", "system"] }).notNull(),
  roleId: integer("role_id"),
  senderName: text("sender_name").notNull(),
  kind: text("kind", { enum: ["text", "feature_card", "task_card", "permission_card", "system"] })
    .notNull()
    .default("text"),
  content: text("content").notNull().default(""),
  taskId: integer("task_id"),
  attachmentId: integer("attachment_id"),
  permissionJson: text("permission_json").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
});

export const attachments = sqliteTable("attachments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  groupId: integer("group_id").notNull(),
  messageId: integer("message_id"),
  filename: text("filename").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull().default(0),
  blobKey: text("blob_key").notNull(),
  fingerprint: text("fingerprint").notNull(),
  kind: text("kind", { enum: ["image", "video", "audio", "file"] }).notNull(),
  width: integer("width"),
  height: integer("height"),
  durationSecs: real("duration_secs"),
  featureStatus: text("feature_status", {
    enum: ["pending", "parsing", "done", "partial", "failed", "confirmed"],
  })
    .notNull()
    .default("pending"),
  featureSummary: text("feature_summary").notNull().default(""),
  featureJson: text("feature_json").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
});

export const tasks = sqliteTable("tasks", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  groupId: integer("group_id").notNull(),
  parentId: integer("parent_id"),
  title: text("title").notNull(),
  description: text("description").notNull().default(""),
  assigneeRoleId: integer("assignee_role_id"),
  status: text("status", {
    enum: [
      "pending_analysis",
      "decomposed",
      "queued",
      "parsing",
      "running",
      "review",
      "rework",
      "acceptance",
      "done",
      "failed",
      "stopped",
    ],
  })
    .notNull()
    .default("queued"),
  priority: integer("priority").notNull().default(2),
  result: text("result").notNull().default(""),
  serverId: integer("server_id"),
  sessionId: text("session_id").notNull().default(""),
  ocPromptAt: integer("oc_prompt_at", { mode: "timestamp_ms" }),
  ocLastSyncAt: integer("oc_last_sync_at", { mode: "timestamp_ms" }),
  ocLastProgress: text("oc_last_progress").notNull().default(""),
  ocLastProgressAt: integer("oc_last_progress_at", { mode: "timestamp_ms" }),
  ocDispatchWaiting: integer("oc_dispatch_waiting", { mode: "boolean" }).notNull().default(false),
  // 派活抢占标记：同一任务同一轮只允许一个派活调用建会话/发 prompt，
  // 并发重复调用抢占失败后直接复用已有会话。失败/完成派活时释放。
  ocDispatchClaimId: text("oc_dispatch_claim_id").notNull().default(""),
  ocDispatchClaimAt: integer("oc_dispatch_claim_at", { mode: "timestamp_ms" }),
  diffSummary: text("diff_summary").notNull().default(""),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  createdBy: text("created_by").notNull().default("user"),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
});

export const runLogs = sqliteTable("run_logs", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind", {
    enum: ["model_call", "task_step", "manager", "system", "key_copy", "provider_test"],
  }).notNull(),
  groupId: integer("group_id"),
  taskId: integer("task_id"),
  roleId: integer("role_id"),
  providerId: integer("provider_id"),
  serverId: integer("server_id"),
  model: text("model").notNull().default(""),
  status: text("status").notNull().default(""),
  durationMs: integer("duration_ms"),
  promptTokens: integer("prompt_tokens"),
  completionTokens: integer("completion_tokens"),
  totalTokens: integer("total_tokens"),
  message: text("message").notNull().default(""),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
});

// 经理唤醒发件箱：任务交付/验收/依赖就绪/卡死自检产生的唤醒先落库再执行，
// dedupe_key 唯一保证同一轮交付只唤醒一次；失败可重试，进程中断也不丢唤醒。
export const managerWakes = sqliteTable("manager_wakes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  groupId: integer("group_id").notNull(),
  taskId: integer("task_id"),
  kind: text("kind", { enum: ["completion", "approval", "dependency", "heal", "permission"] })
    .notNull()
    .default("heal"),
  reason: text("reason").notNull().default(""),
  dedupeKey: text("dedupe_key").notNull().unique(),
  status: text("status", { enum: ["pending", "spawning", "spawned", "failed", "cancelled"] })
    .notNull()
    .default("pending"),
  attempts: integer("attempts").notNull().default(0),
  notBeforeAt: integer("not_before_at", { mode: "timestamp_ms" }),
  lastAttemptAt: integer("last_attempt_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(now),
});
