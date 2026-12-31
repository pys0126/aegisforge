import { memo, useCallback, useEffect, useRef, useState } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check, ChevronLeft, ChevronRight, Copy, Eye, KeyRound, Loader2, OctagonX,
  Pencil, PlugZap, Plus, RotateCcw, Search, Trash2, Upload,
} from "lucide-react";
import { api } from "./api";
import { ANIMAL_KINDS, animalKindOf, drawAnimalPreview } from "./character-draw";
import { friendlyError, isOutcomeUnknown } from "./action-timeout";
import { toast } from "./toast";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";
import {
  AVATAR_LABEL, Avatar, Badge, DEFAULT_SITE_NAME, Field, Modal, SiteLogo,
  TASK_LABEL, btnGhost, btnPrimary,
  effectivePresence, fmtTime, inputCls, presenceLabel,
  type OcServer, type Role, type Task
} from "./ui";
import { fileToBase64 } from "@hatch/space-sdk/client";

const FIELDS = actionFields<typeof Actions>();

// 动物形象精细预览（与大厅同一套绘制，原图姿势：青蛙盘腿/袋鼠坐姿/小牛站立/河马贴脸）
export function AnimalPreview({ kind, scarfColor, size = 84 }: { kind: string; scarfColor?: string; size?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    const g = canvas?.getContext("2d");
    if (!canvas || !g) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawAnimalPreview(g, animalKindOf(kind), size, size, scarfColor);
  }, [kind, scarfColor, size]);
  return <canvas ref={ref} aria-hidden style={{ width: size, height: size }} className="shrink-0" />;
}


// 只失效真正受影响的查询。以前无参全量失效，任何一次保存/状态变化
// 都让所有页面把全部查询重刷一遍，界面就像整页刷新。
function useInvalidate(keys: string[]) {
  const qc = useQueryClient();
  const joined = keys.join(",");
  return useCallback(() => {
    for (const k of joined.split(",")) {
      void qc.invalidateQueries({ queryKey: [k] });
    }
  }, [qc, joined]);
}

/* ---------------- 任务管理（按群分组 + 分页表格） ----------------
   服务端分页：只回当前页，群/任务再多也不会一次全量渲染卡死。
   筛选：群聊（分组）+ 状态分组 + 标题关键词；切换筛选回第一页，
   轮询刷新保留当前筛选与页码（当前页无数据时服务端钳制、前端回退）。 */
type TaskStatusGroup = "all" | "pending" | "running" | "review" | "done" | "abnormal";
type TaskAction = "approve" | "stop" | "retry" | "delete";
const STATUS_TABS: { value: TaskStatusGroup; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "pending", label: "待处理" },
  { value: "running", label: "执行中" },
  { value: "review", label: "待评审 / 待验收" },
  { value: "done", label: "已完成" },
  { value: "abnormal", label: "异常" },
];

export function TasksPage({ go }: { go: (page: string) => void }) {
  const invalidate = useInvalidate(["tasks", "task-detail", "bootstrap", "hall", "group", "groups", "logs"]);
  const [groupId, setGroupId] = useState<number | null>(null);
  const [statusGroup, setStatusGroup] = useState<TaskStatusGroup>("all");
  const [keyword, setKeyword] = useState("");
  const [appliedKeyword, setAppliedKeyword] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [detailId, setDetailId] = useState<number | null>(null);

  // 关键词输入防抖后才查询，并回第一页
  useEffect(() => {
    const timer = setTimeout(() => {
      setAppliedKeyword((prev) => {
        if (prev !== keyword.trim()) setPage(1);
        return keyword.trim();
      });
    }, 350);
    return () => clearTimeout(timer);
  }, [keyword]);

  const tasks = useQuery({
    queryKey: ["tasks", groupId, statusGroup, appliedKeyword, page, pageSize],
    queryFn: () => api.listTasks({ groupId, statusGroup, keyword: appliedKeyword, page, pageSize }),
    refetchInterval: 4000, placeholderData: keepPreviousData,
  });
  const data = tasks.data;
  const list = data?.tasks ?? [];
  const total = data?.total ?? 0;
  const totalPages = data?.totalPages ?? 1;
  // 当前页因删除/状态变化变空时回退到最后一页（取数中不回退，避免误跳）
  useEffect(() => {
    if (data && !tasks.isFetching && page > data.totalPages) setPage(data.totalPages);
  }, [data, page, tasks.isFetching]);

  const act = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: (args: { taskId: number; action: TaskAction }) => api.updateTask(args),
    onSuccess: (r, args) => {
      toast.success(r.message);
      if (args.action === "delete") setDetailId((cur) => (cur === args.taskId ? null : cur));
      invalidate();
    },
    onError: (e) => toast.error(`操作失败：${friendlyError(e)}`),
  });
  const mutateAct = act.mutate;
  const onAct = useCallback(
    (taskId: number, action: TaskAction) => mutateAct({ taskId, action }),
    [mutateAct],
  );
  const hasFilter = groupId != null || statusGroup !== "all" || appliedKeyword !== "";
  const clearFilters = () => {
    setGroupId(null); setStatusGroup("all"); setKeyword(""); setAppliedKeyword(""); setPage(1);
  };

  return (
    <div className="p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">任务看板</h2>
        <span className="text-sm text-[var(--dim)]">按群聊分组、分页查看；经理拆解后自动出现在这里，待验收的点「批准」收尾。</span>
        <span className="flex-1" />
        <button type="button" className={btnGhost} onClick={() => go("chat")}>去群里发需求</button>
      </div>

      {/* 筛选栏：群聊分组 + 关键词 + 状态分组 */}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-[var(--dim)]">群聊</span>
          <select
            aria-label="按群聊筛选"
            className="min-h-9 max-w-[220px] rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1.5 text-sm"
            value={groupId ?? ""}
            onChange={(e) => { setGroupId(e.target.value ? Number(e.target.value) : null); setPage(1); }}
          >
            <option value="">全部群聊（{data?.statusCounts.all ?? 0} 个任务）</option>
            {(data?.groups ?? []).map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}（{g.total} 个任务{g.active ? `，${g.active} 个在办` : ""}）
              </option>
            ))}
          </select>
        </label>
        <label className="relative flex items-center">
          <Search size={15} aria-hidden className="pointer-events-none absolute left-2.5 text-[var(--dim)]" />
          <input
            aria-label="按任务标题搜索"
            className="min-h-9 w-48 rounded-lg border border-[var(--border)] bg-[var(--surface)] py-1.5 pr-2.5 pl-8 text-sm placeholder:text-[var(--dim)]"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder="搜索任务标题"
            maxLength={100}
          />
        </label>
        {hasFilter && (
          <button type="button" className="text-sm font-medium text-[var(--accent)]" onClick={clearFilters}>
            清除筛选
          </button>
        )}
      </div>
      <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="按状态筛选">
        {STATUS_TABS.map((tab) => (
          <button
            key={tab.value} type="button" aria-pressed={statusGroup === tab.value}
            onClick={() => { setStatusGroup(tab.value); setPage(1); }}
            className={`inline-flex min-h-9 items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm ${
              statusGroup === tab.value
                ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                : "border border-[var(--border)] bg-[var(--surface)] hover:bg-[var(--surface-2)]"
            }`}
          >
            {tab.label}
            <span className={`tnum rounded-full px-1.5 text-xs ${
              statusGroup === tab.value ? "bg-black/15" : "bg-[var(--surface-2)] text-[var(--dim)]"
            }`}>
              {data?.statusCounts[tab.value] ?? 0}
            </span>
          </button>
        ))}
      </div>

      {tasks.isError && !data && (
        <p role="alert" className="mb-3 text-sm text-[var(--bad)]">任务加载失败，正在自动重试…</p>
      )}

      <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-sm">
            <thead>
              <tr className="border-b border-[var(--border)] bg-[var(--surface-2)] text-left text-xs text-[var(--dim)]">
                <th scope="col" className="px-4 py-2.5 font-medium">任务</th>
                <th scope="col" className="px-3 py-2.5 font-medium whitespace-nowrap">所属群聊</th>
                <th scope="col" className="px-3 py-2.5 font-medium whitespace-nowrap">负责角色</th>
                <th scope="col" className="px-3 py-2.5 font-medium whitespace-nowrap">状态</th>
                <th scope="col" className="px-3 py-2.5 font-medium whitespace-nowrap">更新时间</th>
                <th scope="col" className="px-4 py-2.5 text-right font-medium whitespace-nowrap">操作</th>
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <TaskRow key={t.id} t={t} busy={act.isPending} onAct={onAct} onDetail={setDetailId} />
              ))}
              {list.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-12 text-center text-[var(--dim)]">
                    {tasks.isPending
                      ? "正在加载任务…"
                      : hasFilter
                        ? <>当前筛选下没有任务。<button type="button" className="ml-1 font-medium text-[var(--accent)]" onClick={clearFilters}>清除筛选</button></>
                        : "还没有任务。去项目群聊发布一条需求，经理会拆成子任务派给角色，这里就能看到进度。"}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <Pagination
          total={total} page={Math.min(page, totalPages)} totalPages={totalPages}
          pageSize={pageSize}
          onPage={setPage}
          onPageSize={(n) => { setPageSize(n); setPage(1); }}
        />
      </div>

      {detailId != null && (
        <TaskDetailModal
          taskId={detailId} busy={act.isPending} onAct={onAct}
          onClose={() => setDetailId(null)}
        />
      )}
    </div>
  );
}

