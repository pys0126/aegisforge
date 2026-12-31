import { useEffect, type ReactNode } from "react";
import { Building2, X } from "lucide-react";
import type { ApiResponse } from "./api";
import { api } from "./api";

export type Role = ApiResponse<typeof api, "listRoles">["roles"][number];
export type OcServer = ApiResponse<typeof api, "listServers">["servers"][number];
export type Task = ApiResponse<typeof api, "listTasks">["tasks"][number];
export type GroupSummary = ApiResponse<typeof api, "listGroups">["groups"][number];
export type GroupData = ApiResponse<typeof api, "getGroup">;
export type Message = GroupData["messages"][number];
export type Attachment = NonNullable<Message["attachment"]>;

export const AVATAR_LABEL: Record<string, string> = {
  cow: "小牛", frog: "青蛙", kangaroo: "袋鼠", hippo: "小河马",
};
export const AVATAR_COLOR: Record<string, string> = {
  cow: "#f7c948", frog: "#f8d84e", kangaroo: "#ffb81c", hippo: "#f68b1f",
};

export const PRESENCE_LABEL: Record<string, string> = {
  idle: "空闲", parsing: "解析资料", thinking: "思考中", working: "执行中",
  meeting: "开会分派", reviewing: "等待评审", waiting_approval: "等待审批", error: "出错了", done: "刚完成",
};

// 开会参会成员的真实 presence 仍是 idle/done（派活语义不变），
// 但人在会议区：名牌/徽标/状态点按「开会中」展示，与大厅站位同步。
export function effectivePresence(
  role: Pick<Role, "presenceStatus" | "inMeeting">,
): string {
  return role.inMeeting &&
    (role.presenceStatus === "idle" || role.presenceStatus === "done")
    ? "meeting" : role.presenceStatus;
}
export function presenceLabel(
  role: Pick<Role, "presenceStatus" | "inMeeting" | "isManager">,
): string {
  if (role.inMeeting && !role.isManager &&
      (role.presenceStatus === "idle" || role.presenceStatus === "done")) {
    return "开会中";
  }
  return PRESENCE_LABEL[role.presenceStatus] ?? role.presenceStatus;
}
export const TASK_LABEL: Record<string, string> = {
  pending_analysis: "待分析", decomposed: "已拆解", queued: "排队", parsing: "解析中",
  running: "执行中", review: "待评审", rework: "返工", acceptance: "待验收",
  done: "已完成", failed: "失败", stopped: "已停止",
};
export const FEATURE_LABEL: Record<string, string> = {
  pending: "待解析", parsing: "解析中", done: "已解析", partial: "部分解析",
  failed: "解析失败", confirmed: "已确认",
};

export function statusColor(status: string): string {
  if (["running", "working", "parsing", "thinking", "meeting"].includes(status)) return "var(--accent)";
  if (["review", "acceptance", "reviewing", "waiting_approval", "rework", "partial"].includes(status)) return "var(--warn)";
  if (["done", "ok", "confirmed"].includes(status)) return "var(--ok)";
  if (["failed", "error", "stopped"].includes(status)) return "var(--bad)";
  return "var(--dim)";
}

export function statusHex(status: string): string {
  switch (status) {
    case "working": case "parsing": case "thinking": case "meeting": return "#6cb6e8";
    case "reviewing":
    case "waiting_approval": return "#e3b34e";
    case "done": return "#4cc38a";
    case "error": return "#f08a7a";
    default: return "#9db0c1";
  }
}

export function Badge({ text, status }: { text: string; status: string }) {
  const c = statusColor(status);
  return (
    <span
      className="inline-flex h-5 shrink-0 items-center gap-1 self-center rounded-full px-2 text-xs leading-none font-medium whitespace-nowrap"
      style={{ color: c, background: `color-mix(in srgb, ${c} 12%, transparent)` }}
    >
      <span className="inline-block h-1.5 w-1.5 rounded-full" style={{ background: c }} aria-hidden />
      {text}
    </span>
  );
}

export function Avatar({ name, color, size = 36 }: { name: string; color: string; size?: number }) {
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white"
      style={{ width: size, height: size, background: color, fontSize: size * 0.42 }}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function Modal({
  title, onClose, children, wide,
}: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#0a121a]/60 p-0 sm:items-center sm:p-4"
      role="dialog" aria-modal="true" aria-label={title}
      onClick={onClose}
    >
      <div
        className={`max-h-[92dvh] w-full overflow-y-auto rounded-t-2xl bg-[var(--surface)] p-5 shadow-xl sm:rounded-2xl ${wide ? "sm:max-w-2xl" : "sm:max-w-lg"}`}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button type="button" aria-label="关闭" onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full hover:bg-[var(--surface-2)]">
            <X size={18} />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1 block text-sm font-medium">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-xs text-[var(--dim)]">{hint}</span> : null}
    </label>
  );
}

export const inputCls =
  "w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm text-[var(--text)] placeholder:text-[var(--dim)]";
export const btnPrimary =
  "inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)] disabled:opacity-50";
export const btnGhost =
  "inline-flex items-center justify-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-sm font-medium disabled:opacity-50";
export const btnDanger =
  "inline-flex items-center justify-center gap-1.5 rounded-lg bg-[var(--bad)] px-3 py-2 text-sm font-medium text-[var(--on-bad)] disabled:opacity-50";

export function fmtTime(iso: string): string {
  const d = new Date(iso);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  const hm = d.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  return sameDay ? hm : `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

export function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export const DEFAULT_SITE_NAME = "研发中心";

// 站点 LOGO：上传过就显示图片（方形 contain），没上传显示默认标记。
export function SiteLogo({ url, size = 36 }: { url: string | null; size?: number }) {
  if (url) {
    return (
      <img src={url} alt="" style={{ width: size, height: size }}
        className="shrink-0 rounded-lg bg-[var(--surface-2)] object-contain" />
    );
  }
  return (
    <span aria-hidden style={{ width: size, height: size }}
      className="inline-flex shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
      <Building2 size={Math.round(size * 0.58)} />
    </span>
  );
}
