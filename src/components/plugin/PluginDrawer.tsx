import { useEffect, useRef, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  installPluginFromFile,
  installPluginFromUrl,
  listPlugins,
  setPluginEnabled,
  uninstallPlugin,
  type PluginInstallResult,
} from "@/core/network";
import type { Plugin } from "@/core/plugin/types";
import type { PluginHost } from "@/hooks/usePluginHost";

interface Props {
  host: PluginHost;
  onClose: () => void;
}

/**
 * 插件管理抽屉：列表 / 上传安装 / URL 安装 / 权限确认 / 启停 / 卸载。
 * 安装响应带 X-Plugin-Perms-Changed 时必须重新确认权限后才启用。
 */
export default function PluginDrawer({ host, onClose }: Props) {
  const [plugins, setPlugins] = useState<Plugin[]>([]);
  const [loading, setLoading] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState("");
  const [urlInput, setUrlInput] = useState("");
  const [pendingInstall, setPendingInstall] = useState<PluginInstallResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  async function load() {
    setLoading(true);
    try {
      setPlugins((await listPlugins()) ?? []);
    } catch {
      // 保留旧列表
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let alive = true;
    void listPlugins()
      .then((list) => {
        if (alive) setPlugins(list ?? []);
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  async function onPickFile(ev: React.ChangeEvent<HTMLInputElement>) {
    const input = ev.target;
    const file = input.files?.[0];
    input.value = "";
    if (!file) return;
    setInstalling(true);
    setError("");
    try {
      const r = await installPluginFromFile(file);
      setPendingInstall(r);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "安装失败");
    } finally {
      setInstalling(false);
    }
  }

  async function onInstallUrl() {
    const url = urlInput.trim();
    if (!url) return;
    setInstalling(true);
    setError("");
    try {
      const r = await installPluginFromUrl(url);
      setPendingInstall(r);
      setUrlInput("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "安装失败");
    } finally {
      setInstalling(false);
    }
  }

  async function confirmInstall() {
    if (!pendingInstall) return;
    try {
      const updated = await setPluginEnabled(pendingInstall.plugin.id, true);
      await host.reloadPlugin(updated);
      setPendingInstall(null);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "启用失败");
    }
  }

  async function toggle(p: Plugin) {
    try {
      const updated = await setPluginEnabled(p.id, !p.enabled);
      await host.reloadPlugin(updated);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    }
  }

  async function remove(p: Plugin) {
    try {
      await uninstallPlugin(p.id);
      await host.reloadPlugin({ ...p, enabled: false });
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "卸载失败");
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[76vh] w-[480px] max-w-[92vw] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b px-4 py-3">
          <DialogTitle>插件管理</DialogTitle>
        </DialogHeader>

        <div className="flex gap-2 px-4 pt-3 pb-2">
          <Button
            variant="secondary"
            size="sm"
            disabled={installing}
            onClick={() => fileInputRef.current?.click()}
          >
            {installing ? "安装中…" : "上传安装"}
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".js,.ts,.mjs,.mts"
            hidden
            onChange={(e) => void onPickFile(e)}
          />
          <Input
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="或粘贴插件 URL（https）"
            className="h-8 flex-1 text-xs"
            onKeyDown={(e) => {
              if (e.key === "Enter") void onInstallUrl();
            }}
          />
          <Button
            variant="secondary"
            size="sm"
            disabled={installing || !urlInput.trim()}
            onClick={() => void onInstallUrl()}
          >
            URL 安装
          </Button>
        </div>
        {error && (
          <p className="m-0 px-4 pb-2 text-xs text-destructive" role="alert">
            {error}
          </p>
        )}

        {pendingInstall && (
          <div className="mx-4 mb-2.5 flex flex-col gap-2 rounded-md border border-primary bg-background p-3">
            <strong className="text-[13px]">
              确认启用「{pendingInstall.plugin.name}」{pendingInstall.plugin.version}
            </strong>
            {pendingInstall.permsChanged && (
              <p className="m-0 text-xs text-destructive">
                {pendingInstall.updated
                  ? `升级自 ${pendingInstall.oldVersion ?? "旧版本"}，`
                  : ""}
                权限或域名白名单有变化，请重新确认
              </p>
            )}
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[11px] text-muted-foreground">权限</span>
              {pendingInstall.plugin.permissions.map((p) => (
                <Badge key={p} variant="secondary" className="text-[11px]">
                  {p}
                </Badge>
              ))}
              {pendingInstall.plugin.allowedHosts.length > 0 && (
                <>
                  <span className="text-[11px] text-muted-foreground">网络白名单</span>
                  {pendingInstall.plugin.allowedHosts.map((h) => (
                    <Badge key={h} variant="outline" className="border-destructive text-[11px]">
                      {h}
                    </Badge>
                  ))}
                </>
              )}
            </div>
            <p className="m-0 text-[11px] text-muted-foreground">
              插件运行在隔离沙箱中，拿不到登录凭证；声明权限后可访问对应宿主能力
            </p>
            <div className="flex items-center gap-2.5">
              <Button size="sm" onClick={() => void confirmInstall()}>
                确认启用
              </Button>
              <Button
                variant="link"
                size="sm"
                className="h-auto p-0"
                onClick={() => setPendingInstall(null)}
              >
                稍后
              </Button>
            </div>
          </div>
        )}

        <ScrollArea className="min-h-0 flex-1 border-t">
          <div>
            {loading && <p className="px-4 py-7 text-center text-xs text-muted-foreground">加载中…</p>}
            {!loading && !plugins.length && (
              <p className="px-4 py-7 text-center text-xs text-muted-foreground">
                还没有安装插件。可从官网插件市场下载示例安装。
              </p>
            )}
            {plugins.map((p) => (
              <div key={p.id} className="flex gap-2.5 border-b px-4 py-3 last:border-b-0">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1 text-[13px]">
                    <span>{p.name}</span>
                    <span className="text-[11px] tabular-nums text-muted-foreground">
                      {p.version}
                    </span>
                    {p.globalDisabled && (
                      <Badge variant="destructive" className="text-[10px]">
                        已被站长下架
                      </Badge>
                    )}
                  </div>
                  <p className="my-0.5 truncate text-xs text-muted-foreground">{p.description}</p>
                  <p className="m-0 text-[11px] text-muted-foreground">
                    {p.permissions.join(" · ")}
                  </p>
                </div>
                <div className="flex flex-col items-end gap-1.5">
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto p-0 text-xs"
                    disabled={p.globalDisabled}
                    onClick={() => void toggle(p)}
                  >
                    {p.enabled ? "停用" : "启用"}
                  </Button>
                  <Button
                    variant="link"
                    size="sm"
                    className="h-auto p-0 text-xs text-destructive"
                    onClick={() => void remove(p)}
                  >
                    卸载
                  </Button>
                </div>
              </div>
            ))}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
