import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import {
  Building2, ClipboardList, MessagesSquare, ScrollText,
  Server, Settings, Users,
} from "lucide-react";
import { api } from "./api";
import { HallCanvas } from "./hall";
import { useIdleActivities } from "./idle-activity";
import { idleActivityLabel } from "./hall-layout";
import { loadHallSnapshot, saveHallSelected } from "./hall-state";
import { ChatPage } from "./chat";
import { LogsPage, RolesPage, ServersPage, SettingsPage, TasksPage } from "./admin";
import {
  Avatar, Badge, DEFAULT_SITE_NAME, PRESENCE_LABEL, SiteLogo, effectivePresence,
  fmtTime, presenceLabel, type Role,
} from "./ui";
import { Toasts } from "./toast";

const NAV = [
  { id: "hall", label: "办公大厅", icon: Building2 },
  { id: "chat", label: "项目群聊", icon: MessagesSquare },
  { id: "tasks", label: "任务看板", icon: ClipboardList },
  { id: "roles", label: "角色管理", icon: Users },
  { id: "servers", label: "OpenCode 服务器", icon: Server },
  { id: "logs", label: "运行日志", icon: ScrollText },
  { id: "settings", label: "系统设置", icon: Settings },
] as const;

type Page = (typeof NAV)[number]["id"];

