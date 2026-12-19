import { useMemo } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { previewOf } from "@/hooks/useChat";
import type { FavoriteItem } from "@/core/network";

interface Props {
  favorites: FavoriteItem[];
  onClose: () => void;
  onOpenConv: (convId: number) => void;
}

function timeOf(f: FavoriteItem): string {
  const d = new Date(f.favoritedAt);
  return Number.isNaN(d.getTime())
    ? ""
    : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export default function FavoritesDrawer({ favorites, onClose, onOpenConv }: Props) {
  const sorted = useMemo(() => [...favorites].reverse(), [favorites]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[70vh] w-[440px] max-w-[92vw] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b px-4 py-3">
          <DialogTitle>收藏夹</DialogTitle>
        </DialogHeader>
        {!sorted.length ? (
          <p className="px-4 py-8 text-center text-xs text-muted-foreground">
            还没有收藏。右键消息即可收藏。
          </p>
        ) : (
          <ScrollArea className="flex-1">
            <div>
              {sorted.map((f) => (
                <button
                  key={f.messageId}
                  type="button"
                  className="flex w-full flex-col gap-1 border-b px-4 py-2.5 text-left transition-colors last:border-b-0 hover:bg-accent"
                  onClick={() => onOpenConv(f.conversationId)}
                >
                  <span className="flex items-center gap-2 text-xs">
                    <strong className="text-[13px]">{f.senderNickname}</strong>
                    <span className="truncate text-muted-foreground">{f.convName}</span>
                    <span className="ml-auto text-[11px] tabular-nums text-muted-foreground">
                      {timeOf(f)}
                    </span>
                  </span>
                  <span className="truncate text-[13px] text-muted-foreground">
                    {f.isRecalled
                      ? "原消息已撤回"
                      : f.content.startsWith("enc1.")
                        ? "[加密消息]"
                        : previewOf(f.msgType, f.content)}
                  </span>
                </button>
              ))}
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