function Pagination({
  total, page, totalPages, pageSize, onPage, onPageSize,
}: {
  total: number; page: number; totalPages: number; pageSize: number;
  onPage: (p: number) => void; onPageSize: (n: number) => void;
}) {
  // 页码窗口：首页、末页与当前页前后各一页，中间省略
  const pages: (number | "…")[] = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || Math.abs(p - page) <= 1) pages.push(p);
    else if (pages[pages.length - 1] !== "…") pages.push("…");
  }
  const btn = "inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg border border-[var(--border)] px-2 text-sm disabled:opacity-40";
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border)] px-4 py-3 text-sm">
      <span className="tnum text-[var(--dim)]">
        共 {total} 条 · 第 {page} / {totalPages} 页
      </span>
      <label className="ml-1 flex items-center gap-1.5 text-[var(--dim)]">
        每页
        <select
          aria-label="每页条数"
          className="min-h-9 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2 py-1 text-sm text-[var(--text)]"
          value={pageSize}
          onChange={(e) => onPageSize(Number(e.target.value))}
        >
          {[10, 20, 50, 100].map((n) => <option key={n} value={n}>{n} 条</option>)}
        </select>
      </label>
      <span className="flex-1" />
      <nav aria-label="任务分页" className="flex items-center gap-1.5">
        <button type="button" className={btn} disabled={page <= 1}
          aria-label="上一页" onClick={() => onPage(page - 1)}>
          <ChevronLeft size={16} aria-hidden />
        </button>
        {pages.map((p, i) => p === "…" ? (
          <span key={`gap-${i}`} aria-hidden className="px-1 text-[var(--dim)]">…</span>
        ) : (
          <button
            key={p} type="button" aria-label={`第 ${p} 页`} aria-current={p === page ? "page" : undefined}
            onClick={() => onPage(p)}
            className={`${btn} tnum ${p === page ? "border-[var(--accent)] bg-[var(--accent)] font-medium text-[var(--on-accent)]" : "hover:bg-[var(--surface-2)]"}`}
          >
            {p}
          </button>
        ))}
        <button type="button" className={btn} disabled={page >= totalPages}
          aria-label="下一页" onClick={() => onPage(page + 1)}>
          <ChevronRight size={16} aria-hidden />
        </button>
      </nav>
    </div>
  );
}

const TaskRow = memo(function TaskRow({
  t, busy, onAct, onDetail,
}: {
  t: Task; busy: boolean;
  onAct: (taskId: number, a: TaskAction) => void;
  onDetail: (id: number) => void;
}) {
  return (
    <tr className="border-b border-[var(--border)] last:border-b-0 hover:bg-[var(--surface-2)]/60">
      <td className="max-w-[340px] px-4 py-3">
        <button
          type="button" onClick={() => onDetail(t.id)} title={t.title}
          className="block min-h-0 max-w-full truncate text-left leading-snug font-medium hover:text-[var(--accent)]"
        >
          {t.title}
        </button>
        <span className="tnum text-xs text-[var(--dim)]">
          #{t.id}{t.hasResult ? " · 有交付内容" : ""}
          {t.staleMinutes > 0 && (
            <span className="ml-1.5 rounded-full bg-[var(--warn)]/15 px-1.5 py-0.5 font-medium text-[var(--warn)]">
              已 {t.staleMinutes} 分钟无进展，系统会自动唤醒经理
            </span>
          )}
        </span>
      </td>
      <td className="max-w-[160px] truncate px-3 py-3 whitespace-nowrap" title={t.groupName}>{t.groupName || "—"}</td>
      <td className="px-3 py-3 whitespace-nowrap">{t.assigneeName ?? "未指派"}</td>
      <td className="px-3 py-3 whitespace-nowrap">
        <Badge text={TASK_LABEL[t.status] ?? t.status} status={t.status} />
      </td>
      <td className="tnum px-3 py-3 whitespace-nowrap text-[var(--dim)]">{fmtTime(t.updatedAt)}</td>
      <td className="px-4 py-3">
        <div className="flex items-center justify-end gap-1.5 whitespace-nowrap">
          <TaskActions t={t} busy={busy} onAct={onAct} compact onDetail={() => onDetail(t.id)} />
        </div>
      </td>
    </tr>
  );
});

