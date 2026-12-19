import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Phone, Video } from "lucide-react";

import ChatComposer from "./chat/ChatComposer";
import ConvList from "./chat/ConvList";
import FavoritesDrawer from "./chat/FavoritesDrawer";
import ForwardDialog from "./chat/ForwardDialog";
import ImageLightbox from "./chat/ImageLightbox";
import MessageBubble from "./chat/MessageBubble";
import NewChatDialog from "./chat/NewChatDialog";
import SearchPanel from "./chat/SearchPanel";
import { CallOverlay, useCall, type CallHandle } from "./chat/CallOverlay";
import { ChatAvatar } from "./chat/ChatAvatar";
import PluginDrawer from "./plugin/PluginDrawer";
import PluginPanel from "./plugin/PluginPanel";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { convTitle, useChat } from "@/hooks/useChat";
import { createPluginHost, type PluginHost } from "@/hooks/usePluginHost";
import {
  initAttachmentProxy,
  inviteConversation,
  listFriends,
  setToken,
  siteInfo,
  uploadMedia,
  type Conversation,
  type Message,
  type UserBrief,
} from "@/core/network";
import type { PanelDesc } from "@/core/plugin/types";

interface Props {
  onLoggedOut: () => void;
}

const BUILTIN_MSG_TYPES = new Set([
  "text",
  "image",
  "audio",
  "video",
  "sticker",
  "file",
  "chatcard",
]);

function approvalRiskLabel(risk: string): string {
  switch (risk) {
    case "read":
      return "读取";
    case "write":
      return "写入";
    case "external":
      return "外部调用";
    default:
      return risk || "未知";
  }
}

function approvalStatusLabel(status: string): string {
  switch (status) {
    case "approved":
      return "已批准";
    case "rejected":
      return "已拒绝";
    case "timeout":
      return "已超时";
    case "canceled":
      return "已取消";
    default:
      return status;
  }
}

