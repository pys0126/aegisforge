// 保存卡死修复：SDK 的 action fetch 没有超时，请求一旦在传输途中挂住，
// mutation 就永远 pending（按钮一直「保存中…」、无报错、列表不刷新）。
// 这里给每个 action 套一个与它真实耗时匹配的超时：超时即中断请求，
// mutation 进入 onError，界面恢复可点并核对是否已落库（见各编辑器）。
// 长耗时 action（测试连接、附件解析/上传、发需求唤醒经理）单独放宽，
// 不误杀正常慢请求。

const ACTION_TIMEOUT_MS: Record<string, number> = {
  testServer: 90_000, // info + Agent/模型同步
  replyPermission: 45_000,
  stopGroupWork: 60_000, // 逐个中断 OpenCode 会话
  updateTask: 90_000, // 停止/重试要连 OpenCode
  analyzeAttachment: 240_000, // 多媒体特征解析（模型推理）
  uploadAttachment: 240_000, // 大附件上传 + 解析
  postMessage: 90_000, // 落库 + 唤醒经理 Agent
  deleteGroup: 180_000, // 可选同时到多台服务器 rm -rf 删项目目录
  saveGroup: 360_000, // 新建群克隆 Git 仓库可能要几分钟（服务端克隆上限 5 分钟）
};
const DEFAULT_TIMEOUT_MS = 20_000; // 保存/删除/列表等纯数据库操作，正常毫秒级

function actionNameOf(init?: RequestInit): string {
  try {
    if (typeof init?.body === "string") {
      const parsed = JSON.parse(init.body) as { action?: unknown };
      if (typeof parsed.action === "string") return parsed.action;
    }
  } catch { /* 解析不了就用默认超时 */ }
  return "";
}

export function timeoutMsForAction(action: string): number {
  return ACTION_TIMEOUT_MS[action] ?? DEFAULT_TIMEOUT_MS;
}

/** 带超时的 fetch，注入 createActionClient。超时后请求被真正中断（abort）。 */
export const timedFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
  const ms = timeoutMsForAction(actionNameOf(init));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const upstream = init?.signal;
  if (upstream) {
    if (upstream.aborted) controller.abort();
    else upstream.addEventListener("abort", () => controller.abort(), { once: true });
  }
  return fetch(input, { ...init, signal: controller.signal }).finally(() => clearTimeout(timer));
};

/**
 * 请求超时/连接中断时，服务端可能已经落库、只是响应没回来（本次故障正是如此：
 * 群名已改好，界面却一直「保存中」）。SDK 把这类错误包装成 status 0 的
 * SpaceActionError，文案为英文的 outcome-unknown 提示。
 */
export function isOutcomeUnknown(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const e = error as { status?: unknown; message?: unknown };
  if (e.status === 0) return true;
  const msg = typeof e.message === "string" ? e.message : "";
  return /could not confirm|timed out|timeout|abort/i.test(msg);
}

const GENERIC_ENGLISH = /^(something went wrong|the app is busy|your session has been refreshed|space is no longer available)/i;

/**
 * 从 SDK 错误的 detail 里找回服务端 action 抛出的原文。
 * SDK 只透传单行、≤500 字的自有错误，其余一律换成英文通用提示
 * （"Something went wrong. Please try again."）——2026-12-31 真机删群
 * 删目录失败时，服务端具体的中文原因就这样被吞了。detail 里保留着
 * 响应体原文（action 名 + 状态码 + JSON），从中提取中文原因透传到吐司。
 */
function serverMessageFromDetail(error: unknown): string {
  if (!error || typeof error !== "object") return "";
  const detail = (error as { detail?: unknown }).detail;
  if (typeof detail !== "string" || !detail) return "";
  let text = "";
  const jsonStart = detail.indexOf("{");
  if (jsonStart >= 0) {
    try {
      const body = JSON.parse(detail.slice(jsonStart)) as { error?: unknown; message?: unknown };
      const raw = typeof body.error === "string" ? body.error
        : body.error && typeof body.error === "object"
          ? (body.error as { message?: unknown }).message
          : body.message;
      if (typeof raw === "string") text = raw;
    } catch { /* 不是 JSON 就走下面的原文兜底 */ }
  }
  if (!text) text = detail;
  text = text.replace(/^Error:\s*/, "").split("\n")[0]?.trim() ?? "";
  // 只透传带中文的服务端原因；英文崩溃信息（TypeError 等）不往界面上贴
  if (!/[\u4e00-\u9fff]/.test(text)) return "";
  return text.length > 600 ? `${text.slice(0, 599)}…` : text;
}

/** 把错误翻成用户能看懂的话；未知结果类错误给出明确的下一步。 */
export function friendlyError(error: unknown): string {
  if (isOutcomeUnknown(error)) {
    return "请求超时或连接中断，暂时无法确认结果。内容还保留着，请重试一次。";
  }
  const message = error instanceof Error ? error.message : "";
  if (message && /[\u4e00-\u9fff]/.test(message)) return message;
  // message 被 SDK 换成英文通用提示时，从 detail 找回服务端中文原文
  const serverMessage = serverMessageFromDetail(error);
  if (serverMessage) return serverMessage;
  if (message && !GENERIC_ENGLISH.test(message)) return message;
  return "操作失败，请重试。";
}