// 行内与详情弹窗共用的任务操作：批准/停止/重试按状态出现，删除需二次确认
function TaskActions({
  t, busy, onAct, compact, onDetail,
}: {
  t: { id: number; title: string; status: string };
  busy: boolean;
  onAct: (taskId: number, a: TaskAction) => void;
  compact?: boolean;
  onDetail?: () => void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const size = compact ? "min-h-8 px-2.5 py-1 text-xs" : "px-3.5 py-1.5 text-sm";
  if (confirmDelete) {
    return (
      <>
        <span className="text-xs text-[var(--bad)]">确认删除？</span>
        <button type="button" disabled={busy} onClick={() => onAct(t.id, "delete")}
          className={`inline-flex items-center gap-1 rounded-lg bg-[var(--bad)] font-medium text-[var(--on-bad)] disabled:opacity-50 ${size}`}>
          删除
        </button>
        <button type="button" disabled={busy} onClick={() => setConfirmDelete(false)}
          className={`inline-flex items-center rounded-lg border border-[var(--border)] disabled:opacity-50 ${size}`}>
          取消
        </button>
      </>
    );
  }
  return (
    <>
      {onDetail && (
        <button type="button" onClick={onDetail}
          className={`inline-flex items-center gap-1 rounded-lg border border-[var(--border)] hover:bg-[var(--surface-2)] ${size}`}>
          <Eye size={13} aria-hidden /> 详情
        </button>
      )}
      {(t.status === "review" || t.status === "acceptance") && (
        <button type="button" disabled={busy} onClick={() => onAct(t.id, "approve")}
          className={`inline-flex items-center gap-1 rounded-lg bg-[var(--accent)] font-medium text-[var(--on-accent)] disabled:opacity-50 ${size}`}>
          <Check size={13} aria-hidden /> 批准验收
        </button>
      )}
      {["running", "queued", "rework", "parsing"].includes(t.status) && (
        <button type="button" disabled={busy} onClick={() => onAct(t.id, "stop")}
          className={`inline-flex items-center gap-1 rounded-lg bg-[var(--bad)] font-medium text-[var(--on-bad)] disabled:opacity-50 ${size}`}>
          <OctagonX size={13} aria-hidden /> 停止
        </button>
      )}
      {["failed", "stopped"].includes(t.status) && (
        <button type="button" disabled={busy} onClick={() => onAct(t.id, "retry")}
          className={`inline-flex items-center gap-1 rounded-lg border border-[var(--border)] hover:bg-[var(--surface-2)] disabled:opacity-50 ${size}`}>
          <RotateCcw size={13} aria-hidden /> 重试
        </button>
      )}
      <button type="button" disabled={busy} aria-label={`删除任务 ${t.title}`}
        onClick={() => setConfirmDelete(true)}
        className={`inline-flex items-center rounded-lg border border-[var(--border)] hover:bg-[var(--surface-2)] disabled:opacity-50 ${size}`}>
        <Trash2 size={13} aria-hidden />
      </button>
    </>
  );
}

function TaskDetailModal({
  taskId, busy, onAct, onClose,
}: {
  taskId: number; busy: boolean;
  onAct: (taskId: number, a: TaskAction) => void;
  onClose: () => void;
}) {
  const detail = useQuery({
    queryKey: ["task-detail", taskId],
    queryFn: () => api.getTaskDetail({ id: taskId }),
    refetchInterval: 4000, placeholderData: keepPreviousData,
  });
  const t = detail.data?.task;
  return (
    <Modal title="任务详情" onClose={onClose} wide>
      {!t ? (
        <p className="text-sm text-[var(--dim)]">
          {detail.isError ? "任务详情加载失败，可能已被删除。" : "正在加载任务详情…"}
        </p>
      ) : (
        <div className="space-y-4">
          <div>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <h3 className="min-w-0 flex-1 text-base font-semibold break-words">{t.title}</h3>
              <Badge text={TASK_LABEL[t.status] ?? t.status} status={t.status} />
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-3">
              <div><dt className="text-xs text-[var(--dim)]">所属群聊</dt><dd className="mt-0.5 break-words">{t.groupName || "—"}</dd></div>
              <div><dt className="text-xs text-[var(--dim)]">负责角色</dt><dd className="mt-0.5">{t.assigneeName ?? "未指派"}</dd></div>
              <div><dt className="text-xs text-[var(--dim)]">任务编号</dt><dd className="tnum mt-0.5">#{t.id}</dd></div>
              <div><dt className="text-xs text-[var(--dim)]">创建时间</dt><dd className="tnum mt-0.5">{fmtTime(t.createdAt)}</dd></div>
              <div><dt className="text-xs text-[var(--dim)]">更新时间</dt><dd className="tnum mt-0.5">{fmtTime(t.updatedAt)}</dd></div>
              {t.sessionId && (
                <div className="min-w-0">
                  <dt className="text-xs text-[var(--dim)]">OpenCode 会话</dt>
                  <dd className="mt-0.5 truncate" title={t.sessionId}>{t.sessionId}</dd>
                </div>
              )}
            </dl>
          </div>
          {t.description && (
            <section aria-label="任务说明">
              <h4 className="mb-1.5 text-sm font-semibold">任务说明</h4>
              <pre className="max-h-48 overflow-auto rounded-lg bg-[var(--surface-2)] p-3 text-xs whitespace-pre-wrap break-words">{t.description}</pre>
            </section>
          )}
          {t.diffSummary && (
            <section aria-label="文件变更摘要">
              <h4 className="mb-1.5 text-sm font-semibold">文件变更摘要</h4>
              <pre className="max-h-48 overflow-auto rounded-lg bg-[var(--surface-2)] p-3 text-xs whitespace-pre-wrap break-words">{t.diffSummary}</pre>
            </section>
          )}
          <section aria-label="交付内容">
            <h4 className="mb-1.5 text-sm font-semibold">交付内容</h4>
            {t.result ? (
              <pre className="max-h-80 overflow-auto rounded-lg bg-[var(--surface-2)] p-3 text-xs whitespace-pre-wrap break-words">{t.result}</pre>
            ) : (
              <p className="text-sm text-[var(--dim)]">还没有交付内容，角色执行完成后会自动回写到这里。</p>
            )}
          </section>
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border)] pt-4">
            <TaskActions t={t} busy={busy} onAct={onAct} />
            <button type="button" className={btnGhost} onClick={onClose}>关闭</button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/* ---------------- 角色管理 ---------------- */
const ROLE_COLORS = ["#d9551e", "#2f7f6f", "#4a6fa5", "#8e5ea2", "#b7791f", "#c0392b", "#3d7ea6", "#5a7d2a"];

export function RolesPage({ go }: { go: (page: string) => void }) {
  const invalidate = useInvalidate(["roles", "bootstrap", "hall", "group", "groups"]);
  const roles = useQuery({ queryKey: ["roles"], queryFn: () => api.listRoles({}), refetchInterval: 6000, placeholderData: keepPreviousData });
  const servers = useQuery({ queryKey: ["servers"], queryFn: () => api.listServers({}), placeholderData: keepPreviousData });
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const del = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: (id: number) => api.deleteRole({ id }),
    onSuccess: () => { toast.success("角色已删除。"); invalidate(); },
    onError: (e) => toast.error(`删除失败：${friendlyError(e)}`),
  });
  const list = roles.data?.roles ?? [];
  const unbound = list.filter((r) => !r.isManager && !r.bound);
  return (
    <div className="p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">角色管理</h2>
        <span className="text-sm text-[var(--dim)]">经理 Aegis 固定在岗；其余角色绑定 OpenCode 服务器 + 模型后就能进群干活。</span>
        <span className="flex-1" />
        <button type="button" className={btnPrimary} onClick={() => setEditing("new")}>
          <Plus size={16} /> 新建角色
        </button>
      </div>
      {unbound.length > 0 && (
        <div className="mb-4 rounded-xl border border-[var(--warn)]/50 bg-[var(--surface)] p-4 text-sm">
          <p className="font-medium text-[var(--warn)]">
            {unbound.map((r) => r.name).join("、")} 待绑定 OpenCode
          </p>
          <p className="mt-1 text-[var(--dim)]">
            旧的直调接口已被接口方拦截、已下线（旧配置已归档保留，不再派活）。
            先到
            <button type="button" className="mx-1 font-medium text-[var(--accent)]" onClick={() => go("servers")}>OpenCode 服务器</button>
            添加服务器并点「测试连接」同步模型，再点下面角色的「编辑」选服务器和模型。
          </p>
        </div>
      )}
      {list.length <= 1 && (
        <div className="mb-4 rounded-xl border border-dashed border-[var(--border)] p-5 text-sm text-[var(--dim)]">
          现在只有经理一个人。先到
          <button type="button" className="mx-1 font-medium text-[var(--accent)]" onClick={() => go("servers")}>OpenCode 服务器</button>
          添加服务器并测试同步，再回来建角色（比如前端工程师、测试工程师），绑定服务器与模型、写好附加提示，拉进项目群就能派活。
        </div>
      )}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {list.map((r) => (
          <article key={r.id} className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
            <div className="flex items-center gap-3">
              <AnimalPreview kind={r.avatarKind} scarfColor={r.color} size={58} />
              <Avatar name={r.name} color={r.color} size={42} />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">
                  {r.name}
                  {r.isManager && <span className="ml-2 rounded bg-[var(--accent-soft)] px-1.5 py-0.5 text-xs text-[var(--accent)]">研发经理</span>}
                  {!r.enabled && <span className="ml-2 text-xs text-[var(--dim)]">已停用</span>}
                </p>
                <p className="truncate text-xs text-[var(--dim)]">
                  {r.title || "未设职位"} · 大厅形象 {AVATAR_LABEL[r.avatarKind] ?? r.avatarKind}
                </p>
              </div>
              <Badge text={presenceLabel(r)} status={effectivePresence(r)} />
            </div>
            <dl className="mt-3 space-y-1 text-xs text-[var(--dim)]">
              <div>
                {r.isManager
                  ? "驱动方式：Muse 本人（后台 Agent）"
                  : r.bound
                    ? <>OpenCode：{r.serverName} · {r.modelLabel || "服务器默认模型"}</>
                    : <span className="font-medium text-[var(--warn)]">待绑定 OpenCode（选服务器 + 模型）</span>}
              </div>
              {r.skills && <div className="line-clamp-2">擅长：{r.skills}</div>}
              {r.presenceNote && <div>当前：{r.presenceNote}</div>}
            </dl>
            <div className="mt-3 flex gap-1.5">
              <button type="button" className={btnGhost} onClick={() => setEditing(r)}>
                <Pencil size={14} /> {r.isManager || r.bound ? "编辑" : "绑定 OpenCode"}
              </button>
              {!r.isManager && (
                <button type="button" className={btnGhost} disabled={del.isPending}
                  aria-label={`删除角色 ${r.name}`} onClick={() => del.mutate(r.id)}>
                  <Trash2 size={14} /> 删除
                </button>
              )}
            </div>
          </article>
        ))}
      </div>
      {editing && (
        <RoleEditor
          role={editing === "new" ? null : editing}
          servers={servers.data?.servers ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => { setEditing(null); toast.success("角色已保存。"); invalidate(); }}
          goServers={() => { setEditing(null); go("servers"); }}
        />
      )}
    </div>
  );
}

function RoleEditor({
  role, servers, onClose, onSaved, goServers,
}: {
  role: Role | null; servers: OcServer[];
  onClose: () => void; onSaved: () => void; goServers: () => void;
}) {
  const [name, setName] = useState(role?.name ?? "");
  const [title, setTitle] = useState(role?.title ?? "");
  const [color, setColor] = useState(role?.color ?? ROLE_COLORS[1]!);
  const [avatarKind, setAvatarKind] = useState<string>(role?.avatarKind ?? "");
  const [serverId, setServerId] = useState<number | null>(role?.serverId ?? servers[0]?.id ?? null);
  const [modelValue, setModelValue] = useState(
    role?.modelId ? `${role.modelProviderId}/${role.modelId}` : "",
  );
  const [modelVariant, setModelVariant] = useState(role?.modelVariant ?? "");
  const [systemPrompt, setSystemPrompt] = useState(role?.systemPrompt ?? "");
  const [skills, setSkills] = useState(role?.skills ?? "");
  const [enabled, setEnabled] = useState(role?.enabled ?? true);
  const [error, setError] = useState("");
  const isManager = role?.isManager ?? false;
  const server = servers.find((srv) => srv.id === serverId) ?? null;
  const models = (server?.models ?? []).filter((m) => m.enabled);
  const modelInList = models.some((m) => `${m.providerID}/${m.modelID}` === modelValue);
  const selectedModel = models.find((m) => `${m.providerID}/${m.modelID}` === modelValue);
  const variants = selectedModel?.variants ?? [];
  const splitModel = () => {
    const v = modelValue.trim();
    if (!v) return { modelProviderId: "", modelId: "" };
    const i = v.indexOf("/");
    return i > 0
      ? { modelProviderId: v.slice(0, i), modelId: v.slice(i + 1) }
      : { modelProviderId: "", modelId: v };
  };
  const save = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: () => api.saveRole({
      id: role?.id ?? null, name: name.trim(), title, color,
      avatarKind: avatarKind as "" | "random" | "cow" | "frog" | "kangaroo" | "hippo",
      serverId: isManager ? null : serverId,
      ...splitModel(),
      modelVariant: modelVariant.trim(),
      systemPrompt, skills, enabled,
    }),
    onSuccess: onSaved,
    onError: async (e) => {
      if (!isOutcomeUnknown(e)) { toast.error(friendlyError(e)); return; }
      toast.info("保存请求超时，正在核对是否已保存…");
      try {
        const { roles } = await api.listRoles({});
        const m = splitModel();
        const landed = roles.find((r) =>
          (role ? r.id === role.id : r.name === name.trim()) &&
          r.title === title && r.color === color && r.skills === skills && r.systemPrompt === systemPrompt &&
          (isManager || (r.name === name.trim() && r.serverId === serverId &&
            r.modelProviderId === m.modelProviderId &&
            r.modelId === m.modelId && r.modelVariant === modelVariant.trim() && r.enabled === enabled)));
        if (landed) { onSaved(); return; }
      } catch { /* 核对也失败，按未确认处理 */ }
      toast.error("保存超时，未确认落库。填写内容还在，点「保存角色」重试即可。");
    },
  });
  return (
    <Modal title={role ? `编辑角色 · ${role.name}` : "新建角色"} onClose={onClose} wide>
      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="角色名称">
            <input aria-label="角色名称" className={inputCls} value={name} disabled={isManager}
              onChange={(e) => setName(e.target.value)} placeholder="比如：小前端" {...FIELDS.saveRole.name} />
          </Field>
          <Field label="职位">
            <input aria-label="职位" className={inputCls} value={title}
              onChange={(e) => setTitle(e.target.value)} placeholder="比如：前端工程师" {...FIELDS.saveRole.title} />
          </Field>
        </div>
        <div>
          <span className="mb-1 block text-sm font-medium">大厅形象颜色</span>
          <div className="flex gap-2">
            {ROLE_COLORS.map((c) => (
              <button key={c} type="button" aria-label={`颜色 ${c}`} aria-pressed={color === c}
                className={`h-9 w-9 rounded-full ${color === c ? "ring-2 ring-[var(--accent)] ring-offset-2 ring-offset-[var(--surface)]" : ""}`}
                style={{ background: c }} onClick={() => setColor(c)} />
            ))}
          </div>
        </div>
        <div>
          <span className="mb-1 block text-sm font-medium">大厅动物形象</span>
          <div className="grid grid-cols-4 gap-2" role="group" aria-label="大厅动物形象">
            {ANIMAL_KINDS.map((k) => (
              <button key={k} type="button" aria-label={`形象 ${AVATAR_LABEL[k]}`}
                aria-pressed={avatarKind === k} onClick={() => setAvatarKind(k)}
                className={`flex flex-col items-center gap-0.5 rounded-xl border px-1 py-2 text-xs ${
                  avatarKind === k
                    ? "border-[var(--accent)] bg-[var(--accent-soft)] font-medium"
                    : "border-[var(--border)] hover:bg-[var(--surface-2)]"
                }`}>
                <AnimalPreview kind={k} scarfColor={color} size={72} />
                {AVATAR_LABEL[k]}
              </button>
            ))}
          </div>
          <button type="button" aria-pressed={avatarKind === "" || avatarKind === "random"}
            onClick={() => setAvatarKind(role ? "random" : "")}
            className={`mt-2 rounded-lg border px-3 py-1.5 text-xs ${
              avatarKind === "" || avatarKind === "random"
                ? "border-[var(--accent)] bg-[var(--accent-soft)] font-medium"
                : "border-[var(--border)] hover:bg-[var(--surface-2)]"
            }`}>
            {role ? "重新随机分配" : "随机分配"}
          </button>
          <p className="mt-1 text-xs text-[var(--dim)]">
            新建角色默认随机分配（先把四种形象用上再重复），分配后固定不变；这里可以改选或重新随机。
          </p>
        </div>
        {!isManager && (
          <fieldset className="space-y-3 rounded-xl border border-[var(--border)] p-4">
            <legend className="px-1 text-sm font-semibold">绑定 OpenCode（服务器 + 模型）</legend>
            {servers.length === 0 ? (
              <p className="text-sm text-[var(--dim)]">
                还没有 OpenCode 服务器，
                <button type="button" className="font-medium text-[var(--accent)]" onClick={goServers}>先去添加并测试同步</button>
                ，角色才能真正执行任务。也可以先保存角色，之后再绑定。
              </p>
            ) : (
              <>
                <Field label="① 服务器">
                  <select aria-label="绑定服务器" className={inputCls}
                    value={serverId ?? ""}
                    onChange={(e) => {
                      setServerId(e.target.value ? Number(e.target.value) : null);
                      setModelValue(""); setModelVariant("");
                    }}>
                    <option value="">暂不绑定</option>
                    {servers.map((srv) => (
                      <option key={srv.id} value={srv.id}>
                        {srv.name}{srv.version ? ` · OpenCode ${srv.version}` : ""}{srv.enabled ? "" : "（已停用）"}
                      </option>
                    ))}
                  </select>
                </Field>
                {server && (
                  <>
                    <Field label="② 模型（大脑，可不选则用服务器默认模型）"
                      hint={models.length
                        ? "从服务器已配置的模型里选，格式 provider/model；也可以手动填写。"
                        : "这台服务器还没同步到模型，先到「OpenCode 服务器」点测试连接；也可以手动填写 provider/model。"}>
                      <select aria-label="绑定模型" className={inputCls}
                        value={modelValue === "" ? "" : modelInList ? modelValue : "__manual"}
                        onChange={(e) => {
                          setModelValue(e.target.value === "__manual" ? "" : e.target.value);
                          setModelVariant("");
                        }}>
                        <option value="">用服务器默认模型</option>
                        <option value="__manual">手动填写 provider/model…</option>
                        {models.map((m) => (
                          <option key={`${m.providerID}/${m.modelID}`} value={`${m.providerID}/${m.modelID}`}>
                            {m.name}（{m.providerID}/{m.modelID}）
                          </option>
                        ))}
                      </select>
                    </Field>
                    {modelValue !== "" && !modelInList && (
                      <Field label="模型（手动填写，provider/model）">
                        <input aria-label="模型手动填写" className={inputCls} value={modelValue}
                          onChange={(e) => setModelValue(e.target.value)}
                          placeholder="比如：console-agentrouter/deepseek-v4.1-flash" />
                      </Field>
                    )}
                    {modelValue !== "" && (
                      <Field label="推理档位 variant（可选）"
                        hint={variants.length ? `这个模型可选：${variants.join("、")}` : "留空用模型默认档位。"}>
                        {variants.length ? (
                          <select aria-label="推理档位" className={inputCls} value={modelVariant}
                            onChange={(e) => setModelVariant(e.target.value)}>
                            <option value="">默认档位</option>
                            {variants.map((v) => <option key={v} value={v}>{v}</option>)}
                          </select>
                        ) : (
                          <input aria-label="推理档位" className={inputCls} value={modelVariant}
                            onChange={(e) => setModelVariant(e.target.value)} placeholder="留空即可" {...FIELDS.saveRole.modelVariant} />
                        )}
                      </Field>
                    )}
                  </>
                )}
              </>
            )}
          </fieldset>
        )}
        <Field label="擅长领域" hint="经理按这个分派任务，写具体点，比如「React 界面、CSS 布局、无障碍」。">
          <input aria-label="擅长领域" className={inputCls} value={skills}
            onChange={(e) => setSkills(e.target.value)} {...FIELDS.saveRole.skills} placeholder="这个角色最擅长什么" />
        </Field>
        <Field label="角色附加提示" hint="派活时拼进 OpenCode 任务上下文。不要把密码或 API Key 写进这里。">
          <textarea aria-label="角色附加提示" className={inputCls} rows={5} value={systemPrompt}
            onChange={(e) => setSystemPrompt(e.target.value)} {...FIELDS.saveRole.systemPrompt}
            placeholder="比如：你是一名资深前端工程师，改代码前先看现有实现，改完跑构建验证，注重移动端体验……" />
        </Field>
        {!isManager && (
          <label className="flex cursor-pointer items-center gap-2 text-sm">
            <input type="checkbox" aria-label="启用这个角色" className="h-5 w-5 accent-[var(--accent)]"
              checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            启用这个角色（停用后经理不会派活给它）
          </label>
        )}
        {error && <p role="alert" className="text-sm text-[var(--bad)]">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={btnGhost} onClick={onClose}>取消</button>
          <button type="button" className={btnPrimary} disabled={save.isPending}
            onClick={() => {
              if (!name.trim()) { setError("请先填角色名称。"); return; }
              setError("");
              save.mutate();
            }}>
            {save.isPending ? "保存中…" : "保存角色"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/* ---------------- OpenCode 服务器 ---------------- */
export function ServersPage() {
  const invalidate = useInvalidate(["servers", "roles", "bootstrap", "hall", "logs"]);
  const servers = useQuery({ queryKey: ["servers"], queryFn: () => api.listServers({}), placeholderData: keepPreviousData });
  const [editing, setEditing] = useState<OcServer | "new" | null>(null);
  const del = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: (id: number) => api.deleteServer({ id }),
    onSuccess: () => { toast.success("服务器已删除，绑定它的角色变为待绑定 OpenCode。"); invalidate(); },
    onError: (e) => toast.error(`删除失败：${friendlyError(e)}`),
  });
  const list = servers.data?.servers ?? [];
  const mutateDel = del.mutate;
  const onEdit = useCallback((srv: OcServer) => setEditing(srv), []);
  const onDelete = useCallback((id: number) => mutateDel(id), [mutateDel]);
  return (
    <div className="p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">OpenCode 服务器</h2>
        <span className="text-sm text-[var(--dim)]">
          角色在你的 OpenCode 服务器上真正读代码、改文件、跑命令。密码掩码显示，点复制取原文。
        </span>
        <span className="flex-1" />
        <button type="button" className={btnPrimary} onClick={() => setEditing("new")}>
          <Plus size={16} /> 添加服务器
        </button>
      </div>
      {servers.isError && list.length === 0 && (
        <p role="alert" className="mb-3 text-sm text-[var(--bad)]">服务器列表加载失败，正在自动重试…</p>
      )}
      {list.length === 0 && !servers.isPending && !servers.isError && (
        <div className="rounded-xl border border-dashed border-[var(--border)] p-6 text-sm leading-6 text-[var(--dim)] sm:p-10">
          <p className="text-base font-medium text-[var(--text)]">还没有 OpenCode 服务器</p>
          <p className="mt-2">
            你已经在 8G 服务器装了 OpenCode v2.7.0。添加前确认三件事：
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            <li>服务器已启动并设了固定密码（启动时设 <code>OPENCODE_SERVER_PASSWORD</code>，用户名固定是 opencode）；没设的话重启后密码会变。</li>
            <li>地址要能从云端连到：给它加 HTTPS 反代或隧道后填 https 地址，不要把 4096 端口裸奔公网，也不要填 127.0.0.1（那是空间后端自己）。</li>
            <li>模型先在 OpenCode 服务器上配好，这里只能选服务器上已有的。</li>
          </ul>
          <p className="mt-2">填好地址和密码保存后，点「测试连接」同步模型，再到「角色管理」给角色绑定。</p>
        </div>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        {list.map((srv) => (
          <ServerCard key={srv.id} srv={srv}
            onEdit={onEdit}
            onDelete={onDelete}
            invalidate={invalidate} />
        ))}
      </div>
      {editing && (
        <ServerEditor
          server={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onSaved={(warning) => {
            setEditing(null);
            if (warning) toast.info(warning);
            else toast.success("服务器已保存。建议点「测试连接」同步模型。");
            invalidate();
          }}
        />
      )}
    </div>
  );
}

const ServerCard = memo(function ServerCard({
  srv, onEdit, onDelete, invalidate,
}: {
  srv: OcServer; onEdit: (srv: OcServer) => void; onDelete: (id: number) => void;
  invalidate: () => void;
}) {
  const [showCatalog, setShowCatalog] = useState(false);
  const test = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: () => api.testServer({ id: srv.id }),
    onSuccess: (r) => {
      if (r.ok) toast.success(`${r.message}（${r.latencyMs}ms）`);
      else toast.error(`${r.message}（${r.latencyMs}ms）`);
      invalidate();
    },
    onError: (e) => toast.error(`测试失败：${friendlyError(e)}`),
  });
  const copy = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: () => api.revealServerPassword({ id: srv.id }),
    onSuccess: async (r) => {
      try {
        await navigator.clipboard.writeText(r.password);
        toast.success(`服务器「${srv.name}」的密码已复制到剪贴板。`);
      } catch {
        toast.error("剪贴板写入失败，浏览器可能拦截了，请重试。");
      }
    },
    onError: (e) => toast.error(`复制失败：${friendlyError(e)}`),
  });
  return (
    <article className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="min-w-0 font-semibold break-words">{srv.name}</h3>
        <Badge text={srv.enabled ? "已启用" : "已停用"} status={srv.enabled ? "done" : "idle"} />
        {!srv.hasPassword && <Badge text="待填写密码" status="waiting_approval" />}
        {srv.version && <Badge text={`OpenCode ${srv.version}`} status="running" />}
        {srv.lastTestStatus && (
          <Badge text={srv.lastTestStatus === "ok" ? "上次测试通过" : "上次测试失败"}
            status={srv.lastTestStatus === "ok" ? "done" : "failed"} />
        )}
      </div>
      <dl className="mt-3 space-y-1.5 text-sm">
        <div className="flex gap-2"><dt className="w-24 shrink-0 text-[var(--dim)]">服务器地址</dt>
          <dd className="min-w-0 truncate">{srv.baseUrl}</dd></div>
        <div className="flex items-center gap-2">
          <dt className="w-24 shrink-0 text-[var(--dim)]">密码</dt>
          <dd className="tnum flex items-center gap-2">
            <KeyRound size={14} aria-hidden /> {srv.passwordMasked}
            <button type="button" className={btnGhost} disabled={copy.isPending || !srv.hasPassword}
              aria-label={`复制服务器 ${srv.name} 的密码原文`}
              onClick={() => copy.mutate()}>
              <Copy size={14} /> 复制原文
            </button>
          </dd>
        </div>
        <div className="flex gap-2"><dt className="w-24 shrink-0 text-[var(--dim)]">默认工作目录</dt>
          <dd className="min-w-0 truncate">{srv.defaultDirectory || "未设置（用服务器默认目录，群里也可单独设）"}</dd></div>
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--dim)]">
          <span className="tnum">并发 {srv.concurrency}</span>
          <span className="tnum">任务超时 {srv.timeoutSecs}s</span>
          <span className="tnum">已同步模型 {srv.models.length} 个</span>
          {srv.lastSyncAt && <span className="tnum">同步于 {fmtTime(srv.lastSyncAt)}</span>}
        </div>
        {!srv.hasPassword && (
          <p className="text-xs font-medium text-[var(--warn)]">
            待填写密码：点「编辑」填入这台 OpenCode 服务器的密码（启动时 OPENCODE_SERVER_PASSWORD 设的那个），保存后点「测试连接」同步模型，再给角色绑定。
          </p>
        )}
        {srv.lastTestStatus === "error" && srv.lastTestMessage && srv.hasPassword && (
          <p className="text-xs text-[var(--bad)]">{srv.lastTestMessage}</p>
        )}
      </dl>
      {srv.models.length > 0 && (
        <>
          <button type="button" className="mt-2 text-xs font-medium text-[var(--accent)]"
            aria-expanded={showCatalog} onClick={() => setShowCatalog((v) => !v)}>
            {showCatalog ? "收起模型列表" : "查看已同步的模型"}
          </button>
          {showCatalog && (
            <div className="mt-2 space-y-2 rounded-lg bg-[var(--surface-2)] p-3 text-xs leading-5">
              <p><span className="font-medium">模型：</span>
                {srv.models.map((m) => `${m.providerID}/${m.modelID}`).join("、") || "无"}</p>
            </div>
          )}
        </>
      )}
      <div className="mt-3 flex flex-wrap gap-1.5">
        <button type="button" className={btnGhost} disabled={test.isPending} onClick={() => test.mutate()}>
          {test.isPending ? <Loader2 size={14} className="animate-spin" /> : <PlugZap size={14} />}
          {test.isPending ? "测试中…" : "测试连接"}
        </button>
        <button type="button" className={btnGhost} onClick={() => onEdit(srv)}>
          <Pencil size={14} /> 编辑
        </button>
        <button type="button" className={btnGhost} aria-label={`删除服务器 ${srv.name}`} onClick={() => onDelete(srv.id)}>
          <Trash2 size={14} /> 删除
        </button>
      </div>
    </article>
  );
});

