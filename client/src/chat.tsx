import { memo, useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowDown, ArrowUp, Bell, BellOff, Check, ChevronDown, FileAudio, FileVideo,
  GripVertical, ImagePlus, Loader2, MoreVertical, OctagonX, Paperclip, Pencil,
  Pin, Plus, RefreshCw, Send, Settings2, Trash2, Users, X,
} from "lucide-react";
import { api } from "./api";
import { friendlyError, isOutcomeUnknown } from "./action-timeout";
import { toast } from "./toast";
import { actionFields } from "@hatch/space-sdk/fields" with { type: "macro" };
import type { Actions } from "../../server/src/actions";

const FIELDS = actionFields<typeof Actions>();
import {
  Avatar, Badge, FEATURE_LABEL, Field, Modal, PRESENCE_LABEL, TASK_LABEL,
  effectivePresence, presenceLabel,
  btnDanger, btnGhost, btnPrimary, fmtBytes, fmtTime, inputCls,
  type Attachment, type GroupData, type GroupSummary, type Message, type Role,
} from "./ui";

import { fileToBase64 as sdkFileToBase64 } from "@hatch/space-sdk/client";

async function fileToBase64(file: File): Promise<string> {
  const { dataBase64 } = await sdkFileToBase64(file);
  return dataBase64;
}

function canvasJpeg(canvas: HTMLCanvasElement): string {
  return canvas.toDataURL("image/jpeg", 0.82).split(",")[1] ?? "";
}

async function prepareImage(file: File) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const i = new Image();
      i.onload = () => resolve(i);
      i.onerror = reject;
      i.src = url;
    });
    const scale = Math.min(1, 1280 / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    canvas.getContext("2d")?.drawImage(img, 0, 0, canvas.width, canvas.height);
    return {
      width: img.naturalWidth, height: img.naturalHeight, durationSecs: null,
      analysisImages: [{ dataBase64: canvasJpeg(canvas), mimeType: "image/jpeg" }],
      audioPeaks: [] as number[],
    };
  } finally { URL.revokeObjectURL(url); }
}

async function prepareVideo(file: File) {
  const url = URL.createObjectURL(file);
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.src = url;
    await new Promise<void>((resolve, reject) => {
      video.onloadedmetadata = () => resolve();
      video.onerror = () => reject(new Error("视频读不出来"));
    });
    const duration = Number.isFinite(video.duration) ? video.duration : null;
    const frames: { dataBase64: string; mimeType: string }[] = [];
    const times = duration
      ? [0.05, 0.3, 0.55, 0.8].map((f) => Math.max(0, duration * f))
      : [0];
    for (const t of times) {
      await new Promise<void>((resolve) => {
        const onSeek = () => { video.removeEventListener("seeked", onSeek); resolve(); };
        video.addEventListener("seeked", onSeek);
        video.currentTime = t;
        setTimeout(resolve, 2500);
      });
      const scale = Math.min(1, 960 / Math.max(video.videoWidth || 960, 1));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round((video.videoWidth || 960) * scale));
      canvas.height = Math.max(1, Math.round((video.videoHeight || 540) * scale));
      canvas.getContext("2d")?.drawImage(video, 0, 0, canvas.width, canvas.height);
      frames.push({ dataBase64: canvasJpeg(canvas), mimeType: "image/jpeg" });
    }
    return {
      width: video.videoWidth || null, height: video.videoHeight || null,
      durationSecs: duration, analysisImages: frames, audioPeaks: [] as number[],
    };
  } finally { URL.revokeObjectURL(url); }
}

async function prepareAudio(file: File) {
  try {
    const buf = await file.arrayBuffer();
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new AC();
    const decoded = await ctx.decodeAudioData(buf);
    const data = decoded.getChannelData(0);
    const peaks: number[] = [];
    const bucket = Math.floor(data.length / 60) || 1;
    for (let i = 0; i < 60; i++) {
      let max = 0;
      for (let j = i * bucket; j < Math.min(data.length, (i + 1) * bucket); j += 64) {
        max = Math.max(max, Math.abs(data[j] ?? 0));
      }
      peaks.push(Math.round(max * 100) / 100);
    }
    await ctx.close();
    return {
      width: null, height: null, durationSecs: decoded.duration,
      analysisImages: [] as { dataBase64: string; mimeType: string }[], audioPeaks: peaks,
    };
  } catch {
    return {
      width: null, height: null, durationSecs: null,
      analysisImages: [] as { dataBase64: string; mimeType: string }[], audioPeaks: [] as number[],
    };
  }
}

// 每个群的输入草稿存在模块级：切群、切页面再回来，文字/附件/开关都还在
// （存在组件里的话，页面切换卸载组件草稿就没了）。
const groupDrafts = new Map<number, GroupDraft>();

