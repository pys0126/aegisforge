// 顶部吐司：全空间统一的操作反馈（成功/失败/信息）。
// 以前各页面把「群已删除。」「角色已保存。」之类提示嵌在页面里占一行，
// 出现/消失都会把下面的内容顶来顶去；现在统一走这里：
// 固定在顶部居中滑入、自动消失、多条排队堆叠，不引起布局抖动，
// 也不重置滚动/草稿/轮询状态（组件只挂在 App 根部一次）。
import { useEffect, useState } from "react";
import { CheckCircle2, Info, X, XCircle } from "lucide-react";

export type ToastKind = "success" | "error" | "info";

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
  /** 正在退场（播放滑出动画），动画结束才真正移除 */
  leaving: boolean;
}

const MAX_VISIBLE = 4;
const EXIT_MS = 220;

let nextId = 1;
let visible: ToastItem[] = [];
let queue: ToastItem[] = [];
const listeners = new Set<() => void>();
const timers = new Map<number, number>();

function emit() {
  for (const fn of listeners) fn();
}

function durationOf(item: ToastItem): number {
  if (item.kind === "error") {
    // 错误约 5 秒，长文案多给一点阅读时间，最多 9 秒；也可手动关闭
    return Math.min(9000, Math.max(5000, item.message.length * 90));
  }
  if (item.kind === "info") return 4000;
  return 3000;
}

function scheduleDismiss(item: ToastItem) {
  clearTimer(item.id);
  timers.set(item.id, window.setTimeout(() => dismissToast(item.id), durationOf(item)));
}

function clearTimer(id: number) {
  const t = timers.get(id);
  if (t != null) {
    window.clearTimeout(t);
    timers.delete(id);
  }
}

function promote() {
  while (visible.filter((t) => !t.leaving).length < MAX_VISIBLE && queue.length) {
    const next = queue.shift()!;
    visible = [...visible, next];
    scheduleDismiss(next);
  }
}

export function dismissToast(id: number) {
  const item = visible.find((t) => t.id === id);
  if (!item || item.leaving) return;
  clearTimer(id);
  visible = visible.map((t) => (t.id === id ? { ...t, leaving: true } : t));
  emit();
  window.setTimeout(() => {
    visible = visible.filter((t) => t.id !== id);
    promote();
    emit();
  }, EXIT_MS);
}

function pushToast(kind: ToastKind, message: string) {
  const text = message.trim();
  if (!text) return;
  // 同一条提示重复触发（比如轮询连着报错）只刷新它的停留时间，不堆一串一样的
  const dup = visible.find((t) => !t.leaving && t.kind === kind && t.message === text);
  if (dup) {
    scheduleDismiss(dup);
    return;
  }
  if (queue.some((t) => t.kind === kind && t.message === text)) return;
  const item: ToastItem = { id: nextId++, kind, message: text, leaving: false };
  if (visible.filter((t) => !t.leaving).length < MAX_VISIBLE) {
    visible = [...visible, item];
    scheduleDismiss(item);
  } else {
    queue = [...queue, item];
  }
  emit();
}

/** 全空间统一反馈入口：toast.success("群已删除。") / toast.error(...) / toast.info(...) */
export const toast = {
  success: (message: string) => pushToast("success", message),
  error: (message: string) => pushToast("error", message),
  info: (message: string) => pushToast("info", message),
};

const KIND_STYLE: Record<ToastKind, { color: string; icon: typeof Info; label: string }> = {
  success: { color: "var(--ok)", icon: CheckCircle2, label: "成功" },
  error: { color: "var(--bad)", icon: XCircle, label: "失败" },
  info: { color: "var(--accent)", icon: Info, label: "提示" },
};

export function Toasts() {
  const [, setTick] = useState(0);
  useEffect(() => {
    const fn = () => setTick((n) => n + 1);
    listeners.add(fn);
    return () => { listeners.delete(fn); };
  }, []);

  if (!visible.length) return null;
  return (
    <div
      aria-label="操作提示"
      className="pointer-events-none fixed inset-x-0 top-0 z-[100] flex flex-col items-center gap-2 px-3 pt-safe"
    >
      <div className="mt-3 flex w-full max-w-md flex-col items-stretch gap-2">
        {visible.map((item) => {
          const style = KIND_STYLE[item.kind];
          const Icon = style.icon;
          return (
            <div
              key={item.id}
              role={item.kind === "error" ? "alert" : "status"}
              aria-live={item.kind === "error" ? "assertive" : "polite"}
              data-toast-kind={item.kind}
              onMouseEnter={() => clearTimer(item.id)}
              onMouseLeave={() => { if (!item.leaving) scheduleDismiss(item); }}
              className={`pointer-events-auto flex items-start gap-2.5 rounded-xl border bg-[var(--surface)] px-3.5 py-2.5 shadow-xl ${
                item.leaving ? "toast-leave" : "toast-enter"
              }`}
              style={{
                borderColor: `color-mix(in srgb, ${style.color} 55%, var(--border))`,
              }}
            >
              <Icon size={18} aria-hidden className="mt-0.5 shrink-0" style={{ color: style.color }} />
              <p className="min-w-0 flex-1 text-sm leading-snug break-words" aria-label={`${style.label}：${item.message}`}>
                {item.message}
              </p>
              <button
                type="button"
                aria-label="关闭提示"
                onClick={() => dismissToast(item.id)}
                className="-mt-0.5 -mr-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[var(--dim)] hover:bg-[var(--surface-2)] hover:text-[var(--text)]"
              >
                <X size={15} aria-hidden />
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
