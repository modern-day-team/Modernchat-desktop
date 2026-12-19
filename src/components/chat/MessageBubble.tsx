import { useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useAttachment } from "@/hooks/useAttachment";
import { isEncrypted } from "@/core/crypto/e2ee";
import { isUploadPath, type Message } from "@/core/network";
import type { PanelDesc } from "@/core/plugin/types";
import DeclarativeNode from "@/components/plugin/DeclarativeNode";
import { ChatAvatar } from "./ChatAvatar";

const QUICK_EMOJIS = ["👍", "❤️", "😂", "😮", "😢", "🎉"];

interface Props {
  message: Message;
  mine: boolean;
  /** 会话类型：1=单聊（显示送达状态） 2=群聊（显示昵称） */
  convType: number;
  senderName: string;
  mentionsMe: boolean;
  favorited: boolean;
  customPanel?: PanelDesc | null;
  onQuote: () => void;
  onEdit: () => void;
  onRecall: () => void;
  onFavorite: () => void;
  onForward: () => void;
  onReact: (emoji: string) => void;
  onResend: () => void;
  onPreview: () => void;
}

function replyPreviewOf(m: Message): string {
  const r = m.replyTo;
  if (!r) return "";
  if (r.isRecalled) return "原消息已撤回";
  if (isEncrypted(r.content)) return "[加密消息]";
  const placeholders: Record<string, string> = {
    image: "[图片]",
    audio: "[语音]",
    video: "[视频]",
    sticker: "[表情]",
    file: "[文件]",
    chatcard: "[聊天记录]",
  };
  return placeholders[r.msgType] ?? r.content;
}

