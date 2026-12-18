import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { PanelDesc } from "@/core/plugin/types";
import DeclarativeNode from "./DeclarativeNode";

interface Props {
  pluginId: number;
  panel: PanelDesc;
  onAction: (pluginId: number, action: string, value?: unknown) => void;
  onRemove: (pluginId: number) => void;
}

/** 插件侧栏面板容器：标题 + 描述式 UI 节点 + 动作回传。 */
export default function PluginPanel({ pluginId, panel, onAction, onRemove }: Props) {
  return (
    <div className="flex min-h-0 flex-col">
      <header className="flex items-center justify-between border-b px-3.5 py-2.5">
        <strong className="truncate text-[13px]">{panel.title || "插件面板"}</strong>
        <Button
          variant="ghost"
          size="icon"
          className="size-6 text-muted-foreground hover:text-destructive"
          title="收起面板"
          onClick={() => onRemove(pluginId)}
        >
          <X className="size-3.5" />
        </Button>
      </header>
      <div className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto px-3.5 py-3">
        {panel.body.map((node, i) => (
          <DeclarativeNode
            key={i}
            node={node}
            onAction={(action, value) => onAction(pluginId, action, value)}
          />
        ))}
      </div>
    </div>
  );
}
