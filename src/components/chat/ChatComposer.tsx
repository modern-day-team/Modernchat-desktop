import { useEffect, useRef, useState } from "react";
import { Image as ImageIcon, Mic, Send, Square } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { compressImage, VoiceRecorder } from "@/lib/media";
import type { Conversation, ConversationMember, Message } from "@/core/network";
import { previewOf } from "@/hooks/useChat";

interface Props {
  conv: Conversation | null;
  members: ConversationMember[];
  replyTarget: Message | null;
  myId: number;
  draft: string;
  uploading: boolean;
  error: string;
  onSend: (text: string, mentionIds: number[]) => void;
  onMedia: (msgType: "image" | "audio", blob: Blob, filename: string) => void;
  onTyping: () => void;
  onDraftChange: (text: string) => void;
  onClearReply: () => void;
  onError: (message: string) => void;
}

export default function ChatComposer({
  conv,
  members,
  replyTarget,
  myId,
  draft,
  uploading,
  error,
  onSend,
  onMedia,
  onTyping,
  onDraftChange,
  onClearReply,
  onError,
}: Props) {
  const [recording, setRecording] = useState(false);
  const [recSeconds, setRecSeconds] = useState(0);
  const [mentionPopup, setMentionPopup] = useState(false);
  const [mentionKw, setMentionKw] = useState("");
  const mentionIdsRef = useRef<number[]>([]);
  const [mentionIndex, setMentionIndex] = useState(0);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef(new VoiceRecorder());
  const recordingRef = useRef(false);
  const recTimerRef = useRef<number | undefined>(undefined);
  const mentionStartRef = useRef(-1);

  const mentionCandidates = members.filter((m) => {
    if (m.userId === myId) return false;
    if (!mentionKw) return true;
    return m.user.nickname.toLowerCase().includes(mentionKw.toLowerCase());
  });

  function setRec(next: boolean) {
    recordingRef.current = next;
    setRecording(next);
  }

  function clearRecTimer() {
    if (recTimerRef.current !== undefined) {
      window.clearInterval(recTimerRef.current);
      recTimerRef.current = undefined;
    }
  }

  function autoGrow() {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }

  // 草稿由父组件写入（发送后被清空），同步回落输入框高度；草稿真正清空才重置 @ 选择
  useEffect(() => {
    if (!draft) mentionIdsRef.current = [];
    autoGrow();
  }, [draft]);

  async function stopRecording() {
    clearRecTimer();
    setRec(false);
    const blob = await recorderRef.current.stop();
    if (!blob) {
      onError("录音时间太短");
      return;
    }
    onMedia("audio", blob, "voice.webm");
  }

  // 切会话时取消录音与提及状态；卸载同样清理
  useEffect(() => {
    const recorder = recorderRef.current;
    return () => {
      clearRecTimer();
      if (recorder.active) {
        setRec(false);
        recorder.cancel();
      }
      setMentionPopup(false);
      mentionIdsRef.current = [];
    };
  }, [conv?.id]);

  useEffect(() => {
    autoGrow();
  }, [conv?.id]);

  function onInput(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const value = e.target.value;
    onDraftChange(value);
    onTyping();
    autoGrow();
    if (conv?.type !== 2) return;
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? value.length;
    const upto = value.slice(0, cursor);
    const at = upto.lastIndexOf("@");
    if (at >= 0 && !/\s/.test(upto.slice(at + 1))) {
      mentionStartRef.current = at;
      setMentionKw(upto.slice(at + 1));
      setMentionIndex(0);
      setMentionPopup(true);
    } else {
      setMentionPopup(false);
    }
  }

  function pickMention(m: ConversationMember) {
    const el = textareaRef.current;
    const cursor = el?.selectionStart ?? draft.length;
    const name = `${m.user.nickname} `;
    const next = draft.slice(0, mentionStartRef.current) + "@" + name + draft.slice(cursor);
    const caret = mentionStartRef.current + 1 + name.length;
    onDraftChange(next);
    if (!mentionIdsRef.current.includes(m.userId)) {
      mentionIdsRef.current = [...mentionIdsRef.current, m.userId];
    }
    setMentionPopup(false);
    setMentionKw("");
    window.requestAnimationFrame(() => {
      const box = textareaRef.current;
      if (!box) return;
      box.focus();
      box.setSelectionRange(caret, caret);
      autoGrow();
    });
  }

  function send() {
    const content = draft.trim();
    if (!content || !conv) return;
    const active = mentionIdsRef.current.filter((id) => {
      const m = members.find((x) => x.userId === id);
      return m && content.includes(`@${m.user.nickname}`);
    });
    onSend(content, active);
    setMentionPopup(false);
    window.requestAnimationFrame(() => {
      textareaRef.current?.focus();
      autoGrow();
    });
  }

  function onKeydown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    const list = mentionPopup ? mentionCandidates.slice(0, 8) : [];
    if (list.length) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setMentionIndex((i) => (i + 1) % list.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setMentionIndex((i) => (i - 1 + list.length) % list.length);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setMentionPopup(false);
        return;
      }
      if (e.key === "Enter" && !e.nativeEvent.isComposing && !e.shiftKey) {
        e.preventDefault();
        pickMention(list[Math.min(mentionIndex, list.length - 1)] ?? list[0]);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      if (e.nativeEvent.isComposing) return;
      e.preventDefault();
      send();
    }
  }

  async function onImageChange(ev: React.ChangeEvent<HTMLInputElement>) {
    const input = ev.target;
    const file = input.files?.[0];
    input.value = "";
    if (!file || !conv) return;
    if (!file.type.startsWith("image/")) {
      onError("请选择图片文件");
      return;
    }
    try {
      const { blob, name } = await compressImage(file);
      onMedia("image", blob, name);
    } catch {
      onError("图片处理失败");
    }
  }

  async function toggleRecord() {
    if (recordingRef.current) {
      await stopRecording();
      return;
    }
    if (!conv) return;
    const ok = await recorderRef.current.start();
    if (!ok) {
      onError("当前环境不支持录音或麦克风被拒绝");
      return;
    }
    setRec(true);
    setRecSeconds(0);
    let secs = 0;
    recTimerRef.current = window.setInterval(() => {
      secs += 1;
      setRecSeconds(secs);
      if (secs >= 60) void stopRecording();
    }, 1000);
  }

  const replyPreview = replyTarget
    ? replyTarget.isRecalled
      ? "原消息已撤回"
      : replyTarget.msgType === "text"
        ? replyTarget.content
        : previewOf(replyTarget.msgType, replyTarget.content)
    : "";

  return (
    <div className="relative border-t bg-card">
      {replyTarget && (
        <div className="mx-4 mt-2.5 flex items-center justify-between gap-2 rounded-md bg-secondary px-2.5 py-1.5 text-xs text-muted-foreground">
          <span className="truncate">
            引用 {replyTarget.senderId === myId ? "我" : ""}：{replyPreview}
          </span>
          <Button variant="link" size="sm" className="h-auto shrink-0 p-0 text-xs" onClick={onClearReply}>
            取消
          </Button>
        </div>
      )}
      {recording && (
        <div className="mx-4 mt-2 flex items-center gap-1.5 text-xs text-destructive" role="status">
          <span className="size-2 rounded-full bg-destructive animate-pulse" aria-hidden="true" />
          录音中 {recSeconds}s · 再次点击结束并发送
        </div>
      )}
      {uploading && (
        <p className="mx-4 mt-2 text-xs text-muted-foreground" role="status">
          正在上传，完成后自动发送…
        </p>
      )}
      {error && (
        <p className="mx-4 mt-2 text-xs text-destructive" role="alert">
          {error}
        </p>
      )}

      {mentionPopup && mentionCandidates.length > 0 && (
        <div className="absolute bottom-[calc(100%-4px)] left-4 z-30 flex min-w-[180px] flex-col rounded-md border bg-popover p-1 shadow-lg">
          {mentionCandidates.slice(0, 8).map((m, i) => (
            <button
              key={m.userId}
              type="button"
              className={cn(
                "flex items-center rounded-sm px-2.5 py-1.5 text-left text-xs hover:bg-accent hover:text-primary",
                i === mentionIndex && "bg-accent text-primary",
              )}
              onMouseDown={(e) => {
                e.preventDefault();
                pickMention(m);
              }}
              onMouseEnter={() => setMentionIndex(i)}
            >
              @{m.user.nickname}
              {m.role !== "member" && (
                <span className="ml-1.5 text-[11px] text-muted-foreground">
                  {m.role === "owner" ? "群主" : "管理员"}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      <div className="flex items-end gap-2 px-4 pt-2.5 pb-3">
        <Button
          variant="ghost"
          size="icon"
          className="size-[30px]"
          title="发送图片"
          disabled={uploading}
          onClick={() => imageInputRef.current?.click()}
        >
          <ImageIcon className="size-4" />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className={cn("size-[30px]", recording && "text-destructive animate-pulse")}
          title={recording ? `停止录音（${recSeconds}s）` : "语音消息"}
          disabled={uploading}
          onClick={() => void toggleRecord()}
        >
          {recording ? <Square className="size-3.5" /> : <Mic className="size-4" />}
        </Button>
        <Textarea
          ref={textareaRef}
          value={draft}
          onChange={onInput}
          onKeyDown={onKeydown}
          onBlur={() => setMentionPopup(false)}
          rows={1}
          placeholder="输入消息…（Enter 发送，Shift+Enter 换行）"
          className="min-h-[34px] max-h-[120px] flex-1 resize-none bg-background py-2 text-[13px]"
        />
        <Button size="sm" className="h-[34px] px-4" disabled={!draft.trim() || uploading} onClick={send}>
          <Send className="size-3.5" /> 发送
        </Button>
      </div>
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => void onImageChange(e)}
      />
    </div>
  );
}