export function ChatPage({ roles, go }: { roles: Role[]; go: (page: string) => void }) {
  const queryClient = useQueryClient();
  const groups = useQuery({
    queryKey: ["groups"], queryFn: () => api.listGroups({}),
    refetchInterval: 5000,
    placeholderData: keepPreviousData,
  });
  const [groupId, setGroupId] = useState<number | null>(null);
  const [editing, setEditing] = useState<null | { id: number | null }>(null);
  const activeId = groupId ?? groups.data?.groups[0]?.id ?? null;

  const group = useQuery({
    queryKey: ["group", activeId],
    queryFn: () => api.getGroup({ groupId: activeId!, limit: 160 }),
    enabled: activeId != null,
    refetchInterval: (q) => {
      const tasks = q.state.data?.tasks ?? [];
      const busy = tasks.some((t) => ["running", "queued", "parsing", "pending_analysis", "rework"].includes(t.status));
      const managerBusy = q.state.data?.members.some(
        (m) => m.isManager && m.presenceStatus !== "idle",
      );
      return busy || managerBusy ? 2000 : 6000;
    },
    placeholderData: keepPreviousData,
  });

  // 只失效受影响的查询，且引用稳定，消息行 memo 才生效
  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ["group", activeId] });
    void queryClient.invalidateQueries({ queryKey: ["groups"] });
    void queryClient.invalidateQueries({ queryKey: ["bootstrap"] });
    void queryClient.invalidateQueries({ queryKey: ["hall"] });
    void queryClient.invalidateQueries({ queryKey: ["tasks"] });
  }, [queryClient, activeId]);

  const saveDraft = useCallback((groupId: number, draft: GroupDraft) => {
    groupDrafts.set(groupId, draft);
  }, []);

  // ---- 群列表拖拽排序 + 置顶 ----
  // 桌面鼠标拖拽（移动阈值区分点击），手机长按后拖拽（长按前滑动照常横滚列表）；
  // 置顶群在最前成区，同区内可拖拽，非置顶不能拖进置顶区。顺序乐观更新，
  // 保存失败回滚并提示；不重置当前群、草稿与滚动。
  const [menu, setMenu] = useState<{ id: number; x: number; y: number } | null>(null);
  const [dragUi, setDragUi] = useState<{ id: number; dx: number; dy: number; dropIndex: number } | null>(null);
  const [pressingId, setPressingId] = useState<number | null>(null);
  const itemRefs = useRef(new Map<number, HTMLDivElement>());
  const dragRef = useRef<{
    id: number; pointerId: number; startX: number; startY: number;
    active: boolean; vertical: boolean; timer: number | null;
  } | null>(null);
  const suppressClickRef = useRef(0);

  const reorder = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: (items: { id: number; pinned: boolean }[]) => api.reorderGroups({ items }),
    onError: (e, _items, prev) => {
      if (prev) queryClient.setQueryData(["groups"], prev);
      toast.error(`排序保存失败，已恢复原顺序：${friendlyError(e)}`);
    },
  });

  const applyOrder = useCallback((next: GroupSummary[]) => {
    if (reorder.isPending) return;
    const prev = queryClient.getQueryData<{ groups: GroupSummary[] }>(["groups"]);
    const arranged = next.map((g, i) => ({ ...g, sortOrder: i }));
    void queryClient.cancelQueries({ queryKey: ["groups"] });
    queryClient.setQueryData(["groups"], { groups: arranged });
    reorder.mutate(arranged.map((g) => ({ id: g.id, pinned: g.pinned })), {
      onError: () => { if (prev) queryClient.setQueryData(["groups"], prev); },
    });
  }, [queryClient, reorder]);

  const groupList = groups.data?.groups ?? [];
  const pinnedCount = groupList.filter((g) => g.pinned).length;

  const togglePin = useCallback((id: number) => {
    const list = [...(groups.data?.groups ?? [])];
    const idx = list.findIndex((g) => g.id === id);
    const target = list[idx];
    if (!target) return;
    list.splice(idx, 1);
    if (target.pinned) {
      const insertAt = list.filter((g) => g.pinned).length;
      list.splice(insertAt, 0, { ...target, pinned: false });
    } else {
      list.unshift({ ...target, pinned: true });
    }
    applyOrder(list);
  }, [groups.data, applyOrder]);

  const moveGroup = useCallback((id: number, dir: -1 | 1) => {
    const list = [...(groups.data?.groups ?? [])];
    const idx = list.findIndex((g) => g.id === id);
    const target = list[idx];
    if (!target) return;
    const segStart = target.pinned ? 0 : list.filter((g) => g.pinned).length;
    const segEnd = target.pinned ? list.filter((g) => g.pinned).length : list.length;
    const swap = idx + dir;
    if (swap < segStart || swap >= segEnd) return;
    const other = list[swap]!;
    list[swap] = target; list[idx] = other;
    applyOrder(list);
  }, [groups.data, applyOrder]);

  const activateDrag = useCallback((el: HTMLDivElement) => {
    const d = dragRef.current;
    if (!d || d.active) return;
    d.active = true;
    if (d.timer) { window.clearTimeout(d.timer); d.timer = null; }
    try { el.setPointerCapture(d.pointerId); } catch { /* 已释放则忽略 */ }
    if (navigator.vibrate) navigator.vibrate(12);
    const idx = (groups.data?.groups ?? []).findIndex((g) => g.id === d.id);
    setDragUi({ id: d.id, dx: 0, dy: 0, dropIndex: idx });
    setPressingId(null);
  }, [groups.data]);

  const onItemPointerDown = (e: ReactPointerEvent<HTMLDivElement>, g: GroupSummary) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if ((e.target as HTMLElement).closest("[data-no-drag]")) return;
    if (reorder.isPending) return;
    const vertical = window.matchMedia("(min-width: 1024px)").matches;
    dragRef.current = {
      id: g.id, pointerId: e.pointerId, startX: e.clientX, startY: e.clientY,
      active: false, vertical, timer: null,
    };
    if (e.pointerType === "touch") {
      setPressingId(g.id);
      const el = e.currentTarget;
      dragRef.current.timer = window.setTimeout(() => activateDrag(el), 380);
    }
  };

  const onItemPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d || e.pointerId !== d.pointerId) return;
    const dx = e.clientX - d.startX, dy = e.clientY - d.startY;
    if (!d.active) {
      if (e.pointerType === "touch") {
        // 长按未触发就滑动 = 横滚列表，取消长按
        if (Math.hypot(dx, dy) > 10) {
          if (d.timer) window.clearTimeout(d.timer);
          dragRef.current = null; setPressingId(null);
        }
        return;
      }
      if (Math.hypot(dx, dy) < 6) return;
      activateDrag(e.currentTarget);
    }
    e.preventDefault();
    const list = groups.data?.groups ?? [];
    const pos = d.vertical ? e.clientY : e.clientX;
    let dropIndex = list.length;
    for (let i = 0; i < list.length; i++) {
      const el = itemRefs.current.get(list[i]!.id);
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const center = d.vertical ? r.top + r.height / 2 : r.left + r.width / 2;
      if (pos < center) { dropIndex = i; break; }
    }
    const dragged = list.find((g) => g.id === d.id);
    const pc = list.filter((x) => x.pinned).length;
    dropIndex = dragged?.pinned
      ? Math.max(0, Math.min(dropIndex, pc))
      : Math.max(pc, Math.min(dropIndex, list.length));
    setDragUi({ id: d.id, dx: d.vertical ? 0 : dx, dy: d.vertical ? dy : 0, dropIndex });
  };

  const endDrag = (commit: boolean) => {
    const d = dragRef.current;
    dragRef.current = null;
    setPressingId(null);
    if (!d?.active) { setDragUi(null); return; }
    suppressClickRef.current = Date.now();
    const ui = dragUi;
    setDragUi(null);
    if (!commit || !ui) return;
    const list = [...(groups.data?.groups ?? [])];
    const from = list.findIndex((g) => g.id === d.id);
    if (from < 0) return;
    const [moved] = list.splice(from, 1);
    const insertAt = ui.dropIndex > from ? ui.dropIndex - 1 : ui.dropIndex;
    if (!moved || insertAt === from) return;
    list.splice(insertAt, 0, moved);
    applyOrder(list);
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col lg:flex-row">
      {/* 群列表：手机端是紧凑横向条（只显示群名+在办徽标），
          不能用大卡片+摘要占两三行，否则把聊天记录区挤没；桌面端保持卡片列表。 */}
      <aside className="shrink-0 border-b border-[var(--border)] lg:min-h-0 lg:w-72 lg:overflow-y-auto lg:border-b-0 lg:border-r">
        <div className="flex items-center justify-between px-3 pt-2 pb-1.5 lg:px-4 lg:pt-4 lg:pb-2">
          <h2 className="shrink-0 text-sm font-semibold whitespace-nowrap lg:text-base">项目群聊</h2>
          <button type="button" className={`${btnPrimary} min-h-8 shrink-0 px-2.5 py-1 text-xs whitespace-nowrap lg:min-h-9 lg:px-4 lg:py-2 lg:text-sm`}
            onClick={() => setEditing({ id: null })}>
            <Plus size={14} /> 新建群
          </button>
        </div>
        <p className="hidden px-4 pb-1 text-[11px] text-[var(--dim)] lg:block">拖拽群卡片排序 · 图钉置顶 · 菜单可上移/下移</p>
        <div className="flex items-stretch gap-1.5 overflow-x-auto px-3 pb-2 lg:flex-col lg:gap-2 lg:px-4 lg:pb-3">
          {groupList.map((g, i) => (
            <div key={g.id} className="contents">
              {dragUi && dragUi.dropIndex === i && dragUi.id !== g.id && (
                <span aria-hidden className="w-0.5 shrink-0 self-stretch rounded bg-[var(--accent)] lg:h-0.5 lg:w-auto" />
              )}
              <div
                ref={(el) => {
                  if (el) itemRefs.current.set(g.id, el);
                  else itemRefs.current.delete(g.id);
                }}
                onPointerDown={(e) => onItemPointerDown(e, g)}
                onPointerMove={onItemPointerMove}
                onPointerUp={() => endDrag(true)}
                onPointerCancel={() => endDrag(false)}
                onContextMenu={(e) => e.preventDefault()}
                style={dragUi?.id === g.id
                  ? { transform: `translate(${dragUi.dx}px, ${dragUi.dy}px) scale(1.02)` }
                  : undefined}
                className={`relative flex shrink-0 items-center gap-0.5 rounded-full border py-0.5 pr-0.5 pl-1.5 select-none [-webkit-touch-callout:none] lg:items-start lg:rounded-xl lg:p-2 ${
                  dragUi?.id === g.id
                    ? "z-20 touch-none border-[var(--accent)] bg-[var(--accent-soft)] shadow-lg"
                    : pressingId === g.id
                      ? "touch-pan-x border-[var(--accent)] bg-[var(--surface-2)] lg:touch-pan-y"
                      : `touch-pan-x lg:touch-pan-y ${g.id === activeId
                        ? "border-[var(--accent)] bg-[var(--accent-soft)]"
                        : "border-[var(--border)] bg-[var(--surface)]"}`
                }`}
              >
                {/* 第一行同高对齐：手柄/群名行/图钉/菜单都是 28px 高（lg），
                    中心线一致；徽章与最近消息在群名下方另起行，不与群名抢宽度。
                    群名必须是独立的 truncate 元素：裸文本在 flex 里中文
                    min-content 只有一个字宽，会被徽章挤成逐字竖排。 */}
                <span className="flex h-7 shrink-0 items-center">
                  <GripVertical size={14} aria-hidden className="cursor-grab text-[var(--dim)]" />
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (Date.now() - suppressClickRef.current < 350) return;
                    setGroupId(g.id);
                  }}
                  aria-pressed={g.id === activeId}
                  aria-label={`打开群 ${g.name}${g.pinned ? "（已置顶）" : ""}`}
                  className="min-h-8 min-w-0 flex-1 px-1 py-1 text-left text-sm lg:min-h-0"
                >
                  <span className="flex h-5 min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate leading-5 font-medium" title={g.name}>{g.name}</span>
                    {g.pinned && (
                      <span className="inline-flex h-5 shrink-0 items-center gap-0.5 rounded bg-[var(--accent-soft)] px-1.5 text-xs leading-none font-medium whitespace-nowrap text-[var(--accent)]">
                        <Pin size={11} aria-hidden fill="currentColor" />置顶
                      </span>
                    )}
                    {/* 手机横向群条宽度随内容走、横向滚动，徽章可与群名同行；
                        桌面窄侧栏宽度固定，徽章改到下方一行（见下） */}
                    {g.isExample && <span className="inline-flex h-5 shrink-0 items-center rounded bg-[var(--surface-2)] px-1.5 text-xs leading-none whitespace-nowrap text-[var(--dim)] lg:hidden">示例</span>}
                    {g.autoAccept && <span className="inline-flex h-5 shrink-0 items-center rounded bg-[var(--ok)]/15 px-1.5 text-xs leading-none font-medium whitespace-nowrap text-[var(--ok)] lg:hidden">自动验收</span>}
                    {g.activeTasks > 0 && <span className="shrink-0 lg:hidden"><Badge text={`${g.activeTasks} 在办`} status="running" /></span>}
                  </span>
                  {(g.isExample || g.autoAccept || g.activeTasks > 0) && (
                    <span className="mt-1.5 hidden flex-wrap items-center gap-1.5 lg:flex">
                      {g.isExample && <span className="inline-flex h-5 shrink-0 items-center rounded bg-[var(--surface-2)] px-1.5 text-xs leading-none whitespace-nowrap text-[var(--dim)]">示例</span>}
                      {g.autoAccept && <span className="inline-flex h-5 shrink-0 items-center rounded bg-[var(--ok)]/15 px-1.5 text-xs leading-none font-medium whitespace-nowrap text-[var(--ok)]">自动验收</span>}
                      {g.activeTasks > 0 && <Badge text={`${g.activeTasks} 在办`} status="running" />}
                    </span>
                  )}
                  <span className="mt-1.5 hidden text-xs leading-4 break-words text-[var(--dim)] lg:line-clamp-2">
                    {g.lastMessage || g.goal || "还没有消息"}
                  </span>
                </button>
                <button
                  type="button" data-no-drag
                  aria-label={g.pinned ? `取消置顶群 ${g.name}` : `置顶群 ${g.name}`}
                  aria-pressed={g.pinned}
                  title={g.pinned ? "取消置顶" : "置顶"}
                  disabled={reorder.isPending}
                  onClick={() => togglePin(g.id)}
                  className={`flex h-9 min-h-9 shrink-0 items-center justify-center rounded-full px-1.5 lg:h-7 lg:min-h-7 ${g.pinned ? "text-[var(--accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}
                >
                  <Pin size={15} aria-hidden fill={g.pinned ? "currentColor" : "none"} />
                </button>
                <button
                  type="button" data-no-drag
                  aria-label={`群 ${g.name} 排序菜单`}
                  aria-haspopup="menu"
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setMenu({
                      id: g.id,
                      x: Math.max(8, Math.min(r.left, window.innerWidth - 176)),
                      y: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - 180)),
                    });
                  }}
                  className="flex h-9 min-h-9 shrink-0 items-center justify-center rounded-full px-1 text-[var(--dim)] hover:text-[var(--text)] lg:h-7 lg:min-h-7"
                >
                  <MoreVertical size={15} aria-hidden />
                </button>
              </div>
            </div>
          ))}
          {dragUi && dragUi.dropIndex === groupList.length && (
            <span aria-hidden className="w-0.5 shrink-0 self-stretch rounded bg-[var(--accent)] lg:h-0.5 lg:w-auto" />
          )}
          {groups.isPending && <p className="text-sm text-[var(--dim)]">加载中…</p>}
        </div>
        {menu && (() => {
          const g = groupList.find((x) => x.id === menu.id);
          if (!g) return null;
          const idx = groupList.findIndex((x) => x.id === g.id);
          const segStart = g.pinned ? 0 : pinnedCount;
          const segEnd = g.pinned ? pinnedCount : groupList.length;
          const itemCls = "flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-[var(--surface-2)] disabled:opacity-40";
          return (
            <>
              <button type="button" aria-label="关闭排序菜单"
                className="fixed inset-0 z-40 cursor-default" onClick={() => setMenu(null)} />
              <div role="menu" aria-label={`群 ${g.name} 排序菜单`}
                onKeyDown={(e) => { if (e.key === "Escape") setMenu(null); }}
                className="fixed z-50 w-44 rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-xl"
                style={{ left: menu.x, top: menu.y }}>
                <button type="button" role="menuitem" className={itemCls}
                  onClick={() => { setMenu(null); togglePin(g.id); }}>
                  <Pin size={15} aria-hidden />{g.pinned ? "取消置顶" : "置顶"}
                </button>
                <button type="button" role="menuitem" className={itemCls} disabled={idx <= segStart}
                  onClick={() => { setMenu(null); moveGroup(g.id, -1); }}>
                  <ArrowUp size={15} aria-hidden />上移
                </button>
                <button type="button" role="menuitem" className={itemCls} disabled={idx >= segEnd - 1}
                  onClick={() => { setMenu(null); moveGroup(g.id, 1); }}>
                  <ArrowDown size={15} aria-hidden />下移
                </button>
              </div>
            </>
          );
        })()}
      </aside>

      {/* 群聊主体 */}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col">
        {activeId == null ? (
          <div className="flex flex-1 items-center justify-center p-8 text-center text-[var(--dim)]">
            还没有群，点「新建群」建第一个项目群。
          </div>
        ) : group.data && group.data.group.id === activeId ? (
          <GroupChat
            key={activeId}
            data={group.data}
            initialDraft={groupDrafts.get(activeId)}
            onDraftChange={saveDraft}
            onEdit={() => setEditing({ id: activeId })}
            invalidate={invalidate}
            go={go}
          />
        ) : (
          <div className="flex flex-1 items-center justify-center text-[var(--dim)]">
            {group.isError ? "群聊加载失败，刷新试试。" : "加载中…"}
          </div>
        )}
      </section>

      {editing && (
        <GroupEditor
          groupId={editing.id}
          roles={roles}
          initial={editing.id ? groups.data?.groups.find((g) => g.id === editing.id) : undefined}
          onClose={() => setEditing(null)}
          onSaved={(id, name, directoryMessage) => {
            setEditing(null); setGroupId(id);
            if (directoryMessage && /未能|还没有绑定/.test(directoryMessage)) {
              toast.info(`群已保存：${name}。${directoryMessage}`);
            } else {
              toast.success(directoryMessage ? `群已保存：${name}。${directoryMessage}` : `群已保存：${name}`);
            }
            invalidate();
          }}
          onDeleted={(message) => {
            setEditing(null); setGroupId(null);
            toast.success(message);
            invalidate();
          }}
        />
      )}
    </div>
  );
}

function GroupEditor({
  groupId, roles, initial, onClose, onSaved, onDeleted,
}: {
  groupId: number | null; roles: Role[];
  initial?: {
    name: string; goal: string; workDirectory: string; autoAccept?: boolean; memberIds: number[];
    directoryServers?: { id: number; name: string }[];
    directoryDeleteBlockReason?: string;
  };
  onClose: () => void; onSaved: (id: number, name: string, directoryMessage?: string) => void;
  onDeleted: (message: string) => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [goal, setGoal] = useState(initial?.goal ?? "");
  const [workDirectory, setWorkDirectory] = useState(initial?.workDirectory ?? "");
  const [autoAccept, setAutoAccept] = useState(initial?.autoAccept ?? false);
  const [members, setMembers] = useState<number[]>(initial?.memberIds ?? []);
  const [error, setError] = useState("");
  // 新建群工作目录两种模式：新建空目录（mkdir）/ 克隆 Git 仓库（编辑群不提供克隆）
  const [dirMode, setDirMode] = useState<"empty" | "clone">("empty");
  const [cloneRepoUrl, setCloneRepoUrl] = useState("");
  const [cloneBranch, setCloneBranch] = useState("");
  const [cloneDirectory, setCloneDirectory] = useState("");
  const [cloneDirTouched, setCloneDirTouched] = useState(false);
  const cloning = !groupId && dirMode === "clone";
  const effectiveWorkDirectory = cloning ? cloneDirectory.trim() : workDirectory.trim();
  // 克隆默认目录 = 绑定服务器进程用户的家目录 + /workspace/<仓库名>，
  // 不写死 /root：先预览 ~/workspace/<仓库名>，查到家目录后展开成绝对路径。
  const cloneRepoName = (() => {
    const cleaned = cloneRepoUrl.trim().replace(/\/+$/, "").replace(/\.git$/i, "");
    const last = cleaned.split(/[/:]/).filter(Boolean).pop() ?? "";
    return /^[A-Za-z0-9._-]+$/.test(last) ? last : "";
  })();
  const boundMember = roles.find(
    (r) => !r.isManager && r.serverId && members.includes(r.id));
  const homeQuery = useQuery({
    queryKey: ["server-home", boundMember?.serverId],
    queryFn: () => api.serverHomeDirectory({ id: boundMember!.serverId! }),
    enabled: cloning && boundMember?.serverId != null,
    retry: false, staleTime: 60_000,
  });
  const serverHome = homeQuery.data?.home ?? "";
  const defaultCloneDirectory = cloneRepoName
    ? (serverHome ? `${serverHome}/workspace/${cloneRepoName}` : `~/workspace/${cloneRepoName}`)
    : "";
  // 家目录查到/仓库名变化时实时更新默认路径预览；用户手动改过就不再自动覆盖
  useEffect(() => {
    if (!cloneDirTouched) setCloneDirectory(defaultCloneDirectory);
  }, [defaultCloneDirectory, cloneDirTouched]);
  const onCloneRepoChange = (value: string) => setCloneRepoUrl(value);
  // 删除确认：默认只删群；勾选才连服务器上的项目目录一起删（rm -rf，不可恢复）
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [deleteDirectory, setDeleteDirectory] = useState(false);
  const savedDirectory = initial?.workDirectory ?? "";
  const directoryServers = initial?.directoryServers ?? [];
  const directoryBlockReason = initial?.directoryDeleteBlockReason
    ?? "未能确认这个群的工作目录与绑定服务器，请刷新后重试。";
  const save = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: () => api.saveGroup({
      id: groupId, name: name.trim(), goal,
      workDirectory: effectiveWorkDirectory, autoAccept, memberIds: members,
      cloneRepoUrl: cloning ? cloneRepoUrl.trim() : "",
      cloneBranch: cloning ? cloneBranch.trim() : "",
    }),
    onSuccess: (r) => onSaved(r.id, name.trim(), r.directoryMessage),
    onError: async (e) => {
      if (!isOutcomeUnknown(e)) { toast.error(friendlyError(e)); return; }
      // 超时/断连：服务端可能已落库（响应没回来）。核对一遍，
      // 已落库就按成功处理，避免重复建群；没落库就留在弹窗里可重试。
      toast.info("保存请求超时，正在核对是否已保存…");
      try {
        const { groups } = await api.listGroups({});
        // 成员集合必须完全相等（含经理默认在群）：只查子集的话，
        // 「仅移出某成员且未落库」会被误报为保存成功。
        const managerId = roles.find((r) => r.isManager)?.id;
        const want = new Set(members);
        if (managerId != null) want.add(managerId);
        const normDir = (d: string) => {
          const parts: string[] = [];
          for (const seg of d.trim().split("/")) {
            if (!seg || seg === ".") continue;
            if (seg === "..") parts.pop(); else parts.push(seg);
          }
          return d.trim() ? `/${parts.join("/")}` : "";
        };
        const landed = groups.find((g) =>
          (groupId ? g.id === groupId : g.name === name.trim()) &&
          g.name === name.trim() && g.goal === goal && g.workDirectory === normDir(effectiveWorkDirectory) &&
          g.autoAccept === autoAccept &&
          g.memberIds.length === want.size &&
          g.memberIds.every((id) => want.has(id)));
        if (landed) { onSaved(landed.id, landed.name); return; }
      } catch { /* 核对也失败，按未确认处理 */ }
      toast.error(cloning
        ? "克隆请求超时，未确认群是否已创建。填写内容还在；重试前先看群列表里有没有这个群，目标目录可能已克隆好，重试请换目标目录。"
        : "保存超时，未确认落库。填写内容还在，点「保存」重试即可。");
    },
  });
  const del = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: () => api.deleteGroup({ id: groupId!, deleteDirectory }),
    onSuccess: (r) => onDeleted(r.message),
    onError: async (e) => {
      if (!isOutcomeUnknown(e)) {
        // 目录删除失败时服务端会中止删群，留在确认页可取消勾选后重试
        toast.error(friendlyError(e));
        return;
      }
      toast.info("删除请求超时，正在核对群是否已删除…");
      try {
        const { groups } = await api.listGroups({});
        if (!groups.some((g) => g.id === groupId)) {
          onDeleted(deleteDirectory
            ? "群已删除（超时后已核对）。项目目录是否删净未能确认，请到服务器上看一眼。"
            : "群已删除（超时后已核对）。");
          return;
        }
      } catch { /* 核对也失败，按未确认处理 */ }
      toast.error("删除请求超时，未确认结果，群还在。可以直接重试；勾选删目录时目录可能已删，重试会再次确认。");
    },
  });
  const toggle = (id: number) =>
    setMembers((m) => (m.includes(id) ? m.filter((x) => x !== id) : [...m, id]));

  if (confirmingDelete && groupId) {
    return (
      <Modal title="删除项目群" onClose={() => { if (!del.isPending) onClose(); }}>
        <div className="space-y-4">
          <p className="text-sm leading-relaxed">
            确定删除群「{initial?.name ?? name}」吗？群里的消息、任务记录会一起删除，
            <span className="font-medium text-[var(--bad)]">不可恢复</span>。
          </p>
          <div className={`rounded-xl border p-3.5 ${
            deleteDirectory ? "border-[var(--bad)]/60 bg-[var(--bad)]/10" : "border-[var(--border)]"
          }`}>
            <label className={`flex items-start gap-3 ${directoryBlockReason ? "cursor-not-allowed opacity-70" : "cursor-pointer"}`}>
              <input
                type="checkbox"
                aria-label="同时删除服务器上的项目工作目录"
                className="mt-0.5 h-5 w-5 shrink-0 accent-[var(--bad)]"
                checked={deleteDirectory}
                disabled={!!directoryBlockReason || del.isPending}
                onChange={(e) => setDeleteDirectory(e.target.checked)}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">同时删除服务器上的项目工作目录</span>
                {savedDirectory ? (
                  <span className="mt-1 block text-xs leading-relaxed break-all text-[var(--dim)]">
                    项目目录：<span className="font-mono text-[var(--text)]">{savedDirectory}</span>
                    <br />
                    所在服务器：{directoryServers.length
                      ? directoryServers.map((srv) => srv.name).join("、")
                      : "群内角色未绑定服务器"}
                  </span>
                ) : (
                  <span className="mt-1 block text-xs text-[var(--dim)]">这个群没有设置工作目录。</span>
                )}
                {directoryBlockReason && (
                  <span className="mt-1 block text-xs leading-relaxed text-[var(--warn)]">
                    {directoryBlockReason}
                  </span>
                )}
              </span>
            </label>
            {deleteDirectory && (
              <p role="alert" className="mt-2.5 text-sm leading-relaxed font-medium text-[var(--bad)]">
                警告：将到{directoryServers.map((srv) => `服务器「${srv.name}」`).join("、")}
                上执行 rm -rf 删除 {savedDirectory} 及其全部文件，不可恢复。
                目录删除失败时群不会删，可以取消勾选后重试只删群。
              </p>
            )}
          </div>
          {(workDirectory.trim() !== savedDirectory || members.length !== (initial?.memberIds.length ?? 0)) && (
            <p className="text-xs text-[var(--dim)]">
              删除按已保存的群配置执行，弹窗里未保存的修改不会生效。
            </p>
          )}
          <div className="flex items-center justify-between gap-2">
            <button type="button" className={btnGhost} disabled={del.isPending}
              onClick={() => setConfirmingDelete(false)}>
              返回
            </button>
            <button type="button" className={btnDanger} disabled={del.isPending}
              onClick={() => del.mutate()}>
              <Trash2 size={15} />
              {del.isPending
                ? (deleteDirectory ? "删除中（删目录 + 删群）…" : "删除中…")
                : (deleteDirectory ? "删除群和项目目录" : "确认删除群")}
            </button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal title={groupId ? "编辑项目群" : "新建项目群"} onClose={onClose}>
      <div className="space-y-4">
        <Field label="群名称">
          <input aria-label="群名称" className={inputCls} value={name}
            onChange={(e) => setName(e.target.value)} placeholder="比如：官网改版" {...FIELDS.saveGroup.name} />
        </Field>
        <Field label="群目标" hint="经理拆任务时会参考这个目标。">
          <textarea aria-label="群目标" className={inputCls} rows={3} value={goal}
            onChange={(e) => setGoal(e.target.value)} placeholder="这个群要完成什么项目？" {...FIELDS.saveGroup.goal} />
        </Field>
        {!groupId && (
          <div>
            <span className="mb-1.5 block text-sm font-medium">工作目录（OpenCode 服务器上）</span>
            <div className="grid grid-cols-2 gap-1 rounded-xl border border-[var(--border)] p-1" role="group" aria-label="工作目录模式">
              {([
                { v: "empty", t: "新建空目录" },
                { v: "clone", t: "克隆 Git 仓库" },
              ] as const).map((opt) => (
                <button key={opt.v} type="button" aria-pressed={dirMode === opt.v}
                  disabled={save.isPending}
                  onClick={() => setDirMode(opt.v)}
                  className={`min-h-9 rounded-lg px-3 py-1.5 text-sm ${
                    dirMode === opt.v
                      ? "bg-[var(--accent)] font-medium text-[var(--on-accent)]"
                      : "text-[var(--dim)] hover:bg-[var(--surface-2)]"
                  }`}>
                  {opt.t}
                </button>
              ))}
            </div>
          </div>
        )}
        {cloning ? (
          <div className="space-y-4">
            <Field label="Git 仓库地址"
              hint="支持 https:// 与 git@（SSH）两种。公开仓库直接克隆；私有仓库需服务器已配置 SSH 密钥（用 git@ 地址），或在 https 地址中自带访问令牌——令牌不保存、不进日志。">
              <input aria-label="Git 仓库地址" className={inputCls} value={cloneRepoUrl}
                onChange={(e) => onCloneRepoChange(e.target.value)}
                placeholder="https://github.com/owner/repo.git" inputMode="url"
                autoComplete="off" {...FIELDS.saveGroup.cloneRepoUrl} />
            </Field>
            <Field label="分支（可选）" hint="留空克隆仓库默认分支。">
              <input aria-label="克隆分支" className={inputCls} value={cloneBranch}
                onChange={(e) => setCloneBranch(e.target.value)}
                placeholder="比如：main" autoComplete="off" {...FIELDS.saveGroup.cloneBranch} />
            </Field>
            <Field label="目标工作目录"
              hint={
                serverHome
                  ? `已按服务器「${homeQuery.data?.serverName ?? ""}」的用户家目录展开，可改。保存建群时克隆到群内角色绑定的每台服务器（各按自己用户家目录）；目录已存在且非空会报错中止，不覆盖已有代码。大仓库克隆可能要几分钟。`
                  : boundMember
                    ? "默认放在绑定服务器用户家目录的 workspace 下（~ 保存时展开，查不到家目录会报错中止，不猜路径），可改成绝对路径。目录已存在且非空会报错中止，不覆盖已有代码。"
                    : "默认放在服务器用户家目录的 workspace 下（~ 保存时展开），可改。先拉一个已绑定服务器的角色进群才能克隆。"
              }>
              <input aria-label="克隆目标工作目录" className={inputCls} value={cloneDirectory}
                onChange={(e) => { setCloneDirectory(e.target.value); setCloneDirTouched(true); }}
                placeholder="~/workspace/repo" {...FIELDS.saveGroup.workDirectory} />
            </Field>
          </div>
        ) : (
          <Field label={groupId ? "工作目录（OpenCode 服务器上）" : "工作目录路径"}
            hint="这个群的角色在服务器的这个目录里改代码、跑命令。可填 ~/workspace/my-app（保存时按绑定服务器的用户家目录展开）或绝对路径；保存时会自动到群内角色绑定的服务器上检查，没有这个目录会自动创建（mkdir -p）。留空用服务器的默认工作目录。">
            <input aria-label="工作目录" className={inputCls} value={workDirectory}
              onChange={(e) => setWorkDirectory(e.target.value)} placeholder="~/workspace/my-app" {...FIELDS.saveGroup.workDirectory} />
          </Field>
        )}
        <div className="rounded-xl border border-[var(--border)] p-3">
          <div className="flex items-center gap-3">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium">自动验收</p>
              <p className="mt-0.5 text-xs leading-snug text-[var(--dim)]">
                开启后全自动：经理评审通过的任务直接完成，OpenCode 跑命令/改文件的权限也由经理决策，不再等你批准，汇总也会自动收尾。
                返工最多两轮，耗尽/失败/需决策时才在群里 @你。
              </p>
            </div>
            <button
              type="button" role="switch" aria-checked={autoAccept}
              aria-label="自动验收"
              onClick={() => setAutoAccept((v) => !v)}
              className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${
                autoAccept ? "bg-[var(--ok)]" : "bg-[var(--surface-2)]"
              }`}
            >
              <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${
                autoAccept ? "left-7" : "left-1"
              }`} />
            </button>
          </div>
          <p className="mt-2 text-xs leading-snug text-[var(--warn)]">
            经理决策有红线：任务/工作目录内的常规操作批准；破坏性命令（rm -rf 等）、读密钥、提权、删改目录外文件、数据外传一律拒绝并在群里说明理由，审批卡留记录供你事后查看。关闭时权限审批卡仍由你点。
            {groupId ? "开启时已有待验收任务会一并自动验收；关闭后新任务恢复等你批准，已自动验收的不回滚。" : ""}
          </p>
        </div>
        <div>
          <span className="mb-2 block text-sm font-medium">拉角色进群</span>
          <div className="space-y-1">
            {roles.map((r) => (
              <label key={r.id} className="flex cursor-pointer items-center gap-3 rounded-lg border border-[var(--border)] px-3 py-2">
                <input
                  type="checkbox" className="h-5 w-5 accent-[var(--accent)]"
                  checked={r.isManager || members.includes(r.id)}
                  disabled={r.isManager}
                  onChange={() => toggle(r.id)}
                  aria-label={`成员 ${r.name}`}
                />
                <Avatar name={r.name} color={r.color} size={28} />
                <span className="flex-1">
                  <span className="font-medium">{r.name}</span>
                  <span className="ml-2 text-xs text-[var(--dim)]">{r.title}</span>
                </span>
                {r.isManager
                  ? <span className="text-xs text-[var(--dim)]">经理 · 默认在群</span>
                  : !r.bound && <span className="text-xs text-[var(--warn)]">待绑定 OpenCode</span>}
              </label>
            ))}
          </div>
          {roles.length <= 1 && (
            <p className="mt-2 text-sm text-[var(--dim)]">
              还没有外部角色。先去「OpenCode 服务器」加服务器并测试同步，再到「角色管理」建角色绑定服务器与模型，就能拉进群干活。
            </p>
          )}
        </div>
        {error && <p role="alert" className="text-sm text-[var(--bad)]">{error}</p>}
        <div className="flex items-center justify-between gap-2">
          {groupId ? (
            <button type="button" className={btnDanger}
              onClick={() => { setDeleteDirectory(false); setConfirmingDelete(true); }}>
              <Trash2 size={15} /> 删除群
            </button>
          ) : <span />}
          <div className="flex gap-2">
            <button type="button" className={btnGhost} disabled={save.isPending} onClick={onClose}>取消</button>
            <button type="button" className={btnPrimary} disabled={save.isPending}
              onClick={() => {
                if (!name.trim()) { setError("请先填群名称。"); return; }
                if (cloning && !cloneRepoUrl.trim()) { setError("请先填 Git 仓库地址。"); return; }
                if (cloning && !cloneDirectory.trim()) { setError("请填克隆目标工作目录。"); return; }
                setError("");
                save.mutate();
              }}>
              {save.isPending
                ? (cloning ? "克隆中（大仓库可能要几分钟）…" : effectiveWorkDirectory ? "保存中（检查工作目录）…" : "保存中…")
                : cloning ? "克隆并建群" : groupId ? "保存" : "建群"}
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

interface PendingAtt { attachment: Attachment; previewUrl: string; }
interface GroupDraft { text: string; pending: PendingAtt[]; trigger: boolean; }

function GroupChat({
  data, initialDraft, onDraftChange, onEdit, invalidate, go,
}: {
  data: GroupData;
  initialDraft?: GroupDraft;
  onDraftChange: (groupId: number, draft: GroupDraft) => void;
  onEdit: () => void; invalidate: () => void; go: (page: string) => void;
}) {
  const [text, setText] = useState(initialDraft?.text ?? "");
  const [pending, setPending] = useState<PendingAtt[]>(initialDraft?.pending ?? []);
  const [uploading, setUploading] = useState("");
  const [trigger, setTrigger] = useState(initialDraft?.trigger ?? true);
  const fileRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  // @ 提及：平时不展示任何 @ 入口，输入 @ 后才在输入框上方弹出群员列表。
  // mention.start 是 @ 在文本中的位置，query 是 @ 后已输入的筛选字。
  const [mention, setMention] = useState<{ start: number; query: string } | null>(null);
  const [mentionIndex, setMentionIndex] = useState(0);
  const mentionMembers = mention
    ? data.members.filter((m) => {
        const q = mention.query.trim().toLowerCase();
        return !q || m.name.toLowerCase().includes(q) || m.title.toLowerCase().includes(q);
      })
    : [];

  const updateMention = (value: string, caret: number) => {
    const before = value.slice(0, caret);
    // @ 前可以是行首、空白或中文标点（「请@张三」也能触发），
    // 但不能紧跟字母/数字（邮箱之类不算提及）。
    const match = /(?:^|[^\w@＠])[@＠]([^\s@＠]*)$/.exec(before);
    if (!match) { setMention(null); return; }
    const query = match[1] ?? "";
    setMention({ start: caret - query.length - 1, query });
    setMentionIndex(0);
  };

  const pickMention = (member: (typeof data.members)[number]) => {
    if (!mention) return;
    const caret = textareaRef.current?.selectionStart
      ?? mention.start + 1 + mention.query.length;
    const insert = `@${member.name} `;
    setText(text.slice(0, mention.start) + insert + text.slice(caret));
    setMention(null);
    // 选完把光标放回 @名字 后面，接着打字不用再点一次
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (!el) return;
      el.focus();
      const pos = mention.start + insert.length;
      el.setSelectionRange(pos, pos);
    });
  };

  // 草稿实时存回父级，切群/轮询更新都不会丢输入
  useEffect(() => {
    onDraftChange(data.group.id, { text, pending, trigger });
  }, [data.group.id, text, pending, trigger, onDraftChange]);

  // 滚动跟随：只有用户本来就在底部附近（或刚发完消息）才自动滚到底；
  // 正在翻历史时新消息只提示，不强拉——以前任何新消息都把人拽到底部。
  const stickToBottom = useRef(true);
  const lastMessageId = useRef<number | null>(null);
  const [hasNewBelow, setHasNewBelow] = useState(false);
  const scrollToBottom = useCallback(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
    stickToBottom.current = true;
    setHasNewBelow(false);
  }, []);
  useEffect(() => {
    const last = data.messages[data.messages.length - 1];
    const lastId = last?.id ?? null;
    if (lastMessageId.current === null) {
      // 首次打开群：定位到最新消息
      lastMessageId.current = lastId;
      scrollToBottom();
      return;
    }
    if (lastId !== lastMessageId.current) {
      lastMessageId.current = lastId;
      if (stickToBottom.current) scrollToBottom();
      else setHasNewBelow(true);
    }
  }, [data.messages, scrollToBottom]);

  const activeTasks = data.tasks.filter((t) =>
    ["running", "queued", "parsing", "pending_analysis", "rework"].includes(t.status));
  const manager = data.members.find((m) => m.isManager);
  const managerBusy = manager && manager.presenceStatus !== "idle";

  const send = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: () => api.postMessage({
      groupId: data.group.id, content: text.trim(),
      attachmentIds: pending.map((p) => p.attachment.id),
      triggerManager: trigger,
    }),
    onSuccess: (r) => {
      stickToBottom.current = true;
      setText(""); setPending([]); setMention(null);
      if (r.managerSpawned) toast.success("已发送，研发经理已接单，正在分析拆解。");
      else if (r.spawnError) toast.error(`已发送，但唤醒经理失败：${r.spawnError}`);
      else toast.info("已发送（未通知经理）。");
      invalidate();
    },
    onError: (e) => toast.error(`发送失败：${friendlyError(e)}`),
  });

  const stop = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: () => api.stopGroupWork({ groupId: data.group.id }),
    onSuccess: (r) => { toast.success(`已停止 ${r.stopped} 个进行中的任务。`); invalidate(); },
    onError: (e) => toast.error(`停止失败：${friendlyError(e)}`),
  });

  const onFiles = async (files: FileList | null) => {
    if (!files?.length) return;
    for (const file of Array.from(files).slice(0, 5)) {
      if (file.size > 25 * 1024 * 1024) {
        toast.error(`《${file.name}》超过 25MB，传不了，压缩后再试。`);
        continue;
      }
      setUploading(`正在上传并解析《${file.name}》…`);
      try {
        const prepared = file.type.startsWith("image/") ? await prepareImage(file)
          : file.type.startsWith("video/") ? await prepareVideo(file)
          : file.type.startsWith("audio/") ? await prepareAudio(file)
          : { width: null, height: null, durationSecs: null, analysisImages: [], audioPeaks: [] };
        const { attachment } = await api.uploadAttachment({
          groupId: data.group.id, filename: file.name,
          mime: file.type || "application/octet-stream",
          dataBase64: await fileToBase64(file),
          width: prepared.width, height: prepared.height,
          durationSecs: prepared.durationSecs,
          analysisImages: prepared.analysisImages,
          audioPeaks: prepared.audioPeaks,
        });
        setPending((p) => [...p, { attachment, previewUrl: URL.createObjectURL(file) }]);
        toast.success(`《${file.name}》已解析（${FEATURE_LABEL[attachment.featureStatus] ?? attachment.featureStatus}），特征卡已发到群里。写上需求一起发送。`);
        invalidate();
      } catch (e) {
        toast.error(`《${file.name}》上传失败：${friendlyError(e)}`);
      } finally {
        setUploading("");
      }
    }
    if (fileRef.current) fileRef.current.value = "";
  };

  return (
    <>
      {/* 群头：手机端只占两行（群名+状态+图标按钮一行，成员/目标/目录一行小字），
          详情进群设置看；桌面端保持原来的完整信息。 */}
      <div className="shrink-0 border-b border-[var(--border)] px-3 py-2 lg:px-4 lg:py-3">
        <div className="flex items-center gap-1.5 lg:flex-wrap lg:gap-2">
          <h2 className="min-w-0 truncate text-[15px] leading-tight font-semibold lg:text-base">{data.group.name}</h2>
          {data.group.isExample && <span className="inline-flex h-5 shrink-0 items-center self-center rounded bg-[var(--surface-2)] px-1.5 text-xs leading-none text-[var(--dim)]">示例群</span>}
          {data.group.autoAccept && (
            <span className="inline-flex h-5 shrink-0 items-center self-center rounded bg-[var(--ok)]/15 px-1.5 text-[11px] leading-none font-medium text-[var(--ok)]"
              title="本群已开启自动验收（全自动）：经理评审通过直接完成，OpenCode 权限也由经理决策并留记录">
              自动验收
            </span>
          )}
          {manager && (
            <span className="inline-flex shrink-0 items-center self-center">
              <Badge text={`经理 ${PRESENCE_LABEL[manager.presenceStatus] ?? ""}`} status={manager.presenceStatus} />
            </span>
          )}
          <span className="flex-1" />
          {(activeTasks.length > 0 || managerBusy) && (
            <button type="button" className={`${btnDanger} h-9 w-9 shrink-0 px-0 lg:h-auto lg:w-auto lg:px-3`}
              disabled={stop.isPending}
              onClick={() => stop.mutate()} aria-label="停止本群进行中的工作" title="停止工作">
              <OctagonX size={16} /> <span className="hidden lg:inline">停止工作</span>
            </button>
          )}
          <button type="button" className={`${btnGhost} h-9 w-9 shrink-0 px-0 lg:h-auto lg:w-auto lg:px-3`}
            onClick={onEdit} aria-label="群设置" title="群设置">
            <Settings2 size={15} /> <span className="hidden lg:inline">群设置</span>
          </button>
        </div>
        {/* 手机端成员/目标/目录合并成一行：头像叠放+人数，目标与目录截断 */}
        <div className="mt-1.5 flex items-center gap-2 text-xs text-[var(--dim)] lg:hidden">
          <span className="flex shrink-0 -space-x-1.5">
            {data.members.slice(0, 5).map((m) => (
              <span key={m.id} className="inline-flex rounded-full ring-2 ring-[var(--bg)]" title={`${m.name} · ${presenceLabel(m)}`}>
                <Avatar name={m.name} color={m.color} size={18} />
              </span>
            ))}
          </span>
          <span className="shrink-0">{data.members.length} 人</span>
          <span className="min-w-0 flex-1 truncate">
            {[
              data.group.goal ? `目标：${data.group.goal}` : "",
              `目录：${data.group.workDirectory || "未设置（用服务器默认目录）"}`,
            ].filter(Boolean).join(" · ")}
          </span>
        </div>
        <div className="mt-2 hidden flex-wrap items-center gap-2 text-xs text-[var(--dim)] lg:flex">
          <Users size={14} aria-hidden />
          {data.members.map((m) => (
            <span key={m.id} className="inline-flex items-center gap-1">
              <Avatar name={m.name} color={m.color} size={18} />
              {m.name}
              <span>· {presenceLabel(m)}</span>
            </span>
          ))}
          {data.group.goal && <span className="w-full sm:w-auto">目标：{data.group.goal}</span>}
          <span className="w-full sm:w-auto">
            工作目录：{data.group.workDirectory || "未设置（用服务器默认目录）"}
          </span>
        </div>
        {activeTasks.length > 0 && (
          <div className="mt-1.5 flex gap-1.5 overflow-x-auto lg:mt-2 lg:flex-wrap lg:overflow-visible">
            {activeTasks.map((t) => (
              <button key={t.id} type="button" onClick={() => go("tasks")}
                className="min-h-8 max-w-[75vw] shrink-0 truncate rounded-full border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs lg:max-w-none">
                {t.title} · {TASK_LABEL[t.status] ?? t.status}
                {data.members.some((m) => m.currentTaskId === t.id && m.presenceStatus === "waiting_approval")
                  ? (data.group.autoAccept ? " · 等经理决策权限" : " · 等 用户 批准权限") : ""}
                {t.staleMinutes > 0 ? ` · 已 ${t.staleMinutes} 分钟无进展，系统会自动唤醒经理` : ""}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="relative flex min-h-0 flex-1 flex-col">
        {/* 消息区独立滚动且手机端保底高度：群头/输入区已压缩，
            这里再给 min-height 兜底，避免记录区被挤成一条残行。 */}
        <div
          ref={scrollRef}
          className="min-h-[32dvh] flex-1 overflow-y-auto overscroll-contain px-3 py-3 lg:min-h-0 lg:px-4 lg:py-4"
          onScroll={(e) => {
            const el = e.currentTarget;
            stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
            if (stickToBottom.current) setHasNewBelow(false);
          }}
        >
          <div className="mx-auto max-w-3xl space-y-4">
            {data.messages.map((m) => (
              <MessageRow key={m.id} m={m} invalidate={invalidate} autoAccept={data.group.autoAccept} />
            ))}
            {data.messages.length === 0 && (
              <p className="py-10 text-center text-sm text-[var(--dim)]">
                群里还没有消息。在下面发布你的需求，经理会拆任务安排角色。
              </p>
            )}
          </div>
        </div>
        {hasNewBelow && (
          <button
            type="button"
            onClick={scrollToBottom}
            className="absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full bg-[var(--accent)] px-4 py-1.5 text-xs font-medium text-[var(--on-accent)] shadow-lg"
          >
            有新消息 ↓
          </button>
        )}
      </div>

      {/* 输入区固定在消息区下方（不随滚动），高度由内部一排控件决定 */}
      <div className="z-30 shrink-0 border-t border-[var(--border)] bg-[var(--surface)] px-3 py-2 lg:px-4 lg:py-3">
        <div className="mx-auto max-w-3xl">
          {uploading && (
            <p className="mb-2 flex items-center gap-2 text-sm text-[var(--accent)]">
              <Loader2 size={15} className="animate-spin" aria-hidden /> {uploading}
            </p>
          )}
          {pending.length > 0 && (
            <div className="mb-2 flex flex-wrap gap-2">
              {pending.map((p) => (
                <span key={p.attachment.id}
                  className="inline-flex items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] py-1 pr-1 pl-2 text-xs">
                  {p.attachment.kind === "image"
                    ? <img src={p.previewUrl} alt={p.attachment.filename} className="h-8 w-8 rounded object-cover" />
                    : p.attachment.kind === "video" ? <FileVideo size={16} aria-hidden />
                    : <FileAudio size={16} aria-hidden />}
                  <span className="max-w-36 truncate">{p.attachment.filename}</span>
                  <Badge text={FEATURE_LABEL[p.attachment.featureStatus] ?? ""} status={p.attachment.featureStatus} />
                  <button type="button" aria-label={`移除附件 ${p.attachment.filename}`}
                    className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-[var(--surface-2)]"
                    onClick={() => setPending((x) => x.filter((y) => y.attachment.id !== p.attachment.id))}>
                    <X size={14} />
                  </button>
                </span>
              ))}
            </div>
          )}
          {/* 一排等高（h-14）：附件按钮 / 输入框 / 发送组。
              「发送后通知经理开工」并入发送组右侧的开关段，不再单独占一行；
              @ 群员平时不展示，输入 @ 时才在上方弹出列表。 */}
          <div className="relative flex items-stretch gap-2">
            {mention && (
              <div
                id="mention-listbox" role="listbox" aria-label="选择要提及的群员"
                className="absolute bottom-full left-0 z-40 mb-2 max-h-64 w-80 max-w-[calc(100vw-2rem)] overflow-y-auto rounded-xl border border-[var(--border)] bg-[var(--surface)] p-1.5 shadow-xl"
              >
                <p className="px-2.5 pt-1.5 pb-1 text-xs text-[var(--dim)]">选择群员</p>
                {mentionMembers.map((m, i) => (
                  <button
                    key={m.id} type="button" role="option"
                    id={`mention-option-${m.id}`}
                    aria-selected={i === mentionIndex}
                    aria-label={`提及 ${m.name}`}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm ${
                      i === mentionIndex ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--surface-2)]"
                    }`}
                    onMouseEnter={() => setMentionIndex(i)}
                    onMouseDown={(e) => { e.preventDefault(); pickMention(m); }}
                  >
                    <Avatar name={m.name} color={m.color} size={28} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">
                        {m.name}
                        {m.isManager && <span className="ml-1.5 rounded bg-[var(--accent-soft)] px-1 text-xs text-[var(--accent)]">研发经理</span>}
                      </span>
                      {m.title && <span className="block truncate text-xs text-[var(--dim)]">{m.title}</span>}
                    </span>
                    <Badge text={presenceLabel(m)} status={effectivePresence(m)} />
                  </button>
                ))}
                {mentionMembers.length === 0 && (
                  <p className="px-2.5 py-3 text-sm text-[var(--dim)]">没有匹配的群员</p>
                )}
              </div>
            )}
            <input
              ref={fileRef} type="file" className="hidden" multiple
              accept="image/*,video/*,audio/*"
              aria-label="选择图片、视频或音频附件"
              onChange={(e) => void onFiles(e.target.files)}
            />
            <button type="button" className={`${btnGhost} h-12 w-10 shrink-0 sm:w-auto sm:px-4 lg:h-14`}
              aria-label="添加附件（图片、视频、音频）"
              onClick={() => fileRef.current?.click()}>
              <Paperclip size={17} aria-hidden />
              <span className="hidden sm:inline">附件</span>
            </button>
            <textarea
              ref={textareaRef}
              aria-label="需求内容"
              aria-expanded={mention != null}
              aria-controls={mention ? "mention-listbox" : undefined}
              aria-activedescendant={
                mention && mentionMembers[mentionIndex]
                  ? `mention-option-${mentionMembers[mentionIndex].id}`
                  : undefined
              }
              className={`${inputCls} h-12 min-w-0 flex-1 resize-none overflow-y-auto lg:h-14`}
              rows={2}
              placeholder="发布需求：想做什么、给谁用…输入 @ 提及群员，可带附件"
              value={text}
              {...FIELDS.postMessage.content}
              onChange={(e) => {
                setText(e.target.value);
                updateMention(e.target.value, e.target.selectionStart ?? e.target.value.length);
              }}
              onBlur={() => setMention(null)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  if ((text.trim() || pending.length) && !send.isPending) send.mutate();
                  return;
                }
                if (!mention) return;
                if (e.key === "Escape") { setMention(null); return; }
                if (mentionMembers.length === 0) return;
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  const delta = e.key === "ArrowDown" ? 1 : -1;
                  setMentionIndex((i) =>
                    (i + delta + mentionMembers.length) % mentionMembers.length);
                } else if (e.key === "Enter" || e.key === "Tab") {
                  const member = mentionMembers[mentionIndex];
                  if (member) { e.preventDefault(); pickMention(member); }
                }
              }}
            />
            <div className="flex h-12 shrink-0 overflow-hidden rounded-lg bg-[var(--accent)] text-[var(--on-accent)] lg:h-14">
              <button type="button"
                className="flex items-center gap-1.5 px-2.5 text-sm font-medium whitespace-nowrap disabled:opacity-50 sm:px-4"
                disabled={send.isPending || (!text.trim() && !pending.length)}
                onClick={() => send.mutate()} aria-label="发送需求">
                {send.isPending
                  ? <Loader2 size={16} className="animate-spin" aria-hidden />
                  : <Send size={16} aria-hidden />}
                {/* 手机端缩短按钮文字，把宽度让给输入框 */}
                <span className="sm:hidden">发送</span>
                <span className="hidden sm:inline">发送需求</span>
              </button>
              <button type="button"
                aria-pressed={trigger}
                aria-label="发送后通知经理开工"
                title={trigger ? "已开：发送后通知经理开工（点按关闭）" : "已关：发送后不通知经理（点按开启）"}
                className={`flex w-12 flex-col items-center justify-center gap-0.5 border-l border-black/15 text-[10px] leading-tight sm:w-14 ${
                  trigger ? "bg-black/15 font-medium" : "opacity-65"
                }`}
                onClick={() => setTrigger((t) => !t)}>
                {trigger ? <Bell size={15} aria-hidden /> : <BellOff size={15} aria-hidden />}
                通知经理
              </button>
            </div>
          </div>
          <p className="mt-1.5 truncate text-[11px] text-[var(--dim)] lg:mt-2 lg:text-xs lg:whitespace-normal">
            <ImagePlus size={12} className="mr-1 inline" aria-hidden />
            <span className="lg:hidden">输入 @ 提及群员；附件先解析成特征卡再分发给角色。</span>
            <span className="hidden lg:inline">输入 @ 提及群员；附件会先由经理解析成特征卡再分发给角色；Ctrl+Enter 快速发送。</span>
          </p>
        </div>
      </div>
    </>
  );
}

