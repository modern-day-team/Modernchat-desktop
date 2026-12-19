import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { convTitle, previewOf } from "@/hooks/useChat";
import type { Conversation, Message } from "@/core/network";
import { ChatAvatar } from "./ChatAvatar";

interface Props {
  conversations: Conversation[];
  target: Message | null;
  activeId: number | null;
  onClose: () => void;
  onForward: (convId: number) => void;
}

export default function ForwardDialog({
  conversations,
  target,
  activeId,
  onClose,
  onForward,
}: Props) {
  const [kw, setKw] = useState("");
  const [done, setDone] = useState(false);
  const closeTimer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (closeTimer.current) window.clearTimeout(closeTimer.current);
    },
    [],
  );

  if (!target) return null;

  const filtered = conversations.filter((c) => {
    if (!kw) return true;
    const t = convTitle(c) + (c.lastMessagePreview ?? "");
    return t.toLowerCase().includes(kw.toLowerCase());
  });

  function confirm(c: Conversation) {
    onForward(c.id);
    setDone(true);
    closeTimer.current = window.setTimeout(onClose, 600);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[70vh] w-[380px] max-w-[92vw] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b px-4 py-3">
          <DialogTitle>转发到…</DialogTitle>
        </DialogHeader>
        <p className="m-0 px-4 pt-3 pb-2 text-xs text-muted-foreground">
          {done
            ? "已转发"
            : `「${target.msgType === "text" ? target.content.slice(0, 24) : "消息"}」`}
        </p>
        <div className="px-4 pb-2.5">
          <Input
            value={kw}
            onChange={(e) => setKw(e.target.value)}
            placeholder="搜索会话"
            className="h-8 text-xs"
          />
        </div>
        <ScrollArea className="min-h-0 flex-1 border-t">
          <div>
            {filtered.map((c) => (
              <button
                key={c.id}
                type="button"
                disabled={c.id === activeId}
                className="flex w-full items-center gap-2.5 px-4 py-2.5 text-left transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-40"
                onClick={() => confirm(c)}
              >
                <ChatAvatar name={convTitle(c)} group={c.type === 2} size={30} />
                <span className="shrink-0 text-[13px]">{convTitle(c)}</span>
                <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                  {previewOf(c.lastMessageType, c.lastMessagePreview) || "暂无消息"}
                </span>
              </button>
            ))}
            {!filtered.length && (
              <p className="py-6 text-center text-xs text-muted-foreground">没有匹配的会话</p>
            )}
          </div>
        </ScrollArea>
        <div className="border-t px-4 py-2">
          <Button variant="link" size="sm" className="h-auto p-0" onClick={onClose}>
            关闭
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
