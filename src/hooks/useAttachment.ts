import { useEffect, useState } from "react";

import { isUploadPath, resolveAttachment } from "../core/network";

/**
 * 附件地址 → 可渲染 URL 的异步解析（浏览器 dev 需要 blob 往返）。
 * Tauri 下 resolveAttachment 同步返回 mcattach 地址，立即就绪。
 * path 变化（乐观替换 / 切消息）时重新解析，旧请求结果被丢弃。
 */
export function useAttachment(path: string): string {
  const [resolved, setResolved] = useState<{ path: string; url: string }>({ path: "", url: "" });

  useEffect(() => {
    if (!path || !isUploadPath(path)) return;
    let active = true;
    void resolveAttachment(path).then((url) => {
      if (active) setResolved({ path, url });
    });
    return () => {
      active = false;
    };
  }, [path]);

  if (!path) return "";
  if (!isUploadPath(path)) return path;
  return resolved.path === path ? resolved.url : "";
}