const MessageRow = memo(function MessageRow({ m, invalidate, autoAccept }: { m: Message; invalidate: () => void; autoAccept: boolean }) {
  if (m.kind === "system") {
    return (
      <p className="text-center text-xs text-[var(--dim)]">
        {m.content} <span className="tnum">{fmtTime(m.createdAt)}</span>
      </p>
    );
  }
  const mine = m.senderType === "user";
  return (
    <div className={`flex gap-2.5 ${mine ? "flex-row-reverse" : ""}`}>
      <Avatar name={m.senderName} color={mine ? "#2f7f6f" : m.senderColor} size={34} />
      <div className={`min-w-0 max-w-[85%] sm:max-w-[75%] ${mine ? "text-right" : ""}`}>
        <p className="mb-1 text-xs text-[var(--dim)]">
          <span className="font-medium text-[var(--text)]">{m.senderName}</span>
          {m.senderType === "manager" && <span className="ml-1 rounded bg-[var(--accent-soft)] px-1 text-[var(--accent)]">研发经理</span>}
          <span className="tnum ml-2">{fmtTime(m.createdAt)}</span>
        </p>
        {m.attachment && m.kind !== "feature_card" && (
          <AttachmentView att={m.attachment} />
        )}
        {m.kind === "permission_card" ? (
          <PermissionCard m={m} invalidate={invalidate} autoAccept={autoAccept} />
        ) : m.kind === "feature_card" && m.attachment ? (
          <FeatureCard m={m} invalidate={invalidate} />
        ) : m.content ? (
          <div className={`inline-block rounded-2xl px-3.5 py-2.5 text-left text-sm whitespace-pre-wrap break-words ${
            mine
              ? "rounded-tr-md bg-[var(--accent)] text-[var(--on-accent)]"
              : "rounded-tl-md border border-[var(--border)] bg-[var(--surface)]"
          }`}>
            {m.content}
          </div>
        ) : null}
      </div>
    </div>
  );
});