function ServerEditor({
  server, onClose, onSaved,
}: { server: OcServer | null; onClose: () => void; onSaved: (warning: string) => void }) {
  const [name, setName] = useState(server?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(server?.baseUrl ?? "");
  const [password, setPassword] = useState("");
  const [defaultDirectory, setDefaultDirectory] = useState(server?.defaultDirectory ?? "");
  const [concurrency, setConcurrency] = useState(server?.concurrency ?? 2);
  const [timeoutSecs, setTimeoutSecs] = useState(server?.timeoutSecs ?? 900);
  const [enabled, setEnabled] = useState(server?.enabled ?? true);
  const [error, setError] = useState("");
  const httpWarning = (() => {
    try {
      const u = new URL(baseUrl.trim());
      const host = u.hostname.toLowerCase();
      const local = host === "localhost" || host.endsWith(".local") ||
        /^127\./.test(host) || /^10\./.test(host) || /^192\.168\./.test(host) ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(host);
      return u.protocol === "http:" && !local
        ? "这是公网 http 地址：密码和代码内容会明文传输。建议加 HTTPS 反代或隧道后填 https 地址。"
        : "";
    } catch { return ""; }
  })();
  const save = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: () => api.saveServer({
      id: server?.id ?? null, name: name.trim(), baseUrl: baseUrl.trim(),
      password, defaultDirectory: defaultDirectory.trim(),
      concurrency, timeoutSecs, enabled,
    }),
    onSuccess: (r) => onSaved(r.warning),
    onError: async (e) => {
      if (!isOutcomeUnknown(e)) { toast.error(friendlyError(e)); return; }
      const normDir = (d: string) => {
        const parts: string[] = [];
        for (const seg of d.trim().split("/")) {
          if (!seg || seg === ".") continue;
          if (seg === "..") parts.pop(); else parts.push(seg);
        }
        return d.trim() ? `/${parts.join("/")}` : "";
      };
      const changedOther = !server ||
        server.name !== name.trim() || server.baseUrl !== baseUrl.trim().replace(/\/+$/, "") ||
        server.defaultDirectory !== normDir(defaultDirectory) ||
        server.concurrency !== concurrency || server.timeoutSecs !== timeoutSecs ||
        server.enabled !== enabled;
      if (password && !changedOther) {
        toast.error("保存请求超时，无法确认新密码是否已更新。再点一次「保存服务器」即可，重复保存无副作用。");
        return;
      }
      toast.info("保存请求超时，正在核对是否已保存…");
      try {
        const { servers } = await api.listServers({});
        const landed = servers.find((srv) =>
          (server ? srv.id === server.id : srv.name === name.trim()) &&
          srv.name === name.trim() &&
          srv.baseUrl === baseUrl.trim().replace(/\/+$/, "") &&
          srv.defaultDirectory === normDir(defaultDirectory) &&
          srv.concurrency === concurrency && srv.timeoutSecs === timeoutSecs &&
          srv.enabled === enabled);
        if (landed) { onSaved(""); return; }
      } catch { /* 核对也失败，按未确认处理 */ }
      toast.error("保存超时，未确认落库。填写内容还在，点「保存服务器」重试即可。");
    },
  });
  const num = (v: string, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fallback;
  };
  return (
    <Modal title={server ? `编辑服务器 · ${server.name}` : "添加 OpenCode 服务器"} onClose={onClose} wide>
      <div className="space-y-4">
        <Field label="服务器名称">
          <input aria-label="服务器名称" className={inputCls} value={name} {...FIELDS.saveServer.name}
            onChange={(e) => setName(e.target.value)} placeholder="比如：8G 服务器" />
        </Field>
        <Field label="服务器地址"
          hint="只填到域名/IP 和端口，不要带 /api。空间后端在云端，要填能公网连到的地址（建议 HTTPS 反代或隧道），不要填 127.0.0.1。">
          <input aria-label="服务器地址" className={inputCls} value={baseUrl} {...FIELDS.saveServer.baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://oc.example.com" inputMode="url" />
        </Field>
        {httpWarning && <p role="alert" className="text-sm text-[var(--warn)]">{httpWarning}</p>}
        <Field label="密码"
          hint={server
            ? "留空表示不改原来的密码。用户名固定 opencode；密码只存服务端，界面掩码显示。"
            : "OpenCode 启动时 OPENCODE_SERVER_PASSWORD 设的密码，用户名固定 opencode。只存服务端，界面掩码显示，可点复制取原文。"}>
          <input aria-label="服务器密码" className={inputCls} value={password} {...FIELDS.saveServer.password}
            onChange={(e) => setPassword(e.target.value)} placeholder="服务器密码" type="password" autoComplete="off" />
        </Field>
        <Field label="默认工作目录"
          hint="服务器上的绝对路径，角色干活的默认目录；保存时会自动检查，没有这个目录会自动创建（mkdir -p）。项目群里可以单独设自己的目录覆盖它。留空用 OpenCode 服务器的默认目录。">
          <input aria-label="默认工作目录" className={inputCls} value={defaultDirectory} {...FIELDS.saveServer.defaultDirectory}
            onChange={(e) => setDefaultDirectory(e.target.value)} placeholder="服务器上的绝对路径，比如 /srv/projects" />
        </Field>
        <div className="grid grid-cols-2 gap-4">
          <Field label="并发任务数">
            <input aria-label="并发任务数" className={inputCls} {...FIELDS.saveServer.concurrency}
              value={concurrency} onChange={(e) => setConcurrency(num(e.target.value, 2))} />
          </Field>
          <Field label="任务超时（秒）">
            <input aria-label="任务超时秒" className={inputCls} {...FIELDS.saveServer.timeoutSecs}
              value={timeoutSecs} onChange={(e) => setTimeoutSecs(num(e.target.value, 900))} />
          </Field>
        </div>
        <label className="flex cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" aria-label="启用这台服务器" className="h-5 w-5 accent-[var(--accent)]"
            checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
          启用这台服务器
        </label>
        {error && <p role="alert" className="text-sm text-[var(--bad)]">{error}</p>}
        <div className="flex justify-end gap-2">
          <button type="button" className={btnGhost} onClick={onClose}>取消</button>
          <button type="button" className={btnPrimary} disabled={save.isPending}
            onClick={() => {
              if (!name.trim()) { setError("请填服务器名称。"); return; }
              if (!baseUrl.trim()) { setError("请填服务器地址。"); return; }
              setError("");
              save.mutate();
            }}>
            {save.isPending ? "保存中…" : "保存服务器"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

/* ---------------- 运行日志 ---------------- */
const LOG_KINDS: { value: string | null; label: string }[] = [
  { value: null, label: "全部" },
  { value: "model_call", label: "OpenCode 执行" },
  { value: "manager", label: "经理调度" },
  { value: "task_step", label: "任务步骤" },
  { value: "provider_test", label: "服务器测试" },
  { value: "key_copy", label: "密码复制审计" },
];

export function LogsPage() {
  const [kind, setKind] = useState<string | null>(null);
  const logs = useQuery({
    queryKey: ["logs", kind],
    queryFn: () => api.listLogs({ kind, limit: 150 }),
    refetchInterval: 6000, placeholderData: keepPreviousData,
  });
  const list = logs.data?.logs ?? [];
  return (
    <div className="p-4 sm:p-6">
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="text-lg font-semibold">运行日志</h2>
        <span className="text-sm text-[var(--dim)]">每次 OpenCode 执行与任务步骤都可查；不记录服务器密码与 API Key。</span>
      </div>
      <div className="mb-4 flex flex-wrap gap-1.5" role="tablist" aria-label="日志类型筛选">
        {LOG_KINDS.map((k) => (
          <button key={k.label} type="button" role="tab" aria-selected={kind === k.value}
            className={`rounded-full border px-3 py-1.5 text-sm ${
              kind === k.value
                ? "border-[var(--accent)] bg-[var(--accent-soft)] font-medium"
                : "border-[var(--border)] bg-[var(--surface)]"
            }`}
            onClick={() => setKind(k.value)}>
            {k.label}
          </button>
        ))}
      </div>
      {logs.isError && list.length === 0 && (
        <p role="alert" className="mb-3 text-sm text-[var(--bad)]">日志加载失败，正在自动重试…</p>
      )}
      {list.length === 0 && !logs.isPending && !logs.isError && (
        <div className="rounded-xl border border-dashed border-[var(--border)] p-10 text-center text-[var(--dim)]">
          还没有这类日志。发一条需求或测试一次服务器，这里就会有记录。
        </div>
      )}
      <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        {list.map((l, i) => (
          <div key={l.id}
            className={`flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3 text-sm ${i ? "border-t border-[var(--border)]" : ""}`}>
            <span className="tnum shrink-0 text-xs text-[var(--dim)]">{fmtTime(l.createdAt)}</span>
            <Badge text={LOG_KINDS.find((k) => k.value === l.kind)?.label ?? l.kind}
              status={l.status === "ok" || l.status === "done" ? "done" : l.status} />
            <span className="min-w-0 flex-1 break-words">{l.message}</span>
            <span className="tnum shrink-0 text-xs text-[var(--dim)]">
              {[l.roleName, l.model, l.durationMs != null ? `${(l.durationMs / 1000).toFixed(1)}s` : "",
                l.totalTokens != null ? `${l.totalTokens} tokens` : ""].filter(Boolean).join(" · ")}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ---------------- 系统设置 ---------------- */
const LOGO_ACCEPT = "image/png,image/jpeg,image/webp,image/svg+xml";
const LOGO_MAX_BYTES = 2 * 1024 * 1024;

export function SettingsPage({ autoDispatch, siteName, siteLogoVersion, logoUrl }: {
  autoDispatch: boolean; siteName: string; siteLogoVersion: number; logoUrl: string | null;
}) {
  const invalidate = useInvalidate(["bootstrap"]);
  const save = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: (v: boolean) => api.saveSettings({ autoDispatch: v }),
    onSuccess: () => { toast.success("设置已保存。"); invalidate(); },
    onError: async (e, v) => {
      if (isOutcomeUnknown(e)) {
        toast.info("保存请求超时，正在核对是否已保存…");
        try {
          const boot = await api.getBootstrap({});
          if (boot.autoDispatch === v) {
            toast.success("设置已保存（超时后已核对落库）。");
            invalidate();
            return;
          }
        } catch { /* 核对也失败，按未确认处理 */ }
        toast.error("保存超时，未确认落库。再点一次上面的选项重试。");
        invalidate();
        return;
      }
      toast.error(`保存失败：${friendlyError(e)}`);
    },
  });

  // ----- 站点外观：网站名称 + LOGO -----
  const [nameInput, setNameInput] = useState(siteName);
  const [nameError, setNameError] = useState("");
  const prevSiteName = useRef(siteName);
  useEffect(() => {
    // 服务端站名变了且用户没在改输入框时同步过来，不覆盖正在输入的内容
    if (prevSiteName.current !== siteName) {
      setNameInput((cur) => (cur === prevSiteName.current ? siteName : cur));
      prevSiteName.current = siteName;
    }
  }, [siteName]);
  const saveName = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: (v: string) => api.saveSiteName({ siteName: v }),
    onSuccess: (r) => {
      prevSiteName.current = r.siteName;
      setNameInput(r.siteName);
      setNameError("");
      toast.success("网站名称已保存。");
      invalidate();
    },
    onError: (e) => toast.error(`保存失败：${friendlyError(e)}`),
  });
  const submitName = (v: string) => {
    const trimmed = v.trim();
    if (!trimmed) { setNameError("网站名称不能为空，填一个名字再保存。"); return; }
    setNameError("");
    saveName.mutate(trimmed);
  };

  const [logoPreview, setLogoPreview] = useState<string | null>(null);
  const logoInputRef = useRef<HTMLInputElement>(null);
  useEffect(() => () => {
    if (logoPreview) URL.revokeObjectURL(logoPreview);
  }, [logoPreview]);
  const uploadLogo = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: async (file: File) => {
      const { dataBase64 } = await fileToBase64(file);
      return api.uploadSiteLogo({
        mime: file.type as "image/png" | "image/jpeg" | "image/webp" | "image/svg+xml",
        dataBase64,
      });
    },
    onSuccess: () => {
      toast.success("LOGO 已更新。");
      invalidate();
    },
    onError: (e) => {
      setLogoPreview(null);
      toast.error(`LOGO 上传失败：${friendlyError(e)}`);
    },
  });
  const resetLogo = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: () => api.resetSiteLogo({}),
    onSuccess: () => {
      setLogoPreview(null);
      toast.success("已恢复默认 LOGO。");
      invalidate();
    },
    onError: (e) => toast.error(`恢复失败：${friendlyError(e)}`),
  });
  const onPickLogo = (file: File | undefined) => {
    if (!file) return;
    if (!LOGO_ACCEPT.split(",").includes(file.type)) {
      toast.error("LOGO 只支持 png、jpg、webp、svg 图片。");
      return;
    }
    if (file.size > LOGO_MAX_BYTES) {
      toast.error("LOGO 图片不能超过 2MB，压缩一下再传。");
      return;
    }
    setLogoPreview(URL.createObjectURL(file));
    uploadLogo.mutate(file);
  };

  return (
    <div className="mx-auto max-w-2xl p-4 sm:p-6">
      <h2 className="mb-4 text-lg font-semibold">系统设置</h2>
      <section aria-label="站点外观" className="mb-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h3 className="font-semibold">站点外观</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          网站名称和 LOGO 会同步到侧边栏、顶部状态栏和浏览器标签，刷新和换设备都保留。
        </p>
        <div className="mt-4 flex items-start gap-4">
          <div className="shrink-0 text-center">
            {logoPreview ? (
              <img src={logoPreview} alt="新 LOGO 预览"
                className="h-16 w-16 rounded-xl bg-[var(--surface-2)] object-contain" />
            ) : (
              <SiteLogo url={logoUrl} size={64} />
            )}
            <p className="mt-1.5 text-xs text-[var(--dim)]">
              {uploadLogo.isPending ? "上传中…" : siteLogoVersion > 0 || logoPreview ? "当前 LOGO" : "默认 LOGO"}
            </p>
          </div>
          <div className="min-w-0 flex-1 space-y-3">
            <div>
              <label htmlFor="site-name" className="mb-1 block text-sm font-medium">网站名称</label>
              <div className="flex flex-wrap gap-2">
                <input id="site-name" aria-label="网站名称" className={`${inputCls} min-w-0 flex-1`}
                  value={nameInput} placeholder={DEFAULT_SITE_NAME}
                  {...FIELDS.saveSiteName.siteName}
                  onChange={(e) => { setNameInput(e.target.value); setNameError(""); }}
                  onKeyDown={(e) => { if (e.key === "Enter") submitName(nameInput); }} />
                <button type="button" className={btnPrimary}
                  disabled={saveName.isPending || nameInput.trim() === siteName}
                  onClick={() => submitName(nameInput)}>
                  {saveName.isPending ? "保存中…" : "保存名称"}
                </button>
                {siteName !== DEFAULT_SITE_NAME && (
                  <button type="button" className={btnGhost} disabled={saveName.isPending}
                    onClick={() => submitName(DEFAULT_SITE_NAME)}>
                    恢复默认名称
                  </button>
                )}
              </div>
              {nameError && <p role="alert" className="mt-1 text-sm text-[var(--bad)]">{nameError}</p>}
            </div>
            <div>
              <span className="mb-1 block text-sm font-medium">LOGO 图片</span>
              <div className="flex flex-wrap gap-2">
                <input ref={logoInputRef} type="file" accept={LOGO_ACCEPT} className="hidden"
                  aria-label="选择 LOGO 图片"
                  onChange={(e) => { onPickLogo(e.target.files?.[0]); e.target.value = ""; }} />
                <button type="button" className={btnGhost} disabled={uploadLogo.isPending}
                  onClick={() => logoInputRef.current?.click()}>
                  <Upload size={16} aria-hidden />
                  {uploadLogo.isPending ? "上传中…" : "上传 LOGO"}
                </button>
                <button type="button" className={btnGhost}
                  disabled={resetLogo.isPending || (siteLogoVersion === 0 && !logoPreview)}
                  onClick={() => resetLogo.mutate()}>
                  <RotateCcw size={16} aria-hidden />
                  恢复默认 LOGO
                </button>
              </div>
              <p className="mt-1 text-xs text-[var(--dim)]">
                支持 png、jpg、webp、svg，最大 2MB；方形图片效果最好，显示时居中完整呈现不裁切。
              </p>
            </div>
          </div>
        </div>
      </section>
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5">
        <h3 className="font-semibold">需求分派方式</h3>
        <p className="mt-1 text-sm text-[var(--dim)]">
          你发布需求、附件解析成特征卡之后，经理怎么往下走。
        </p>
        <div className="mt-4 space-y-2">
          {[
            { v: true, t: "解析后自动分派", d: "经理拆完任务直接派给角色执行，完成后汇总给你验收。省事，适合日常需求。" },
            { v: false, t: "确认后分派", d: "经理先在群里发拆解方案和拟派角色，你回复确认后才执行。适合重要或不确定的需求。" },
          ].map((opt) => (
            <label key={opt.t}
              className={`flex cursor-pointer gap-3 rounded-xl border p-4 ${
                autoDispatch === opt.v ? "border-[var(--accent)] bg-[var(--accent-soft)]" : "border-[var(--border)]"
              }`}>
              <input type="radio" name="dispatch" aria-label={opt.t} className="mt-1 h-5 w-5 accent-[var(--accent)]"
                checked={autoDispatch === opt.v} disabled={save.isPending}
                onChange={() => save.mutate(opt.v)} />
              <span>
                <span className="block font-medium">{opt.t}</span>
                <span className="mt-0.5 block text-sm text-[var(--dim)]">{opt.d}</span>
              </span>
            </label>
          ))}
        </div>
      </section>
      <section className="mt-4 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 text-sm leading-6">
        <h3 className="font-semibold">这个空间怎么工作</h3>
        <ul className="mt-2 list-disc space-y-1 pl-5 text-[var(--dim)]">
          <li>研发经理只有 Aegis 一个（Muse 本人，后台 Agent 触发），负责拆任务、调度、评审和落地。</li>
          <li>外部角色在你的 OpenCode 服务器上执行（绑定服务器 + 模型），真读代码、改文件、跑命令；需要权限时群里弹审批卡由你批准，停止按钮会中断会话。</li>
          <li>图片、视频、音频先由经理解析成特征卡和结构化特征包，再随任务发给角色；原文件保留在群里。</li>
          <li>OpenCode 服务器密码只存服务端，界面掩码显示，点「复制原文」才取回；密码与模型 API Key 不进群聊和日志（Key 存在 OpenCode 服务器上）。</li>
          <li>旧的 OpenAI 直调接口已被接口方拦截、已下线；旧配置归档保留在数据库里，不再展示、不再派活。每个项目群可设自己的工作目录。</li>
        </ul>
      </section>
    </div>
  );
}
