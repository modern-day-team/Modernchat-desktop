import { useState } from "react";
import { Check } from "lucide-react";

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
import { cn } from "@/lib/utils";
import type { Conversation, UserBrief } from "@/core/network";
import { ChatAvatar } from "./ChatAvatar";

interface Props {
  friends: { id: number; friend: UserBrief }[];
  groupConv: Conversation | null;
  members: { userId: number }[];
  onClose: () => void;
  onStartSingle: (user: UserBrief) => void;
  onCreateGroup: (name: string) => void;
  onInvite: (convId: number, userIds: number[]) => void;
}

type Mode = "single" | "group" | "invite";

export default function NewChatDialog({
  friends,
  groupConv,
  members,
  onClose,
  onStartSingle,
  onCreateGroup,
  onInvite,
}: Props) {
  const [mode, setMode] = useState<Mode>(groupConv ? "invite" : "single");
  const [kw, setKw] = useState("");
  const [groupName, setGroupName] = useState("");
  const [picked, setPicked] = useState<number[]>([]);

  const filteredFriends = friends.filter((f) => {
    const u = f.friend;
    const t = `${u.nickname} ${u.username}`;
    return !kw || t.toLowerCase().includes(kw.toLowerCase());
  });

  const title =
    mode === "single"
      ? "发起单聊"
      : mode === "group"
        ? "创建群聊"
        : `邀请入群（${groupConv?.name ?? ""}）`;

  function togglePick(userId: number) {
    setPicked((list) =>
      list.includes(userId) ? list.filter((id) => id !== userId) : [...list, userId],
    );
  }

  function confirmGroup() {
    const name = groupName.trim();
    if (name) onCreateGroup(name);
  }

  function confirmInvite() {
    if (groupConv && picked.length) onInvite(groupConv.id, [...picked]);
  }

  function inGroup(userId: number): boolean {
    return !!members.some((m) => m.userId === userId);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[72vh] w-[400px] max-w-[92vw] flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b px-4 py-3">
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>

        {!groupConv && (
          <div className="px-4 pt-3">
            <Tabs value={mode} onValueChange={(v) => setMode(v as Mode)}>
              <TabsList>
                <TabsTrigger value="single">单聊</TabsTrigger>
                <TabsTrigger value="group">群聊</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>
        )}

        {mode === "group" && (
          <div className="flex items-center gap-2 px-4 pt-3">
            <Input
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              placeholder="群名称（1-30 字）"
              maxLength={30}
              className="h-8 text-xs"
              onKeyDown={(e) => {
                if (e.key === "Enter") confirmGroup();
              }}
            />
            <Button size="sm" disabled={!groupName.trim()} onClick={confirmGroup}>
              创建
            </Button>
          </div>
        )}

        {mode === "invite" && (
          <div className="flex items-center justify-between gap-2 px-4 pt-3">
            <span className="text-xs text-muted-foreground">已选 {picked.length} 人</span>
            <Button size="sm" disabled={!picked.length} onClick={confirmInvite}>
              邀请
            </Button>
          </div>
        )}

        <div className="px-4 pt-3 pb-2.5">
          <Input
            value={kw}
            onChange={(e) => setKw(e.target.value)}
            placeholder="搜索好友"
            className="h-8 text-xs"
          />
        </div>

        <ScrollArea className="min-h-0 flex-1 border-t">
          <div>
            {filteredFriends.map((f) => {
              const disabled = mode === "invite" && inGroup(f.friend.id);
              const isPicked = picked.includes(f.friend.id);
              return (
                <button
                  key={f.id}
                  type="button"
                  disabled={disabled}
                  className={cn(
                    "flex w-full items-center gap-2.5 px-4 py-2 text-left transition-colors hover:bg-accent disabled:cursor-default disabled:opacity-45",
                    isPicked && "bg-accent ring-1 ring-primary",
                  )}
                  onClick={() =>
                    mode === "single" ? onStartSingle(f.friend) : togglePick(f.friend.id)
                  }
                >
                  <ChatAvatar
                    name={f.friend.nickname}
                    color={f.friend.avatarColor}
                    size={32}
                  />
                  <span className="text-[13px]">{f.friend.nickname}</span>
                  <span className="text-xs text-muted-foreground">@{f.friend.username}</span>
                  {disabled && <span className="ml-auto text-xs text-muted-foreground">已在群</span>}
                  {isPicked && <Check className="ml-auto size-4 text-primary" />}
                </button>
              );
            })}
            {!filteredFriends.length && (
              <p className="py-7 text-center text-xs text-muted-foreground">
                没有好友，先去 Web 端添加好友吧
              </p>
            )}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