function AttachmentView({ att }: { att: Attachment }) {
  return (
    <div className="mb-1.5 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)] text-left">
      {att.kind === "image" && att.url && (
        <img src={att.url} alt={att.filename} className="max-h-72 w-full object-contain bg-[var(--surface-2)]" />
      )}
      {att.kind === "video" && att.url && (
        <video src={att.url} controls playsInline className="max-h-72 w-full bg-[#0a121a]" aria-label={att.filename} />
      )}
      {att.kind === "audio" && att.url && (
        <audio src={att.url} controls className="w-full px-2 py-2" aria-label={att.filename} />
      )}
      <p className="flex items-center gap-2 px-3 py-1.5 text-xs text-[var(--dim)]">
        <span className="truncate">{att.filename}</span>
        <span className="tnum shrink-0">{fmtBytes(att.size)}</span>
        {att.durationSecs ? <span className="tnum shrink-0">{Math.round(att.durationSecs)} 秒</span> : null}
        {att.width && att.height ? <span className="tnum shrink-0">{att.width}×{att.height}</span> : null}
      </p>
    </div>
  );
}

function FeatureCard({ m, invalidate }: { m: Message; invalidate: () => void }) {
  const att = m.attachment!;
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(m.content);
  const confirm = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: () => api.confirmFeature({ attachmentId: att.id, summary: draft }),
    onSuccess: () => { setEditing(false); toast.success("特征卡已确认。"); invalidate(); },
    onError: (e) => toast.error(friendlyError(e)),
  });
  const reanalyze = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: () => api.analyzeAttachment({ attachmentId: att.id, analysisImages: [] }),
    onSuccess: () => { toast.success("已重新解析，特征卡已更新。"); invalidate(); },
    onError: (e) => toast.error(friendlyError(e)),
  });
  return (
    <div className="rounded-2xl rounded-tl-md border border-[var(--accent)]/40 bg-[var(--surface)] p-3.5 text-left">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">多媒体特征卡</span>
        <Badge text={FEATURE_LABEL[att.featureStatus] ?? att.featureStatus} status={att.featureStatus} />
        <span className="truncate text-xs text-[var(--dim)]">{att.filename}</span>
      </div>
      <AttachmentView att={att} />
      {editing ? (
        <>
          <textarea aria-label="纠正特征摘要" className={inputCls} rows={4} value={draft}
            onChange={(e) => setDraft(e.target.value)} {...FIELDS.confirmFeature.summary} />
          <div className="mt-2 flex gap-2">
            <button type="button" className={btnPrimary} disabled={confirm.isPending}
              onClick={() => confirm.mutate()}>
              <Check size={15} /> 保存并确认
            </button>
            <button type="button" className={btnGhost} onClick={() => setEditing(false)}>取消</button>
          </div>
        </>
      ) : (
        <p className="text-sm whitespace-pre-wrap">{m.content}</p>
      )}
      <div className="mt-2.5 flex flex-wrap gap-2">
        {att.featureStatus !== "confirmed" && !editing && (
          <button type="button" className={btnGhost} disabled={confirm.isPending}
            onClick={() => { setDraft(m.content); confirm.mutate(); }}>
            <Check size={14} /> 确认无误
          </button>
        )}
        {!editing && (
          <button type="button" className={btnGhost}
            onClick={() => { setDraft(m.content); setEditing(true); }}>
            <Pencil size={14} /> 纠正摘要
          </button>
        )}
        <button type="button" className={btnGhost} disabled={reanalyze.isPending}
          onClick={() => reanalyze.mutate()}>
          <RefreshCw size={14} className={reanalyze.isPending ? "animate-spin" : ""} />
          {reanalyze.isPending ? "解析中…" : "重新解析"}
        </button>
        {att.featureJson && (
          <button type="button" className={btnGhost} aria-expanded={open}
            onClick={() => setOpen((o) => !o)}>
            结构化特征包 <ChevronDown size={14} className={open ? "rotate-180" : ""} />
          </button>
        )}
      </div>
      {open && att.featureJson && (
        <pre className="mt-2 max-h-64 overflow-auto rounded-lg bg-[var(--surface-2)] p-3 text-xs whitespace-pre-wrap break-words">
          {att.featureJson}
        </pre>
      )}
    </div>
  );
}

