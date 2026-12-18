import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

import ChatView from "./components/ChatView";
import QrLogin from "./components/QrLogin";
import { checkVersion, restoreToken } from "./core/network";

export default function App() {
  const [loggedIn, setLoggedIn] = useState(false);
  /** 钥匙串令牌恢复完成前不渲染任何页面，避免登录页闪一下再跳进聊天 */
  const [booting, setBooting] = useState(true);
  const [version, setVersion] = useState<{
    minVersion: string;
    upgradeRequired: boolean;
    message?: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    void restoreToken()
      .then((token) => {
        if (active) setLoggedIn(!!token);
      })
      .catch(() => {
        if (active) setLoggedIn(false);
      })
      .finally(() => {
        if (active) setBooting(false);
      });
    // 版本协商不阻塞进入应用：失败只影响提示条，不影响聊天
    void checkVersion()
      .then((r) => {
        if (active) setVersion(r);
      })
      .catch(() => {
        if (active) setVersion(null);
      });
    return () => {
      active = false;
    };
  }, []);

  const upgradeMessage =
    version?.upgradeRequired === true ? (version.message ?? "有新版本可用，请升级后使用") : "";

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground">
      {version?.upgradeRequired && (
        <p
          role="status"
          className="flex-none border-b bg-card px-3 py-1.5 text-center text-xs text-destructive"
        >
          最低版本 {version.minVersion} · {upgradeMessage}
        </p>
      )}

      {booting ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3.5 text-muted-foreground">
          <Loader2 className="size-7 animate-spin text-primary" aria-hidden="true" />
          <p className="m-0 text-[13px]">正在恢复登录状态…</p>
        </div>
      ) : !loggedIn ? (
        <div className="m-auto p-4">
          <QrLogin onLoggedIn={() => setLoggedIn(true)} />
        </div>
      ) : (
        <div className="min-h-0 flex-1">
          <ChatView onLoggedOut={() => setLoggedIn(false)} />
        </div>
      )}
    </div>
  );
}