export default function ChatView({ onLoggedOut }: Props) {
  const callRef = useRef<CallHandle | null>(null);

  /** 主动退出与被踢下线共用的清理流程：清钥匙串令牌并回登录页。 */
  const leave = useCallback(() => {
    void setToken(null);
    onLoggedOut();
  }, [onLoggedOut]);

  const onCallFrame = useCallback((frame: { type: string; [key: string]: unknown }) => {
    if (frame.type === "call.wsdisconnect") callRef.current?.onWsDisconnect();
    else void callRef.current?.handleFrame(frame);
  }, []);

  const chat = useChat(leave, onCallFrame);

  // ---- 插件宿主 ----
  const hostRef = useRef<PluginHost | null>(null);
  if (!hostRef.current) {
    const snap = () => chat.getSnapshot();
    hostRef.current = createPluginHost({
      send: (frame) => chat.sendFrame(frame),
      myId: () => snap().myId,
      nickname: () => "我",
      activeConv: () => snap().activeConv,
      conversations: () => snap().conversations,
      activeMembers: () => snap().members,
      activeMessages: () => snap().messages,
      draftOf: (convId) => snap().drafts[convId] ?? "",
      saveDraft: (convId, text) => chat.saveDraft(convId, text),
      openConversation: (convId) => void chat.openConversation(convId),
      recallMessage: (messageId) => chat.recallMessage(messageId),
      editMessage: (messageId, content) => {
        void chat.editMessage(messageId, content);
        return true;
      },
      toggleReaction: (messageId, emoji) => chat.toggleReaction(messageId, emoji),
      toast: (text) => chat.reportError(text),
    });
  }
  const host = hostRef.current;
  // 订阅插件状态版本：面板/动作/渲染器注册变化时触发重渲染
  const hostVersion = useSyncExternalStore(host.subscribe, host.version);

  /** 插件侧栏面板条目（按 pluginId 排序稳定渲染）。 */
  const pluginPanels = Object.entries(host.state.panels)
    .map(([id, panel]) => ({
      pluginId: Number(id),
      panel: panel as unknown as PanelDesc,
    }))
    .sort((a, b) => a.pluginId - b.pluginId);

  const call = useCall(chat.myId, chat.sendFrame, (message) => chat.reportError(message));
  callRef.current = call;

  // ---- 弹层状态 ----
  const [showNewChat, setShowNewChat] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showFavorites, setShowFavorites] = useState(false);
  const [forwardTarget, setForwardTarget] = useState<Message | null>(null);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const [friends, setFriends] = useState<{ id: number; friend: UserBrief }[]>([]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editingText, setEditingText] = useState("");
  const [showPluginDrawer, setShowPluginDrawer] = useState(false);
  const [callEnabled, setCallEnabled] = useState(false);
  const [customRenders, setCustomRenders] = useState<Record<number, PanelDesc | null>>({});

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const editInputRef = useRef<HTMLInputElement | null>(null);
  const prevActiveIdRef = useRef<number | null>(null);

  // 初始化：附件代理、好友、站点配置、插件宿主
  useEffect(() => {
    void initAttachmentProxy();
    void listFriends()
      .then((list) => setFriends(list ?? []))
      .catch(() => undefined);
    void siteInfo()
      .then((site) => setCallEnabled(site.call?.enabled === true))
      .catch(() => undefined);
    void host.start();
    const unsub = chat.addFrameListener((frame) => host.handleBroadcastFrame(frame));
    return () => {
      unsub();
      host.stop();
    };
  }, [host]);

  /** Esc 关闭最上层弹层：预览 → 转发 → 新建 → 搜索 → 收藏 → 插件 → 编辑条。 */
  useEffect(() => {
    function onWindowKeydown(e: KeyboardEvent) {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (previewSrc) setPreviewSrc(null);
      else if (forwardTarget) setForwardTarget(null);
      else if (showNewChat) setShowNewChat(false);
      else if (showSearch) setShowSearch(false);
      else if (showFavorites) setShowFavorites(false);
      else if (showPluginDrawer) setShowPluginDrawer(false);
      else if (editingId !== null) setEditingId(null);
    }
    window.addEventListener("keydown", onWindowKeydown);
    return () => window.removeEventListener("keydown", onWindowKeydown);
  }, [previewSrc, forwardTarget, showNewChat, showSearch, showFavorites, showPluginDrawer, editingId]);

  // 消息区滚动：切会话滚到底；同会话新消息若本来看着底部就跟随
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    const changedConv = prevActiveIdRef.current !== chat.activeId;
    prevActiveIdRef.current = chat.activeId;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    if (changedConv || nearBottom) el.scrollTop = el.scrollHeight;
  }, [chat.activeId, chat.messages.length]);

  // 自定义消息类型渲染：向插件请求 UI 描述并缓存（加密消息等解密完成后再请求）
  const messageSig = chat.messages
    .map(
      (m) =>
        `${m.id}:${m.msgType}:${m.decrypting ? "p" : m.decryptFailed ? "f" : m.content.length}`,
    )
    .join("|");

  useEffect(() => {
    for (const m of chat.messages) {
      if (m.id <= 0 || m.isRecalled || customRenders[m.id] !== undefined) continue;
      if (m.decrypting || m.decryptFailed) continue;
      if (BUILTIN_MSG_TYPES.has(m.msgType) || !host.hasRenderer(m.msgType)) continue;
      setCustomRenders((prev) => ({ ...prev, [m.id]: null }));
      void host.requestRender(m.msgType, m.content).then((desc) => {
        setCustomRenders((prev) => ({ ...prev, [m.id]: desc }));
      });
    }
  }, [messageSig, host, hostVersion]);

  // 编辑条出现即聚焦并全选
  useEffect(() => {
    if (editingId === null) return;
    window.requestAnimationFrame(() => {
      editInputRef.current?.focus();
      editInputRef.current?.select();
    });
  }, [editingId]);

  const typingNames = Object.entries(chat.typingUntil)
    .filter(([, until]) => until > Date.now())
    .map(([uid]) => chat.memberNickname(Number(uid)) || `用户 ${uid}`);

  const activeConv = chat.activeConv;
  const activeTitle = activeConv
    ? convTitle(activeConv) || `会话 ${activeConv.id}`
    : "";

  /** 群聊里 @ 提及是否包含我。 */
  function mentionsMe(m: Message): boolean {
    if (!activeConv || activeConv.type !== 2) return false;
    return (m.mentions ?? []).includes(chat.myId);
  }

  // ---- 输入与发送 ----
  function onSend(text: string, mentionIds: number[]) {
    if (chat.activeId === null) return;
    if (editingId !== null) {
      void chat.editMessage(editingId, text);
      setEditingId(null);
      return;
    }
    if (mentionIds.length) void chat.sendWithMentions(text, mentionIds);
    else void chat.sendText(text);
  }

  function onMedia(msgType: "image" | "audio", blob: Blob, filename: string) {
    if (chat.activeId === null) return;
    chat.changeUploadCount(1);
    void uploadMedia(msgType, blob, filename)
      .then((r) => {
        const convId = chat.getSnapshot().activeId;
        if (convId !== null) void chat.sendMedia(convId, msgType, r.url);
      })
      .catch((err: unknown) => {
        chat.reportError(err instanceof Error ? err.message : "上传失败");
      })
      .finally(() => {
        chat.changeUploadCount(-1);
      });
  }

  // ---- 消息菜单动作 ----
  function beginEdit(m: Message) {
    setEditingId(m.id);
    setEditingText(m.content);
  }

  function commitEdit() {
    if (editingId === null) return;
    void chat.editMessage(editingId, editingText);
    setEditingId(null);
  }

  function onEditEnter(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.nativeEvent.isComposing) return;
    commitEdit();
  }

  function openPreview(m: Message) {
    setPreviewSrc(m.content);
  }

  // ---- 会话列表动作 ----
  function onToggleArchive(c: Conversation) {
    void chat.toggleArchived(c);
  }

  async function onInvite(convId: number, userIds: number[]) {
    try {
      await inviteConversation(convId, userIds);
      setShowNewChat(false);
      void chat.openConversation(convId);
    } catch (err) {
      chat.reportError(err instanceof Error ? err.message : "邀请失败");
    }
  }

  function onOpenConv(convId: number) {
    setShowSearch(false);
    setShowFavorites(false);
    void chat.openConversation(convId);
  }

  /** 打开会话并通知插件（conv:open 事件）。 */
  function onSelectConv(convId: number) {
    void chat.openConversation(convId);
    host.notifyConvOpen(convId);
  }

  function onGlobalSearch(kw: string, convId?: number) {
    void chat.runSearch(kw, convId);
  }

  // ---- 向上翻页：保持视觉位置 ----
  async function onScrollTop() {
    const el = scrollerRef.current;
    if (!el || el.scrollTop > 60 || !chat.hasMore) return;
    const prevHeight = el.scrollHeight;
    const inserted = await chat.loadMore();
    if (inserted > 0) {
      window.requestAnimationFrame(() => {
        el.scrollTop = el.scrollHeight - prevHeight + el.scrollTop;
      });
    }
  }

  return (
    <div
      className={cn(
        "grid h-full min-h-0 bg-background text-foreground",
        pluginPanels.length ? "grid-cols-[280px_1fr_300px]" : "grid-cols-[280px_1fr]",
      )}
    >
      <ConvList
        conversations={chat.conversations}
        activeId={chat.activeId}
        onSelect={onSelectConv}
        onTogglePin={(c) => void chat.togglePinned(c)}
        onToggleMute={(c) => void chat.toggleMuted(c)}
        onToggleArchive={onToggleArchive}
        onRemove={(c) => void chat.removeConv(c)}
        onNewChat={() => setShowNewChat(true)}
        onOpenSearch={() => setShowSearch(true)}
        onOpenFavorites={() => setShowFavorites(true)}
        onOpenPlugins={() => setShowPluginDrawer(true)}
      />

      <main className="flex min-w-0 flex-col">
        {chat.activeId !== null ? (
          <>
            <header className="flex items-center gap-2.5 border-b bg-card px-4 py-3">
              <ChatAvatar
                name={activeTitle}
                color={activeConv?.peer?.avatarColor}
                group={activeConv?.type === 2}
                size={28}
              />
              <div className="flex min-w-0 flex-1 flex-col">
                <strong className="truncate text-[16px]">{activeTitle}</strong>
                {activeConv?.type === 2 ? (
                  <span className="text-[11px] tabular-nums text-muted-foreground">
                    {activeConv.memberCount} 人
                  </span>
                ) : activeConv?.peer && chat.isOnline(activeConv.peer.id) ? (
                  <span className="text-[11px] text-[var(--mc-success)]">在线</span>
                ) : null}
              </div>
              {callEnabled && activeConv?.type === 1 && activeConv.peer && (
                <div className="flex gap-1.5">
                  <Button
                    variant="secondary"
                    size="icon"
                    className="size-[30px] rounded-full text-primary"
                    title="语音通话"
                    onClick={() => void call.startCall(activeConv.peer!.id, "audio", activeConv.id)}
                  >
                    <Phone className="size-4" />
                  </Button>
                  <Button
                    variant="secondary"
                    size="icon"
                    className="size-[30px] rounded-full text-primary"
                    title="视频通话"
                    onClick={() => void call.startCall(activeConv.peer!.id, "video", activeConv.id)}
                  >
                    <Video className="size-4" />
                  </Button>
                </div>
              )}
            </header>

            <div
              ref={scrollerRef}
              className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto p-4"
              onScroll={() => void onScrollTop()}
            >
              {chat.loadingMore ? (
                <p className="m-0 text-center text-xs text-muted-foreground">加载更早的消息…</p>
              ) : chat.hasMore ? (
                <Button
                  variant="secondary"
                  size="sm"
                  className="mx-auto rounded-full"
                  onClick={() => void onScrollTop()}
                >
                  查看更早的消息
                </Button>
              ) : null}
              {chat.loading ? (
                <p className="m-0 text-center text-xs text-muted-foreground">加载中…</p>
              ) : chat.messages.length === 0 ? (
                <p className="m-0 text-center text-xs text-muted-foreground">
                  暂无消息，发送第一条吧
                </p>
              ) : null}

              {chat.messages.map((m) => (
                <MessageBubble
                  key={m.clientMsgId || m.id}
                  message={m}
                  mine={m.senderKind !== "agent" && m.senderId === chat.myId}
                  convType={activeConv?.type ?? 1}
                  senderName={
                    m.senderId === chat.myId
                      ? "我"
                      : m.senderAgentName ||
                        chat.memberNickname(m.senderId) ||
                        `用户 ${m.senderId}`
                  }
                  mentionsMe={mentionsMe(m)}
                  favorited={m.id > 0 && chat.isFavorited(m.id)}
                  customPanel={customRenders[m.id] ?? null}
                  onQuote={() => chat.setReplyTarget(m)}
                  onEdit={() => beginEdit(m)}
                  onRecall={() => chat.recallMessage(m.id)}
                  onFavorite={() => void chat.toggleFavorite(m)}
                  onForward={() => setForwardTarget(m)}
                  onReact={(emoji) => chat.toggleReaction(m.id, emoji)}
                  onResend={() => void chat.resend(m)}
                  onPreview={() => openPreview(m)}
                />
              ))}

              {chat.activeApprovals.length > 0 && (
                <div className="mt-1 mb-2 flex max-w-[520px] flex-col gap-2">
                  {chat.activeApprovals.map((a) => (
                    <div
                      key={a.approvalId}
                      className={cn(
                        "rounded-md border border-primary bg-card px-3 py-2.5 text-xs",
                        a.status !== "pending" && "border-border opacity-85",
                      )}
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2">
                        <strong className="text-[13px]">Agent 工具审批</strong>
                        <Badge
                          variant={a.risk === "write" || a.risk === "external" ? "destructive" : "secondary"}
                          className="text-[11px]"
                        >
                          {approvalRiskLabel(a.risk)}
                        </Badge>
                      </div>
                      <div className="text-[13px]">
                        <code className="rounded bg-secondary px-1.5 py-0.5">{a.tool}</code>
                      </div>
                      <pre className="my-1.5 max-h-[140px] overflow-auto rounded-md bg-secondary px-2 py-1.5 text-xs break-words whitespace-pre-wrap">
                        {a.argsSummary || "—"}
                      </pre>
                      {a.status === "pending" ? (
                        <div className="mt-1.5 flex gap-2">
                          <Button
                            size="sm"
                            className="h-7 px-3 text-xs"
                            onClick={() => chat.approveAgent(a.convId, a.approvalId, "approve")}
                          >
                            批准
                          </Button>
                          <Button
                            size="sm"
                            variant="secondary"
                            className="h-7 px-3 text-xs text-destructive"
                            onClick={() => chat.approveAgent(a.convId, a.approvalId, "reject")}
                          >
                            拒绝
                          </Button>
                        </div>
                      ) : (
                        <span className="text-xs text-muted-foreground">
                          {approvalStatusLabel(a.status)}
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {editingId !== null && (
              <div className="flex items-center gap-2 border-t bg-card px-4 py-1.5">
                <Input
                  ref={editInputRef}
                  value={editingText}
                  onChange={(e) => setEditingText(e.target.value)}
                  onKeyDown={onEditEnter}
                  className="h-8 flex-1 text-xs"
                />
                <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={commitEdit}>
                  保存
                </Button>
                <Button
                  variant="link"
                  size="sm"
                  className="h-auto p-0 text-xs"
                  onClick={() => setEditingId(null)}
                >
                  取消
                </Button>
              </div>
            )}

            {typingNames.length > 0 && (
              <p className="mx-0 mt-0 mb-1 px-4 text-xs text-muted-foreground">
                {typingNames.join("、")} 正在输入…
              </p>
            )}

            <ChatComposer
              conv={activeConv}
              members={chat.members}
              replyTarget={chat.replyTarget}
              myId={chat.myId}
              draft={chat.draftOf(chat.activeId)}
              uploading={chat.uploadCount > 0}
              error={chat.lastError}
              onSend={onSend}
              onMedia={onMedia}
              onTyping={chat.notifyTyping}
              onDraftChange={(text) => chat.saveDraft(chat.activeId, text)}
              onClearReply={() => chat.setReplyTarget(null)}
              onError={(message) => chat.reportError(message)}
            />
          </>
        ) : (
          <div className="m-auto text-center text-muted-foreground">
            <p className="m-0 text-[14px]">选择一个会话开始聊天</p>
            <p className="m-0 mt-1 text-xs">
              支持文本、图片、语音、视频消息；右键会话可置顶/免打扰/归档
            </p>
            <Button className="mt-3.5" onClick={() => setShowNewChat(true)}>
              新建会话
            </Button>
          </div>
        )}
      </main>

      {pluginPanels.length > 0 && (
        <aside className="flex min-w-0 flex-col gap-0.5 overflow-y-auto border-l bg-card py-2">
          {pluginPanels.map((entry) => (
            <PluginPanel
              key={entry.pluginId}
              pluginId={entry.pluginId}
              panel={entry.panel}
              onAction={(pid, action, value) => host.panelAction(pid, action, value)}
              onRemove={(pid) => host.panelAction(pid, "removePanel")}
            />
          ))}
        </aside>
      )}

      {showNewChat && (
        <NewChatDialog
          friends={friends}
          groupConv={null}
          members={[]}
          onClose={() => setShowNewChat(false)}
          onStartSingle={(user) => {
            void chat.startSingle(user).then(() => setShowNewChat(false));
          }}
          onCreateGroup={(name) => {
            void chat.startGroup(name).then(() => setShowNewChat(false));
          }}
          onInvite={(convId, userIds) => void onInvite(convId, userIds)}
        />
      )}
      {showSearch && (
        <SearchPanel
          hits={chat.searchHits}
          searching={chat.searching}
          activeTitle={activeTitle}
          hasActive={chat.activeId !== null}
          activeId={chat.activeId}
          onClose={() => setShowSearch(false)}
          onSearch={onGlobalSearch}
          onOpenConv={onOpenConv}
        />
      )}
      {showFavorites && (
        <FavoritesDrawer
          favorites={chat.favorites}
          onClose={() => setShowFavorites(false)}
          onOpenConv={onOpenConv}
        />
      )}
      {forwardTarget && (
        <ForwardDialog
          key={forwardTarget.clientMsgId || forwardTarget.id}
          target={forwardTarget}
          conversations={chat.conversations}
          activeId={chat.activeId}
          onClose={() => setForwardTarget(null)}
          onForward={(convId) => {
            void chat.forwardMessage(convId, forwardTarget);
            setForwardTarget(null);
          }}
        />
      )}
      <ImageLightbox srcPath={previewSrc} onClose={() => setPreviewSrc(null)} />
      <CallOverlay call={call} />
      {showPluginDrawer && <PluginDrawer host={host} onClose={() => setShowPluginDrawer(false)} />}
    </div>
  );
}