function PermissionCard({ m, invalidate, autoAccept }: { m: Message; invalidate: () => void; autoAccept: boolean }) {
  const perm = m.permission;
  const reply = useMutation({
    networkMode: "always", retry: 0,
    mutationFn: (decision: "once" | "always" | "reject") =>
      api.replyPermission({ messageId: m.id, decision }),
    onSuccess: (r) => { toast.success(r.message); invalidate(); },
    onError: (e) => toast.error(friendlyError(e)),
  });
  const decidedByLabel = perm?.decidedBy === "manager" ? "经理决策"
    : perm?.decidedBy === "policy" ? "经理策略自动决策"
    : perm?.decidedBy === "owner" ? "所有者审批" : "";
  const decisionLabel: Record<string, string> = {
    once: "已允许一次", always: "已总是允许", reject: "已拒绝", stopped: "任务已停止",
  };
  return (
    <div className="rounded-2xl rounded-tl-md border border-[var(--warn)]/60 bg-[var(--surface)] p-3.5 text-left">
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold">权限审批</span>
        <Badge
          text={perm?.decision ? `${decisionLabel[perm.decision] ?? perm.decision}${decidedByLabel ? ` · ${decidedByLabel}` : ""}` : autoAccept ? "等待经理决策" : "等待你审批"}
          status={perm?.decision === "reject" ? "failed" : perm?.decision ? "done" : "waiting_approval"}
        />
      </div>
      <p className="text-sm whitespace-pre-wrap break-words">{m.content}</p>
      {perm && perm.resources.length > 0 && (
        <ul className="mt-2 space-y-1">
          {perm.resources.map((r, i) => (
            <li key={i} className="rounded-lg bg-[var(--surface-2)] px-2.5 py-1.5 font-mono text-xs break-all">{r}</li>
          ))}
        </ul>
      )}
      {!perm?.decision && autoAccept && (
        <p className="mt-2 text-sm text-[var(--dim)]">本群全自动，经理会决策这次权限并在卡上留记录，不用你点。</p>
      )}
      {!perm?.decision && !autoAccept && (
        <div className="mt-3 flex flex-wrap gap-2">
          <button type="button" className={btnPrimary} disabled={reply.isPending}
            onClick={() => reply.mutate("once")}>
            <Check size={15} /> 允许一次
          </button>
          <button type="button" className={btnGhost} disabled={reply.isPending}
            onClick={() => reply.mutate("always")}>
            总是允许
          </button>
          <button type="button" className={btnDanger} disabled={reply.isPending}
            onClick={() => reply.mutate("reject")}>
            <X size={15} /> 拒绝
          </button>
        </div>
      )}
    </div>
  );
}
