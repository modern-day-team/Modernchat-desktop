import { useState } from "react";
import { Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { previewOf } from "@/hooks/useChat";
import type { SearchHit } from "@/core/network";

interface Props {
  hits: SearchHit[];
  searching: boolean;
  activeTitle: string;
  hasActive: boolean;
  activeId: number | null;
  onClose: () => void;
  onSearch: (kw: string, convId?: number) => void;
  onOpenConv: (convId: number) => void;
}

function timeOf(h: SearchHit): string {
  const d = new Date(h.createdAt);
  return Number.isNaN(d.getTime())
    ? ""
    : `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export default function SearchPanel({
  hits,
  searching,
  activeTitle,
  hasActive,
  activeId,
  onClose,
  onSearch,
  onOpenConv,
}: Props) {
  const [kw, setKw] = useState("");
  const [scope, setScope] = useState<"conv" | "all">(hasActive ? "conv" : "all");

  function run(nextScope?: "conv" | "all") {
    const key = kw.trim();
    if (!key) return;
    const target = nextScope ?? scope;
    onSearch(key, target === "conv" && activeId !== null ? activeId : undefined);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[70vh] w-[460px] max-w-[92vw] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b px-4 py-3">
          <DialogTitle>搜索消息{activeTitle ? ` · ${activeTitle}` : ""}</DialogTitle>
        </DialogHeader>

        <div className="flex gap-2 px-4 pt-3 pb-2">
          <Input
            value={kw}
            onChange={(e) => setKw(e.target.value)}
            placeholder="输入关键词（≥2 字效果最佳）"
            className="h-8 text-xs"
            autoFocus
            onKeyDown={(e) => {
              if (e.key === "Enter") run();
            }}
          />
          <Button size="sm" disabled={!kw.trim()} onClick={() => run()}>
            <Search className="size-3.5" /> 搜索
          </Button>
        </div>

        <div className="px-4 pb-2.5">
          <Tabs
            value={scope}
            onValueChange={(v) => {
              const next = v as "conv" | "all";
              setScope(next);
              run(next);
            }}
          >
            <TabsList>
              <TabsTrigger value="conv" disabled={!hasActive}>
                当前会话
              </TabsTrigger>
              <TabsTrigger value="all">全部会话</TabsTrigger>
            </TabsList>
          </Tabs>
        </div>

        {searching ? (
          <p className="py-6 text-center text-xs text-muted-foreground">搜索中…</p>
        ) : (
          <ScrollArea className="min-h-0 flex-1 border-t">
            <div>
              {hits.map((h) => (
                <button
                  key={h.messageId}
                  type="button"
                  className="flex w-full flex-col gap-1 border-b px-4 py-2.5 text-left transition-colors last:border-b-0 hover:bg-accent"
                  onClick={() => onOpenConv(h.conversationId)}
                >
                  <span className="flex items-center gap-2 text-xs">
                    <strong className="text-[13px]">{h.convName}</strong>
                    <span className="text-muted-foreground">{h.senderNickname}</span>
                    <span className="ml-auto text-[11px] tabular-nums text-muted-foreground">
                      {timeOf(h)}
                    </span>
                  </span>
                  <span className="truncate text-[13px] text-muted-foreground">
                    {previewOf(h.msgType, h.content)}
                  </span>
                </button>
              ))}
              {!hits.length && kw && (
                <p className="py-6 text-center text-xs text-muted-foreground">
                  没有找到匹配的消息
                </p>
              )}
            </div>
          </ScrollArea>
        )}
        <div className="border-t px-4 py-2">
          <Button variant="link" size="sm" className="h-auto p-0" onClick={onClose}>
            关闭
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