export function App() {
  const [page, setPage] = useState<Page>("hall");
  const bootstrap = useQuery({
    queryKey: ["bootstrap"],
    queryFn: () => api.getBootstrap({}),
    refetchInterval: 4000,
    // 后台轮询静默进行：重取期间保留旧数据，不闪 loading、不卸载当前页
    placeholderData: keepPreviousData,
  });
  const data = bootstrap.data;
  const siteName = data?.siteName || DEFAULT_SITE_NAME;
  const siteLogoVersion = data?.siteLogoVersion ?? 0;
  // LOGO 图片单独按版本号取并缓存，bootstrap 轮询只带版本号
  const siteLogo = useQuery({
    queryKey: ["site-logo", siteLogoVersion],
    queryFn: () => api.getSiteLogo({}),
    enabled: siteLogoVersion > 0,
    staleTime: Infinity,
  });
  const logoUrl = siteLogoVersion > 0 ? siteLogo.data?.url ?? null : null;
  useEffect(() => { document.title = siteName; }, [siteName]);
  useEffect(() => {
    let link = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
    if (!link) {
      link = document.createElement("link");
      link.rel = "icon";
      document.head.appendChild(link);
    }
    link.href = logoUrl ?? "data:,";
  }, [logoUrl]);
  const manager = data?.roles.find((r) => r.isManager);
  const go = (p: string) => setPage(p as Page);

  return (
    <div className="flex min-h-0 flex-1 overflow-hidden bg-[var(--bg)] text-[var(--text)]">
      {/* 全空间统一的顶部吐司：所有操作反馈都走这里，不再嵌在页面里占行 */}
      <Toasts />
      {/* 桌面侧栏 */}
      <aside className="hidden w-56 shrink-0 flex-col bg-[var(--sidebar)] text-[var(--sidebar-text)] md:flex">
        <div className="px-5 pt-safe">
          <div className="flex items-center gap-2.5 pt-5">
            <SiteLogo url={logoUrl} size={36} />
            <div className="min-w-0">
              <p className="truncate text-base font-semibold text-white">{siteName}</p>
              <p className="mt-0.5 truncate text-xs text-[var(--sidebar-dim)]">经理调度 · 角色协作</p>
            </div>
          </div>
        </div>
        <nav aria-label="主菜单" className="mt-6 min-h-0 flex-1 space-y-1 overflow-y-auto px-3">
          {NAV.map((item) => (
            <button
              key={item.id} type="button" onClick={() => setPage(item.id)}
              aria-current={page === item.id ? "page" : undefined}
              className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm ${
                page === item.id
                  ? "bg-[var(--sidebar-2)] font-medium text-white"
                  : "text-[var(--sidebar-text)] hover:bg-[var(--sidebar-2)]"
              }`}
            >
              <item.icon size={18} aria-hidden />
              {item.label}
              {item.id === "tasks" && (data?.stats.reviewTasks ?? 0) > 0 && (
                <span className="tnum ml-auto rounded-full bg-[var(--accent)] px-2 py-0.5 text-xs text-[var(--on-accent)]">
                  {data?.stats.reviewTasks}
                </span>
              )}
            </button>
          ))}
        </nav>
        {manager && (
          <div className="m-3 rounded-xl bg-[var(--sidebar-2)] p-3.5">
            <div className="flex items-center gap-2.5">
              <Avatar name={manager.name} color={manager.color} size={34} />
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-white">{manager.name}</p>
                <p className="truncate text-xs text-[var(--sidebar-dim)]">研发经理</p>
              </div>
            </div>
            <p className="mt-2 text-xs text-[var(--sidebar-text)]">
              {PRESENCE_LABEL[manager.presenceStatus] ?? manager.presenceStatus}
              {manager.presenceNote ? ` · ${manager.presenceNote}` : ""}
            </p>
          </div>
        )}
      </aside>

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* 顶部状态栏 */}
        <header className="z-40 shrink-0 border-b border-[var(--border)] bg-[var(--bg)] pt-safe">
          <div className="flex items-center gap-2 px-3 py-1.5 sm:gap-3 sm:px-6 sm:py-2.5">
            <span className="flex min-w-0 items-center gap-2 md:hidden">
              <SiteLogo url={logoUrl} size={24} />
              <span className="truncate text-sm font-semibold">{siteName}</span>
            </span>
            <p className="hidden text-sm font-medium md:block">
              {NAV.find((n) => n.id === page)?.label}
            </p>
            <span className="flex-1" />
            {data && (
              <dl className="tnum flex items-center gap-2.5 text-[11px] whitespace-nowrap text-[var(--dim)] sm:gap-5 sm:text-sm">
                <span>在办 <strong className="text-[var(--text)]">{data.stats.activeTasks}</strong></span>
                <span>待评审 <strong className="text-[var(--text)]">{data.stats.reviewTasks}</strong></span>
                <span className="hidden sm:inline">空闲角色 <strong className="text-[var(--text)]">{data.stats.idleRoles}</strong></span>
                <span>
                  <span className="sm:hidden">用量</span>
                  <span className="hidden sm:inline">今日用量</span>{" "}
                  <strong className="text-[var(--text)]">{data.stats.todayTokens.toLocaleString()}</strong>
                  <span className="hidden sm:inline"> tokens</span>
                </span>
              </dl>
            )}
          </div>
        </header>

        {/* 只有 main 内部滚动（群聊页再细分为消息区滚动），整页不滚。
            pb-safe-offset-14 给手机底部导航+安全区留位，输入框正好停在导航上方。 */}
        <main className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain pb-safe-offset-14 md:pb-0">
          {/* 只有首次加载（还没有任何数据）才显示 loading/错误。
              后台轮询偶发失败时 data 还在，必须继续渲染当前页：
              以前这里无条件 isError 就整页替换，当前页被卸载
              （大厅场景销毁、相机重置、群聊草稿/弹窗丢失），
              下一次轮询成功又重新挂载，看起来就像整页刷新。 */}
          {!data && bootstrap.isPending ? (
            <p className="p-8 text-center text-[var(--dim)]">正在打开{siteName}…</p>
          ) : !data && bootstrap.isError ? (
            <p className="p-8 text-center text-[var(--bad)]">加载失败，刷新页面试试。</p>
          ) : page === "hall" ? (
            <HallPage go={go} fallbackRoles={data?.roles ?? []} siteName={siteName} />
          ) : page === "chat" ? (
            <ChatPage roles={data?.roles ?? []} go={go} />
          ) : page === "tasks" ? (
            <TasksPage go={go} />
          ) : page === "roles" ? (
            <RolesPage go={go} />
          ) : page === "servers" ? (
            <ServersPage />
          ) : page === "logs" ? (
            <LogsPage />
          ) : (
            <SettingsPage autoDispatch={data?.autoDispatch ?? true} siteName={siteName} siteLogoVersion={siteLogoVersion} logoUrl={logoUrl} />
          )}
        </main>
      </div>

      {/* 手机底部导航 */}
      <nav
        aria-label="主菜单"
        className="fixed inset-x-0 bottom-0 z-40 border-t border-[var(--border)] bg-[var(--sidebar)] pb-safe md:hidden"
      >
        <div className="grid grid-cols-7">
          {NAV.map((item) => (
            <button
              key={item.id} type="button" onClick={() => setPage(item.id)}
              aria-current={page === item.id ? "page" : undefined}
              className={`relative flex flex-col items-center gap-0.5 px-1 py-1.5 text-[11px] ${
                page === item.id ? "font-medium text-white" : "text-[var(--sidebar-dim)]"
              }`}
            >
              <item.icon size={20} aria-hidden />
              {{ hall: "大厅", chat: "群聊", tasks: "看板", roles: "角色", servers: "服务器", logs: "日志", settings: "设置" }[item.id]}
              {item.id === "tasks" && (data?.stats.reviewTasks ?? 0) > 0 && (
                <span className="tnum absolute top-1 right-2 rounded-full bg-[var(--accent)] px-1.5 text-[10px] text-[var(--on-accent)]">
                  {data?.stats.reviewTasks}
                </span>
              )}
            </button>
          ))}
        </div>
      </nav>
    </div>
  );
}

// 开会全员到场的防抖：经理状态短暂闪烁（thinking→reviewing→thinking
// 之类）不立刻全员起身/散会，开会开始与结束各等约 2 秒确认；会议
// 进行中成员加入/离席干活则即时更新。首次挂载（切页回来/刷新）
// 若正在开会直接按参会名单落位，不重演走路——场景快照恢复也以此为准。
function useStableMeetingRoles(roles: Role[]): Role[] {
  const rawKey = roles.filter((r) => r.inMeeting).map((r) => r.id).join(",");
  const [stableKey, setStableKey] = useState(rawKey);
  useEffect(() => {
    if (rawKey === stableKey) return;
    if (rawKey && stableKey) {
      setStableKey(rawKey);
      return;
    }
    const timer = window.setTimeout(() => setStableKey(rawKey), 2000);
    return () => window.clearTimeout(timer);
  }, [rawKey, stableKey]);
  if (rawKey === stableKey) return roles;
  const stableIds = new Set(stableKey ? stableKey.split(",").map(Number) : []);
  return roles.map((r) =>
    stableIds.has(r.id) === r.inMeeting
      ? r : { ...r, inMeeting: stableIds.has(r.id) });
}

function HallPage({ go, fallbackRoles, siteName }: { go: (page: string) => void; fallbackRoles: Role[]; siteName: string }) {
  const hall = useQuery({
    queryKey: ["hall"],
    queryFn: () => api.getHall({}),
    refetchInterval: (q) => {
      const busy = q.state.data?.roles.some((r) => ["parsing", "thinking", "working", "meeting", "reviewing", "waiting_approval"].includes(r.presenceStatus));
      return busy ? 2000 : 6000;
    },
    placeholderData: keepPreviousData,
  });
  // 大厅数据还没回来/轮询失败时用外壳已有的角色垫底，
  // 避免场景先空无一人、数据到了再整批冒出来（像刷新一样闪）。
  const roles = useStableMeetingRoles(hall.data?.roles ?? fallbackRoles);
  // selectedId 只代表用户明确点选的角色：默认没点选时大厅只显示小名牌，
  // 不展开详情大卡片、不聚焦视角；下方详情卡没点选时仍默认展示经理。
  // 选中状态保存下来：切到其他页面再切回、或刷新后，仍选中同一个人
  // （详情卡与聚焦视角一并恢复）；角色已被删除则自动清除。
  const [selectedId, setSelectedId] = useState<number | null>(
    () => loadHallSnapshot()?.selectedId ?? null,
  );
  useEffect(() => { saveHallSelected(selectedId); }, [selectedId]);
  useEffect(() => {
    if (selectedId != null && roles.length > 0 && !roles.some((r) => r.id === selectedId)) {
      setSelectedId(null);
    }
  }, [roles, selectedId]);
  const explicitSelectedId = roles.some((r) => r.id === selectedId) ? selectedId : null;
  const selected: Role | undefined =
    roles.find((r) => r.id === explicitSelectedId) ?? roles.find((r) => r.isManager) ?? roles[0];
  // 空闲活动（纯表现层）：随机去刷手机/喝茶/看书/休息，错开节奏
  const idleAssignments = useIdleActivities(roles);

  return (
    <div className="mx-auto w-full max-w-6xl p-4 sm:p-6">
      <div className="overflow-hidden rounded-2xl border border-[var(--border)] bg-[var(--surface)] shadow-sm">
        <HallCanvas roles={roles} selectedId={explicitSelectedId} onSelect={setSelectedId} idleAssignments={idleAssignments} siteName={siteName} />
      </div>
      <div className="mt-4 grid gap-4 lg:grid-cols-5">
        <section aria-label="角色详情" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 lg:col-span-2">
          {selected ? (
            <>
              <div className="flex items-center gap-3">
                <Avatar name={selected.name} color={selected.color} size={48} />
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-lg font-semibold">{selected.name}</h2>
                  <p className="text-sm text-[var(--dim)]">{selected.title || "未设职位"}</p>
                </div>
                <Badge
                  text={presenceLabel(selected)}
                  status={effectivePresence(selected)}
                />
              </div>
              <dl className="mt-4 space-y-2 text-sm">
                <div className="flex gap-2">
                  <dt className="w-20 shrink-0 text-[var(--dim)]">当前动态</dt>
                  {/* 预留两行高度：动态文案变长变短时卡片不上下跳 */}
                  <dd className="min-h-10">{selected.inMeeting && !selected.isManager
                    ? `在会议区开会${selected.meetingGroupName ? `（${selected.meetingGroupName}）` : ""}`
                    : idleActivityLabel(selected, roles, idleAssignments)
                      ?? (selected.presenceNote || "在工位待命")}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="w-20 shrink-0 text-[var(--dim)]">当前任务</dt>
                  <dd>{selected.currentTaskTitle || "—"}</dd>
                </div>
                <div className="flex gap-2">
                  <dt className="w-20 shrink-0 text-[var(--dim)]">驱动方式</dt>
                  <dd>{selected.isManager
                    ? "Muse 本人（后台 Agent）"
                    : selected.bound
                      ? `${selected.serverName ?? ""}${selected.modelLabel ? ` · ${selected.modelLabel}` : " · 服务器默认模型"}`
                      : "待绑定 OpenCode（服务器 + 模型）"}</dd>
                </div>
                {selected.skills && (
                  <div className="flex gap-2">
                    <dt className="w-20 shrink-0 text-[var(--dim)]">擅长</dt>
                    <dd>{selected.skills}</dd>
                  </div>
                )}
              </dl>
              <div className="mt-4 flex flex-wrap gap-2">
                <button type="button" className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-medium text-[var(--on-accent)]"
                  onClick={() => go("chat")}>
                  去群里发需求
                </button>
                <button type="button" className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-medium"
                  onClick={() => go("roles")}>
                  角色管理
                </button>
              </div>
            </>
          ) : (
            <p className="text-sm text-[var(--dim)]">加载中…</p>
          )}
          <div className="mt-5 border-t border-[var(--border)] pt-4">
            <h3 className="mb-2 text-sm font-semibold">全部角色</h3>
            <ul className="space-y-1">
              {roles.map((r) => (
                <li key={r.id}>
                  <button type="button"
                    onClick={() => setSelectedId((prev) => (prev === r.id ? null : r.id))}
                    aria-pressed={explicitSelectedId === r.id}
                    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm ${
                      explicitSelectedId === r.id ? "bg-[var(--accent-soft)]" : "hover:bg-[var(--surface-2)]"
                    }`}>
                    <Avatar name={r.name} color={r.color} size={26} />
                    <span className="flex-1 truncate font-medium">{r.name}</span>
                    <span className="truncate text-xs text-[var(--dim)]">{r.title}</span>
                    <Badge text={presenceLabel(r)} status={effectivePresence(r)} />
                  </button>
                </li>
              ))}
            </ul>
            {roles.length <= 1 && (
              <p className="mt-2 text-sm text-[var(--dim)]">
                现在只有经理一个人。到
                <button type="button" className="mx-1 font-medium text-[var(--accent)]" onClick={() => go("servers")}>OpenCode 服务器</button>
                添加服务器并测试同步，再到
                <button type="button" className="mx-1 font-medium text-[var(--accent)]" onClick={() => go("roles")}>角色管理</button>
                建角色绑定服务器与模型，大厅就会热闹起来。
              </p>
            )}
          </div>
        </section>

        <section aria-label="最近动态" className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-5 lg:col-span-3">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">最近动态</h2>
            <button type="button" className="text-sm font-medium text-[var(--accent)]" onClick={() => go("logs")}>
              全部日志
            </button>
          </div>
          {hall.data?.recent.length ? (
            /* 限高内部滚动：新动态进来只在列表内更新，不把整页顶下去 */
            <ul className="max-h-[420px] space-y-2.5 overflow-y-auto pr-1">
              {hall.data.recent.map((e) => (
                <li key={e.id} className="flex items-baseline gap-3 text-sm">
                  <span className="tnum shrink-0 text-xs text-[var(--dim)]">{fmtTime(e.createdAt)}</span>
                  <span className="min-w-0 break-words">{e.text}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-[var(--dim)]">
              还没有动态。去项目群聊发布第一条需求，经理接单、拆任务、派角色的每一步都会出现在这里。
            </p>
          )}
        </section>
      </div>
    </div>
  );
}