export default function MessageBubble({
  message,
  mine,
  convType,
  senderName,
  mentionsMe,
  favorited,
  customPanel,
  onQuote,
  onEdit,
  onRecall,
  onFavorite,
  onForward,
  onReact,
  onResend,
  onPreview,
}: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const attachSrc = useAttachment(message.content);

  const isRecalled = message.isRecalled === true;
  const isMedia = ["image", "sticker"].includes(message.msgType);
  const isAudio = message.msgType === "audio";
  const isVideo = message.msgType === "video";
  const isFile = message.msgType === "file";
  const showSender = !mine && (convType === 2 || message.senderKind === "agent");

  const fileName = decodeURIComponent(message.content.split("/").pop() ?? "") || "文件";

  function copyText() {
    if (isUploadPath(message.content) || message.msgType !== "text") return;
    void navigator.clipboard.writeText(message.content).catch(() => undefined);
    setMenuOpen(false);
  }

  function onMenu(action: string) {
    setMenuOpen(false);
    if (action === "quote") onQuote();
    else if (action === "edit") onEdit();
    else if (action === "recall") onRecall();
    else if (action === "favorite") onFavorite();
    else if (action === "forward") onForward();
  }

  async function downloadFile() {
    if (!attachSrc) return;
    try {
      const res = await fetch(attachSrc);
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      a.download = fileName;
      a.click();
      URL.revokeObjectURL(objUrl);
    } catch {
      // 下载失败静默（消息内容仍在，可重试）
    }
  }

  return (
    <div className={cn("flex max-w-[72%] gap-2 self-start", mine && "flex-row-reverse self-end")}>
      {showSender && <ChatAvatar name={senderName} size={28} />}
      <div className={cn("flex min-w-0 flex-col items-start gap-0.5", mine && "items-end")}>
        {showSender && <span className="text-[11px] text-muted-foreground">{senderName}</span>}
        <div
          className={cn(
            "cursor-pointer rounded-[10px] bg-secondary px-3 py-2 text-[13px] break-words text-secondary-foreground",
            mine && "bg-primary text-primary-foreground",
            message.pending && "opacity-60",
            message.failed && "ring-1 ring-destructive",
            mentionsMe && !mine && "ring-1 ring-destructive",
          )}
          onClick={() => setMenuOpen((v) => !v)}
        >
          {message.replyTo && !isRecalled && (
            <span className="mb-1 block rounded-sm border-l-2 border-current bg-black/8 px-1.5 py-0.5 text-xs opacity-80">
              {message.replyTo.senderNickname}：{replyPreviewOf(message)}
            </span>
          )}
          {message.forwarded && !isRecalled && (
            <span className="mb-0.5 inline-block rounded-sm bg-black/12 px-1 text-[11px]">
              转发
            </span>
          )}

          {isRecalled ? (
            <span className="italic opacity-70">消息已撤回</span>
          ) : message.decryptFailed ? (
            <span className="whitespace-pre-wrap">[无法解密的加密消息]</span>
          ) : message.decrypting ? (
            <span className="whitespace-pre-wrap italic opacity-70">正在解密…</span>
          ) : customPanel ? (
            <span className="flex max-w-[260px] min-w-[140px] flex-col gap-1.5">
              {customPanel.body.map((node, i) => (
                <DeclarativeNode key={i} node={node} />
              ))}
            </span>
          ) : isMedia && attachSrc ? (
            <img
              className={cn(
                "block max-h-[220px] max-w-[min(320px,100%)] rounded-md",
                message.msgType === "sticker" ? "max-w-24 cursor-default" : "cursor-zoom-in",
              )}
              src={attachSrc}
              alt="图片"
              onClick={(e) => {
                if (message.msgType === "image") {
                  e.stopPropagation();
                  onPreview();
                }
              }}
            />
          ) : isAudio && attachSrc ? (
            <audio
              className="max-w-[min(320px,100%)]"
              src={attachSrc}
              controls
              preload="metadata"
              onClick={(e) => e.stopPropagation()}
            />
          ) : isVideo && attachSrc ? (
            <video
              className="max-w-[min(320px,100%)] rounded-md"
              src={attachSrc}
              controls
              preload="metadata"
              onClick={(e) => e.stopPropagation()}
            />
          ) : isFile ? (
            <button
              type="button"
              className="flex flex-col gap-0.5 text-left text-inherit"
              onClick={(e) => {
                e.stopPropagation();
                void downloadFile();
              }}
            >
              <span className="underline underline-offset-2">{fileName}</span>
              <span className="text-[11px] opacity-75">点击下载</span>
            </button>
          ) : (
            <span className="whitespace-pre-wrap">
              {message.content || (message.streaming ? "正在生成…" : "")}
            </span>
          )}

          {message.editedAt && !isRecalled && (
            <span className="ml-1.5 inline-block text-[11px] opacity-75">已编辑</span>
          )}
          {message.streaming ? (
            <span className="ml-1.5 inline-block text-[11px] opacity-75">生成中…</span>
          ) : message.pending ? (
            <span className="ml-1.5 inline-block text-[11px] opacity-75">发送中…</span>
          ) : message.failed ? (
            <button
              type="button"
              className="ml-1.5 inline-block text-[11px] underline underline-offset-2 text-inherit"
              onClick={(e) => {
                e.stopPropagation();
                onResend();
              }}
            >
              发送失败，点击重发
            </button>
          ) : mine && convType === 1 && message.deliveredAt ? (
            <span className="ml-1.5 inline-block text-[11px] opacity-75">已送达</span>
          ) : null}
        </div>

        {!!message.reactions?.length && (
          <div className="flex gap-1">
            {message.reactions.map((r) => (
              <button
                key={r.emoji}
                type="button"
                className={cn(
                  "rounded-full bg-secondary px-1.5 py-0.5 text-xs text-secondary-foreground",
                  r.mine && "ring-1 ring-primary",
                )}
                onClick={(e) => {
                  e.stopPropagation();
                  onReact(r.emoji);
                }}
              >
                {r.emoji} <span className="tabular-nums">{r.count}</span>
              </button>
            ))}
          </div>
        )}

        {menuOpen && !isRecalled && !message.streaming && (
          <div
            className="flex flex-wrap gap-1 rounded-md border bg-popover p-1 shadow-md"
            onMouseLeave={() => setMenuOpen(false)}
          >
            <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => onMenu("quote")}>
              引用
            </Button>
            {message.msgType === "text" && !isUploadPath(message.content) && (
              <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={copyText}>
                复制
              </Button>
            )}
            <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => onMenu("favorite")}>
              {favorited ? "取消收藏" : "收藏"}
            </Button>
            <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => onMenu("forward")}>
              转发
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-6 px-1.5 text-xs"
              onClick={(e) => {
                e.stopPropagation();
                setEmojiOpen((v) => !v);
              }}
            >
              回应
            </Button>
            {mine && message.msgType === "text" && (
              <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => onMenu("edit")}>
                编辑
              </Button>
            )}
            {mine && (
              <Button variant="ghost" size="sm" className="h-6 px-1.5 text-xs" onClick={() => onMenu("recall")}>
                撤回
              </Button>
            )}
          </div>
        )}
        {emojiOpen && (
          <div
            className="flex gap-1 rounded-md border bg-popover p-1 text-[16px] shadow-md"
            onMouseLeave={() => setEmojiOpen(false)}
          >
            {QUICK_EMOJIS.map((e) => (
              <button
                key={e}
                type="button"
                className="rounded px-1 hover:bg-accent"
                onClick={(ev) => {
                  ev.stopPropagation();
                  onReact(e);
                  setEmojiOpen(false);
                }}
              >
                {e}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
