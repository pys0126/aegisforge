import { setFailureNoticeText, spaceQueryClient } from "@hatch/space-sdk/client";
import { QueryClientProvider } from "@tanstack/react-query";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { friendlyError } from "./action-timeout";
import "./theme.css";

// 兜底失败提示也说中文并透传服务端原因（正常路径走顶部吐司，见 toast.tsx；
// friendlyError 会从 SDK 错误 detail 里找回被英文通用提示吞掉的中文原文）
setFailureNoticeText((error) => friendlyError(error));

const rootEl = document.querySelector<HTMLElement>("[data-generated-space-root]");
if (!rootEl) {
  throw new Error("missing generated space root element");
}

// If you edit this file: keep `<QueryClientProvider client={spaceQueryClient}>`
// wrapping the app (every space shares the SDK's QueryClient), and keep
// BOTH the `hatch-space-root` class AND the `data-hatch-space-root`
// attribute on the outer div. The SDK styles select on
// `.hatch-space-root[data-hatch-space-root]` to apply mobile safe-area
// insets (notches, gesture bars, etc.), correct viewport sizing, and the
// hosting header/chrome offsets — dropping either breaks layout silently.
createRoot(rootEl).render(
  <StrictMode>
    <QueryClientProvider client={spaceQueryClient}>
      {/* h-full+flex 列：让 App 拿到扣除宿主顶栏/底栏后的确切高度，
          内部自己分滚动区，页面本身不再整页滚动。 */}
      <div className="hatch-space-root flex h-full flex-col" data-hatch-space-root>
        <App />
      </div>
    </QueryClientProvider>
  </StrictMode>,
);
