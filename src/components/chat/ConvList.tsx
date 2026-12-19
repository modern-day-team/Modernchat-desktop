import { useState } from "react";
import {
  BellOff,
  MessageSquarePlus,
  Pin,
  Plug,
  Search,
  Star,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { convTitle, previewOf } from "@/hooks/useChat";
import type { Conversation } from "@/core/network";
import { ChatAvatar } from "./ChatAvatar";

interface Props {
  conversations: Conversation[];
  activeId: number | null;
  onSelect: (id: number) => void;
  onTogglePin: (c: Conversation) => void;
  onToggleMute: (c: Conversation) => void;
  onToggleArchive: (c: Conversation) => void;
  onRemove: (c: Conversation) => void;
  onNewChat: () => void;
  onOpenSearch: () => void;
  onOpenFavorites: () => void;
  onOpenPlugins: () => void;
}

type FilterKey = "all" | "unread" | "single" | "group" | "archived";

const FILTERS: { key: FilterKey; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "unread", label: "未读" },
  { key: "single", label: "单聊" },
  { key: "group", label: "群聊" },
  { key: "archived", label: "归档" },
];

function timeOf(c: Conversation): string {
  if (!c.lastMessageAt) return "";
  const d = new Date(c.lastMessageAt);
  if (Number.isNaN(d.getTime())) return "";
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (sameDay) return hm;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "昨天";
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

export default function ConvList({
  conversations,
  activeId,
  onSelect,
  onTogglePin,
  onToggleMute,
  onToggleArchive,
  onRemove,
  onNewChat,
  onOpenSearch,
  onOpenFavorites,
  onOpenPlugins,
}: Props) {
  const [kw, setKw] = useState("");
  const [filter, setFilter] = useState<FilterKey>("all");
  const [menuFor, setMenuFor] = useState<number | null>(null);

  const filtered = conversations
    .filter((c) => {
      if (filter === "archived") return c.archived === true;
      if (c.archived) return false;
      if (filter === "unread" && !c.unreadCount) return false;
      if (filter === "single" && c.type !== 1) return false;
      if (filter === "group" && c.type !== 2) return false;
      if (kw) {
        const t = convTitle(c) + (c.lastMessagePreview ?? "");
        if (!t.toLowerCase().includes(kw.toLowerCase())) return false;
      }
      return true;
    })
    // 置顶在前；同级按最后消息时间倒序（服务端已按时间排序，这里只做置顶分区）
    .sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false));

  const totalUnread = conversations.reduce((sum, c) => sum + (c.unreadCount ?? 0), 0);

  function onAction(c: Conversation, action: string) {
    setMenuFor(null);
    if (action === "pin") onTogglePin(c);
    else if (action === "mute") onToggleMute(c);
    else if (action === "archive") onToggleArchive(c);
    else if (action === "remove") onRemove(c);
  }

  return (
    <aside className="flex h-full flex-col border-r bg-card">
      <header className="flex items-center justify-between px-4 py-3.5">
        <strong className="text-[16px]">ModernChat</strong>
        <div className="flex items-center gap-1">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7" onClick={onOpenSearch} title="搜索消息">
                <Search className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>搜索消息</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7" onClick={onOpenFavorites} title="收藏夹">
                <Star className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>收藏夹</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7" onClick={onOpenPlugins} title="插件">
                <Plug className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>插件</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button variant="ghost" size="icon" className="size-7" onClick={onNewChat} title="新建会话">
                <MessageSquarePlus className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>新建会话</TooltipContent>
          </Tooltip>
        </div>
      </header>

      <div className="px-3 pb-2">
        <Input
          value={kw}
          onChange={(e) => setKw(e.target.value)}
          placeholder="搜索会话"
          className="h-8 bg-background text-xs"
        />
      </div>

      <div className="flex gap-1 overflow-x-auto px-3 pb-2">
        {FILTERS.map((f) => (
          <button
            key={f.key}
            type="button"
            className={cn(
              "flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs whitespace-nowrap transition-colors",
              filter === f.key
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
            )}
            onClick={() => setFilter(f.key)}
          >
            {f.label}
            {f.key === "unread" && totalUnread > 0 && (
              <span className="tabular-nums">{totalUnread}</span>
            )}
          </button>
        ))}
      </div>

      <ScrollArea className="min-h-0 flex-1">
        <div>
          {filtered.map((c) => (
            <div
              key={c.id}
              className={cn(
                "relative flex cursor-pointer gap-2.5 px-3 py-2.5 transition-colors hover:bg-accent",
                c.id === activeId && "bg-accent",
              )}
              onClick={() => {
                setMenuFor(null);
                onSelect(c.id);
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenuFor(menuFor === c.id ? null : c.id);
              }}
            >
              <div className="relative flex-none">
                <ChatAvatar
                  name={convTitle(c)}
                  color={c.peer?.avatarColor}
                  group={c.type === 2}
                  size={36}
                />
                {c.pinned && (
                  <Pin className="absolute -right-1 -bottom-1 size-3 rounded-full bg-card p-0.5 text-primary" />
                )}
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate text-[13px] font-medium">
                    {convTitle(c) || `会话 ${c.id}`}
                  </span>
                  {c.muted && <BellOff className="size-3 shrink-0 text-muted-foreground" />}
                  <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                    {timeOf(c)}
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">
                    {previewOf(c.lastMessageType, c.lastMessagePreview) || "暂无消息"}
                  </span>
                  {!!c.unreadCount &&
                    (c.muted ? (
                      <span className="size-2 shrink-0 rounded-full bg-muted-foreground" />
                    ) : (
                      <Badge
                        variant={c.mentionUnread ? "destructive" : "secondary"}
                        className={cn(
                          "h-4 min-w-[18px] justify-center px-1.5 text-[10px] tabular-nums",
                          // 被 @ 的未读用 destructive（红）区分普通未读（灰），与迁移前 is-mention 语义对齐。
                          !c.mentionUnread && "bg-muted-foreground/70 text-background",
                        )}
                      >
                        {c.unreadCount > 99 ? "99+" : c.unreadCount}
                      </Badge>
                    ))}
                </div>
              </div>

              {menuFor === c.id && (
                <div
                  className="absolute top-9 right-2.5 z-20 flex min-w-[110px] flex-col rounded-md border bg-popover p-1 shadow-lg"
                  onMouseLeave={() => setMenuFor(null)}
                  onClick={(e) => e.stopPropagation()}
                >
                  {[
                    ["pin", c.pinned ? "取消置顶" : "置顶"],
                    ["mute", c.muted ? "取消免打扰" : "免打扰"],
                    ["archive", c.archived ? "取消归档" : "归档"],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className="rounded-sm px-2.5 py-1.5 text-left text-xs hover:bg-accent hover:text-primary"
                      onClick={() => onAction(c, key)}
                    >
                      {label}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="rounded-sm px-2.5 py-1.5 text-left text-xs text-destructive hover:bg-accent"
                    onClick={() => onAction(c, "remove")}
                  >
                    从列表移除
                  </button>
                </div>
              )}
            </div>
          ))}
          {!filtered.length && (
            <p className="px-4 py-6 text-center text-xs text-muted-foreground">暂无会话</p>
          )}
        </div>
      </ScrollArea>
    </aside>
  );
}
