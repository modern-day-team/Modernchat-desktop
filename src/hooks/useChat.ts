import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import {
  decodeAgentEnvelope,
  decryptContent,
  decryptWithRetry,
  encryptContent,
  isEncrypted,
  parseConversationKey,
} from "../core/crypto/e2ee";
import { uuid } from "../core/network/uuid";
import {
  addE2eeProtectedUrls,
  addFavorite,
  createGroup,
  createSingle,
  fetchMe,
  getE2eeConvKey,
  listConversations,
  listConvAgents,
  listFavorites,
  listMembers,
  listMessages,
  listMessagesAfter,
  markRead,
  removeFavorite,
  searchMessages,
  setPrefs,
  removeConversation as apiRemoveConversation,
  type AgentApprovalState,
  type AgentBrief,
  type Conversation,
  type ConversationMember,
  type FavoriteItem,
  type Message,
  type SearchHit,
  type UserBrief,
  WsClient,
  type WsFrame,
} from "../core/network";

const TYPING_THROTTLE = 2_000;
const TYPING_EXPIRE = 3_000;
const PAGE_SIZE = 30;

/** 媒体消息预览占位（会话列表与引用块用）；encrypted 为主仓库密文末条的 lastMessageType。 */
export const MEDIA_PREVIEWS: Record<string, string> = {
  image: "[图片]",
  audio: "[语音]",
  video: "[视频]",
  sticker: "[表情]",
  file: "[文件]",
  chatcard: "[聊天记录]",
  encrypted: "[加密消息]",
};

export function previewOf(
  msgType: string | null | undefined,
  preview: string | null | undefined,
): string {
  if (msgType && MEDIA_PREVIEWS[msgType]) return MEDIA_PREVIEWS[msgType] ?? "";
  return preview ?? "";
}

/** 会话列表展示名：群聊取群名，单聊取对方昵称。 */
export function convTitle(c: Conversation): string {
  return c.type === 1 ? (c.peer?.nickname ?? c.name ?? "") : (c.name ?? "");
}

export interface ChatSnapshot {
  conversations: Conversation[];
  myId: number;
  activeId: number | null;
  activeConv: Conversation | null;
  messages: Message[];
  loading: boolean;
  /** 向上翻更早消息：hasMore=false 后不再请求。 */
  loadingMore: boolean;
  hasMore: boolean;
  /** 引用目标：发送时映射为 replyToId，切会话清空。 */
  replyTarget: Message | null;
  /** 对方正在输入：userId → 过期时间戳。 */
  typingUntil: Record<number, number>;
  /** 在线状态：userId → online。 */
  onlineUsers: Record<number, boolean>;
  /** 群成员缓存（@ 选择与昵称显示）。 */
  members: ConversationMember[];
  /** 每会话未发送草稿（跨会话切换保留）。 */
  drafts: Record<number, string>;
  /** 收藏夹。 */
  favorites: FavoriteItem[];
  /** 消息搜索结果。 */
  searchHits: SearchHit[];
  searching: boolean;
  /** 全局错误提示（服务端拒绝原因）。 */
  lastError: string;
  /** 每用户上传中计数（>0 时输入区显示上传状态）。 */
  uploadCount: number;
  /** 当前会话的 Agent 审批卡片（按 approvalId 排序）。 */
  activeApprovals: AgentApprovalState[];
}

export type SendResult = "ok" | "offline" | "encrypt-failed";

type MessageKey = { id?: number; clientMsgId?: string };

/**
 * 桌面端聊天状态机（框架无关 store）：会话 / 历史 / 媒体发送 / 已读 / 撤回 / 编辑 /
 * 引用 / 转发 / 收藏 / 搜索 / 通话帧旁路 / E2EE / Agent 流式与审批。
 */
export function createChatStore(
  onKicked: (reason: string) => void,
  /** call.* 信令帧旁路：CallOverlay 注册后由 handleFrame 转发（不进聊天状态机）。 */
  onCallFrame?: (frame: WsFrame) => void,
) {
  let state: ChatSnapshot = {
    conversations: [],
    myId: 0,
    activeId: null,
    activeConv: null,
    messages: [],
    loading: false,
    loadingMore: false,
    hasMore: false,
    replyTarget: null,
    typingUntil: {},
    onlineUsers: {},
    members: [],
    drafts: {},
    favorites: [],
    searchHits: [],
    searching: false,
    lastError: "",
    uploadCount: 0,
    activeApprovals: [],
  };
  const listeners = new Set<() => void>();
  let approvals: Record<number, AgentApprovalState> = {};
  const agentStreamSeq = new Map<number, number>();
  const agentBriefs = new Map<number, AgentBrief[]>();
  let errorTimer: number | null = null;

  function commit(patch: Partial<ChatSnapshot>) {
    const next: ChatSnapshot = { ...state, ...patch };
    next.activeConv = next.conversations.find((c) => c.id === next.activeId) ?? null;
    next.activeApprovals = Object.values(approvals)
      .filter((a) => a.convId === next.activeId)
      .sort((a, b) => a.approvalId - b.approvalId);
    state = next;
    listeners.forEach((l) => l());
  }

  function subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function getSnapshot() {
    return state;
  }

  const ws = new WsClient();
  ws.onKicked = onKicked;
  ws.onFrame = handleFrame;
  ws.onDisconnect = () => onCallFrame?.({ type: "call.wsdisconnect" });
  ws.onOpen = (reconnected) => {
    if (reconnected) void resync();
  };

  function matchesKey(m: Message, key: MessageKey): boolean {
    if (key.id && key.id > 0) return m.id === key.id;
    if (key.clientMsgId) return m.clientMsgId === key.clientMsgId;
    return false;
  }

  function findMessage(key: MessageKey): Message | undefined {
    return state.messages.find((m) => matchesKey(m, key));
  }

  function patchMessage(key: MessageKey, patch: Partial<Message>): boolean {
    let changed = false;
    const next = state.messages.map((m) => {
      if (!matchesKey(m, key)) return m;
      changed = true;
      return { ...m, ...patch };
    });
    if (changed) commit({ messages: next });
    return changed;
  }

  function patchByClientMsgId(clientMsgId: string, patch: Partial<Message>): boolean {
    return patchMessage({ clientMsgId }, patch);
  }

  function setApprovals(next: Record<number, AgentApprovalState>) {
    approvals = next;
    commit({});
  }

  function clearApprovalsForRun(runId: number) {
    let changed = false;
    const next: Record<number, AgentApprovalState> = { ...approvals };
    for (const a of Object.values(next)) {
      if (a.runId === runId && a.status === "pending") {
        next[a.approvalId] = { ...a, status: "canceled" };
        changed = true;
      }
    }
    if (changed) setApprovals(next);
  }

  function loadConvAgentBriefs(convId: number) {
    if (agentBriefs.has(convId)) return;
    agentBriefs.set(convId, []);
    void listConvAgents(convId)
      .then((list) => {
        const briefs = list ?? [];
        agentBriefs.set(convId, briefs);
        let changed = false;
        const next = state.messages.map((m) => {
          if (m.senderAgentId === undefined) return m;
          const b = briefs.find((x) => x.id === m.senderAgentId);
          if (!b) return m;
          const updated = { ...m };
          if (b.name) updated.senderAgentName = b.name;
          if (b.avatarColor) updated.senderAgentAvatarColor = b.avatarColor;
          if (updated.senderAgentName !== m.senderAgentName || updated.senderAgentAvatarColor !== m.senderAgentAvatarColor) {
            changed = true;
            return updated;
          }
          return m;
        });
        if (changed) commit({ messages: next });
      })
      .catch(() => undefined);
  }

  /** 创建 Agent 流式临时气泡：clientMsgId 与服务端最终回复 ar-<runId> 对齐，最终 message 帧直接替换。 */
  function ensureAgentStream(convId: number, runId: number, agentId: number, startedAt: string) {
    if (convId !== state.activeId) return;
    loadConvAgentBriefs(convId);
    if (state.messages.some((m) => m.streaming && m.agentRunId === runId)) return;
    const brief = agentBriefs.get(convId)?.find((x) => x.id === agentId);
    const temp: Message = {
      id: 0,
      conversationId: convId,
      senderId: 0,
      senderKind: "agent",
      senderAgentId: agentId,
      senderAgentName: brief?.name || "Agent",
      senderAgentAvatarColor: brief?.avatarColor || "#0052D9",
      clientMsgId: `ar-${runId}`,
      msgType: "text",
      content: "",
      createdAt: startedAt || new Date().toISOString(),
      pending: true,
      streaming: true,
      agentRunId: runId,
    };
    commit({ messages: [...state.messages, temp] });
    agentStreamSeq.set(runId, 0);
  }

  /** 审批 Agent 工具调用（触发者或群主/管理员；服务端广播终态后卡片更新）。 */
  function approveAgent(convId: number, approvalId: number, decision: "approve" | "reject") {
    if (!approvalId) return;
    ws.send({ type: "agent.approve", convId, approvalId, decision });
  }

  // ---- E2EE（默认开启 + 服务端托管会话密钥）----
  const e2eeReported = new Set<string>();
  const e2eeKeys = new Map<number, Uint8Array>();
  const e2eeKnown = new Map<number, boolean>();
  const e2eeKeyFlights = new Map<number, Promise<boolean | null>>();

  /** 取会话密钥：true=密钥就绪；false=服务端确认该会话未开启 E2EE；null=取钥失败（未知态）。 */
  async function ensureE2eeKey(convId: number): Promise<boolean | null> {
    if (e2eeKeys.has(convId)) return true;
    if (e2eeKnown.get(convId) === false) return false;
    const inflight = e2eeKeyFlights.get(convId);
    if (inflight) return inflight;
    const flight = (async () => {
      try {
        const info = await getE2eeConvKey(convId);
        e2eeKnown.set(convId, info.enabled);
        // 服务端确认未开启：允许明文。
        if (!info.enabled) return false;
        // 已确认开启但没拿到密钥：属未知态，按加密失败处理，绝不能发明文。
        if (!info.key) return null;
        e2eeKeys.set(convId, parseConversationKey(info.key));
        return true;
      } catch {
        // 网络错误 / 5xx 不代表会话未开启 E2EE：不写 e2eeKnown，返回 null 让调用方按未知态处理。
        return null;
      } finally {
        e2eeKeyFlights.delete(convId);
      }
    })();
    e2eeKeyFlights.set(convId, flight);
    return flight;
  }

  /** 发送前封装：启用 E2EE 的会话必须拿到密钥并加密；加密失败返回 null（绝不降级明文）。 */
  async function wireContent(
    convId: number,
    content: string,
    purpose: "msg" | "edit",
  ): Promise<string | null> {
    if (isEncrypted(content)) return content;
    const ok = await ensureE2eeKey(convId);
    // 只有服务端确认「未开启 E2EE」才允许明文；取钥失败 / 开启但无密钥属未知态，按加密失败处理。
    if (e2eeKnown.get(convId) === false) return content;
    if (!ok) return null;
    const key = e2eeKeys.get(convId);
    if (!key) return null;
    return encryptContent(content, key, convId, purpose);
  }

  function reportProtectedUrl(convId: number, url: string) {
    const dedupe = `${convId}:${url}`;
    if (!url.startsWith("/uploads/") || e2eeReported.has(dedupe)) return;
    e2eeReported.add(dedupe);
    void addE2eeProtectedUrls(convId, [url]).catch(() => undefined);
  }

  async function decryptInto(key: MessageKey, raw: string, purpose: "msg" | "edit") {
    const current = findMessage(key);
    if (!current) return;
    const convId = current.conversationId;
    const msgType = current.msgType;
    // 先显示「正在解密…」占位，再对取钥/解密整体做短退避重试；
    // 全部失败才落「无法解密」占位（与主仓库 #181-#184 同口径）。
    patchMessage(key, { decrypting: true, decryptFailed: false });
    const plain = await decryptWithRetry(async () => {
      const ok = await ensureE2eeKey(convId);
      const ekey = e2eeKeys.get(convId);
      if (!ok || !ekey) return null;
      try {
        return await decryptContent(raw, ekey, convId, purpose);
      } catch {
        return null;
      }
    });
    if (plain === null) {
      patchMessage(key, { decrypting: false, decryptFailed: true });
      return;
    }
    try {
      const target = findMessage(key);
      if (!target) return;
      const env = decodeAgentEnvelope(plain);
      if (env) {
        patchMessage(key, {
          content: env.text,
          senderKind: "agent",
          senderId: 0,
          ...(env.agent.id ? { senderAgentId: env.agent.id } : {}),
          senderAgentName: env.agent.name,
          senderAgentAvatarColor: env.agent.color,
          decrypting: false,
          decryptFailed: false,
        });
        if (msgType !== "text" && msgType !== "chatcard") reportProtectedUrl(convId, env.text);
      } else {
        patchMessage(key, { content: plain, decrypting: false, decryptFailed: false });
        if (msgType !== "text" && msgType !== "chatcard") reportProtectedUrl(convId, plain);
      }
    } catch {
      patchMessage(key, { decrypting: false, decryptFailed: true });
    }
  }

  /** 对 messages 中属于 ids 的密文消息异步解密（先占位再回填）。 */
  function hydrateMessages(ids: Set<number>) {
    if (!ids.size) return;
    for (const m of state.messages) {
      if (ids.has(m.id) && isEncrypted(m.content)) void decryptInto({ id: m.id }, m.content, "msg");
    }
  }

  function showError(reason: string) {
    commit({ lastError: reason });
    if (errorTimer) window.clearTimeout(errorTimer);
    errorTimer = window.setTimeout(() => {
      commit({ lastError: "" });
    }, 4_000);
  }

  function handleFrame(frame: WsFrame) {
    // call.* 信令帧不进聊天状态机：转发给 CallOverlay 旁路处理
    if (typeof frame.type === "string" && frame.type.startsWith("call.")) {
      onCallFrame?.(frame);
      return;
    }
    switch (frame.type) {
      case "message": {
        const from = (frame.from ?? {}) as {
          id?: number;
          nickname?: string;
          kind?: string;
          agentId?: number;
          avatarColor?: string;
        };
        const isAgent = from.kind === "agent";
        const msg: Message = {
          id: Number(frame.id),
          conversationId: Number(frame.convId),
          senderId: Number(from.id ?? 0),
          clientMsgId: typeof frame.clientMsgId === "string" ? frame.clientMsgId : undefined,
          msgType: String(frame.msgType ?? "text"),
          content: String(frame.content ?? ""),
          createdAt: String(frame.createdAt ?? ""),
          replyToId: typeof frame.replyToId === "number" ? frame.replyToId : undefined,
          replyTo: frame.replyTo as Message["replyTo"],
          mentions: Array.isArray(frame.mentions) ? (frame.mentions as number[]) : undefined,
          forwarded: frame.forwarded === true,
          ...(isAgent
            ? {
                senderKind: "agent" as const,
                senderAgentId: typeof from.agentId === "number" ? from.agentId : undefined,
                senderAgentName: typeof from.nickname === "string" ? from.nickname : undefined,
                senderAgentAvatarColor:
                  typeof from.avatarColor === "string" ? from.avatarColor : undefined,
              }
            : {}),
        };
        let stored: Message | undefined;
        const idx = state.messages.findIndex(
          (m) => m.pending && m.clientMsgId === msg.clientMsgId,
        );
        if (idx >= 0) {
          const next = [...state.messages];
          next.splice(idx, 1, msg);
          stored = msg;
          commit({ messages: next });
        } else if (
          msg.conversationId === state.activeId &&
          !state.messages.some((m) => m.id === msg.id)
        ) {
          stored = msg;
          commit({ messages: [...state.messages, msg] });
          void sendRead(state.activeId!, msg.id);
        }
        if (isAgent && typeof msg.clientMsgId === "string" && msg.clientMsgId.startsWith("ar-")) {
          const runId = Number(msg.clientMsgId.slice(3));
          if (Number.isFinite(runId) && runId > 0) {
            clearApprovalsForRun(runId);
            agentStreamSeq.delete(runId);
          }
        }
        // E2EE：密文先占位再异步解密（含乐观消息回显替换）
        if (stored && isEncrypted(msg.content)) {
          void decryptInto(
            stored.id > 0 ? { id: stored.id } : { clientMsgId: stored.clientMsgId },
            msg.content,
            "msg",
          );
        }
        // 收到自己其它端发的消息时补充送达确认
        if (msg.senderId === state.myId && msg.conversationId === state.activeId && msg.id > 0) {
          ws.send({ type: "delivered", messageId: msg.id });
        }
        void loadConversations();
        break;
      }
      case "recall": {
        const id = Number(frame.messageId);
        if (findMessage({ id })) {
          patchMessage(
            { id },
            {
              isRecalled: true,
              recalledAt:
                typeof frame.recalledAt === "string"
                  ? frame.recalledAt
                  : new Date().toISOString(),
            },
          );
        }
        void loadConversations();
        break;
      }
      case "message_update": {
        const id = Number(frame.id);
        const target = findMessage({ id });
        if (target) {
          const raw = String(frame.content ?? "");
          const editedAt =
            typeof frame.editedAt === "string" ? frame.editedAt : new Date().toISOString();
          patchMessage({ id }, { editedAt });
          if (isEncrypted(raw)) {
            void decryptInto({ id }, raw, "edit");
          } else {
            patchMessage({ id }, { content: raw, decrypting: false, decryptFailed: false });
          }
        }
        break;
      }
      case "reaction": {
        applyReaction(
          Number(frame.messageId),
          String(frame.emoji ?? ""),
          String(frame.action ?? "set"),
          Number(frame.userId ?? 0),
          typeof frame.before === "string" ? frame.before : undefined,
        );
        break;
      }
      case "message_admin_deleted": {
        const id = Number(frame.messageId);
        commit({ messages: state.messages.filter((m) => m.id !== id) });
        break;
      }
      case "message_delivered": {
        const id = Number(frame.messageId);
        if (findMessage({ id })) patchMessage({ id }, { deliveredAt: new Date().toISOString() });
        break;
      }
      case "read": {
        if (Number(frame.userId) !== state.myId) break;
        const upTo = Number(frame.upToId);
        const convId = Number(frame.convId);
        commit({
          conversations: state.conversations.map((x) =>
            x.id === convId
              ? { ...x, unreadCount: upTo >= (x.lastMessageId ?? 0) ? 0 : x.unreadCount }
              : x,
          ),
        });
        break;
      }
      case "typing": {
        const uid = Number(frame.userId);
        if (uid === state.myId || Number(frame.convId) !== state.activeId) break;
        const until = Date.now() + TYPING_EXPIRE;
        commit({ typingUntil: { ...state.typingUntil, [uid]: until } });
        scheduleTypingExpiry(uid, until);
        break;
      }
      case "presence": {
        const uid = Number(frame.userId);
        if (uid > 0) {
          commit({ onlineUsers: { ...state.onlineUsers, [uid]: frame.online === true } });
        }
        break;
      }
      case "user_change": {
        const uid = Number(frame.userId);
        const nickname = String(frame.nickname ?? "");
        commit({
          conversations: state.conversations.map((c) =>
            c.peer && c.peer.id === uid ? { ...c, peer: { ...c.peer, nickname } } : c,
          ),
        });
        break;
      }
      case "conv_change":
        void loadConversations();
        break;
      case "e2ee_state": {
        const convId = Number(frame.convId);
        const enabled = frame.enabled === true;
        e2eeKnown.set(convId, enabled);
        if (enabled) {
          if (convId === state.activeId && !e2eeKeys.has(convId)) void ensureE2eeKey(convId);
        } else {
          e2eeKeyFlights.delete(convId);
        }
        break;
      }
      case "agent_start": {
        ensureAgentStream(
          Number(frame.convId),
          Number(frame.runId),
          Number(frame.agentId ?? 0),
          typeof frame.startedAt === "string" ? frame.startedAt : "",
        );
        break;
      }
      case "agent_delta": {
        const runId = Number(frame.runId);
        if (Number(frame.convId) !== state.activeId) break;
        const msg = state.messages.find((m) => m.streaming && m.agentRunId === runId);
        if (!msg) break;
        const seq = Number(frame.seq ?? 0);
        const applied = agentStreamSeq.get(runId) ?? 0;
        if (seq <= applied) break;
        agentStreamSeq.set(runId, seq);
        const next = state.messages.map((m) =>
          m === msg ? { ...m, content: m.content + String(frame.text ?? "") } : m,
        );
        commit({ messages: next });
        break;
      }
      case "agent_end": {
        const runId = Number(frame.runId);
        clearApprovalsForRun(runId);
        const msg = state.messages.find((m) => m.streaming && m.agentRunId === runId);
        if (msg) {
          const messageId = Number(frame.messageId ?? 0);
          const endedAt = typeof frame.endedAt === "string" ? frame.endedAt : undefined;
          if (!msg.content && messageId <= 0) {
            commit({ messages: state.messages.filter((x) => x !== msg) });
          } else {
            const next = state.messages.map((x) =>
              x === msg
                ? {
                    ...x,
                    streaming: false,
                    ...(messageId > 0 ? { id: messageId } : {}),
                    ...(endedAt ? { createdAt: endedAt } : {}),
                  }
                : x,
            );
            commit({ messages: next });
          }
        }
        agentStreamSeq.delete(runId);
        break;
      }
      case "agent_tool_call": {
        const approvalId = Number(frame.approvalId ?? 0);
        if (!approvalId) break;
        setApprovals({
          ...approvals,
          [approvalId]: {
            approvalId,
            runId: Number(frame.runId ?? 0),
            convId: Number(frame.convId ?? 0),
            tool: String(frame.tool ?? ""),
            risk: String(frame.risk ?? ""),
            argsSummary: String(frame.argsSummary ?? ""),
            status: "pending",
          },
        });
        break;
      }
      case "agent_approval": {
        const approvalId = Number(frame.approvalId ?? 0);
        const cur = approvals[approvalId];
        if (!cur) break;
        setApprovals({
          ...approvals,
          [approvalId]: {
            ...cur,
            status: String(frame.status ?? cur.status) as AgentApprovalState["status"],
            expiresAt: typeof frame.expiresAt === "string" ? frame.expiresAt : cur.expiresAt,
          },
        });
        break;
      }
      case "agent_error": {
        const runId = Number(frame.runId ?? 0);
        if (runId > 0) {
          clearApprovalsForRun(runId);
          const msg = state.messages.find((m) => m.streaming && m.agentRunId === runId);
          const messageId = Number(frame.messageId ?? 0);
          if (msg) {
            if (messageId > 0) {
              const next = state.messages.map((x) =>
                x === msg ? { ...x, id: messageId, streaming: false, pending: false } : x,
              );
              commit({ messages: next });
            } else {
              commit({ messages: state.messages.filter((x) => x !== msg) });
            }
          }
          agentStreamSeq.delete(runId);
        } else if (typeof frame.clientMsgId === "string") {
          patchByClientMsgId(frame.clientMsgId, { pending: false, failed: true });
        }
        if (typeof frame.reason === "string" && frame.reason) showError(frame.reason);
        break;
      }
      case "error": {
        const reason = String(frame.reason ?? "操作失败");
        if (typeof frame.clientMsgId === "string") {
          patchByClientMsgId(frame.clientMsgId, { failed: true });
        }
        showError(reason);
        break;
      }
    }
  }

  /** 表情回应增量：维护 reactions 聚合数组（与主仓库口径一致：每人一个表情）。 */
  function applyReaction(
    messageId: number,
    emoji: string,
    action: string,
    userId: number,
    before?: string,
  ) {
    const target = findMessage({ id: messageId });
    if (!target || !emoji) return;
    const list = [...(target.reactions ?? [])];
    const mine = userId === state.myId;
    if (before) {
      const i = list.findIndex((r) => r.emoji === before);
      if (i >= 0) {
        list[i] = { ...list[i], count: list[i].count - 1, mine: mine ? false : list[i].mine };
      }
    }
    if (action === "set") {
      const i = list.findIndex((r) => r.emoji === emoji);
      if (i >= 0) list[i] = { ...list[i], count: list[i].count + 1, mine: list[i].mine || mine };
      else list.push({ emoji, count: 1, mine });
    }
    patchMessage({ id: messageId }, { reactions: list.filter((r) => r.count > 0) });
  }

  /** typing 过期：只清理自己这一轮写入的状态，续期由新的定时器负责。 */
  const typingTimers = new Map<number, number>();
  function scheduleTypingExpiry(uid: number, until: number) {
    const prev = typingTimers.get(uid);
    if (prev) window.clearTimeout(prev);
    typingTimers.set(
      uid,
      window.setTimeout(() => {
        typingTimers.delete(uid);
        const next = { ...state.typingUntil };
        delete next[uid];
        commit({ typingUntil: next });
      }, Math.max(0, until - Date.now())),
    );
  }

  let convLoading = false;
  let convReloadQueued = false;
  async function loadConversations() {
    // 单飞 + 尾随刷新：消息/撤回/会话变更常连续触发，合并成一次请求，避免旧响应乱序覆盖。
    if (convLoading) {
      convReloadQueued = true;
      return;
    }
    convLoading = true;
    try {
      const list = await listConversations();
      commit({ conversations: (list ?? []).filter((c) => c.type !== 3) });
    } catch {
      // 拉取失败保留旧列表，避免网络抖动把侧栏清空
    } finally {
      convLoading = false;
      if (convReloadQueued) {
        convReloadQueued = false;
        void loadConversations();
      }
    }
  }

  /** 重连后补数据：会话列表 + 当前会话增量消息。 */
  async function resync() {
    void loadConversations();
    const convId = state.activeId;
    if (convId === null) return;
    const latest = state.messages[state.messages.length - 1];
    if (!latest || latest.id <= 0) return;
    try {
      const r = await listMessagesAfter(convId, latest.id);
      const fresh = (r.messages ?? []).filter((m) => !state.messages.some((x) => x.id === m.id));
      if (convId === state.activeId && fresh.length) {
        commit({ messages: [...state.messages, ...fresh] });
        hydrateMessages(new Set(fresh.map((m) => m.id)));
        const last = fresh[fresh.length - 1];
        if (last) void sendRead(convId, last.id);
      }
    } catch {
      // 增量补齐失败保持现状，下一轮心跳后重试
    }
  }

  async function openConversation(id: number) {
    commit({
      activeId: id,
      replyTarget: null,
      searchHits: [],
      loading: true,
      hasMore: false,
      messages: [],
      members: [],
    });
    // 预取会话 E2EE 开关与托管密钥（明文会话后续发送不再重复请求）
    void ensureE2eeKey(id);
    try {
      const [r, mems] = await Promise.all([
        listMessages(id, undefined, PAGE_SIZE),
        listMembers(id).catch(() => [] as ConversationMember[]),
      ]);
      // 快速切会话时旧请求可能后到，不能覆盖当前会话的消息与加载态
      if (state.activeId !== id) return;
      const list = r.messages ?? [];
      commit({ messages: list, members: mems ?? [], hasMore: r.hasMore });
      hydrateMessages(new Set(list.map((m) => m.id)));
      const latest = list[list.length - 1];
      if (latest) void sendRead(id, latest.id);
    } catch {
      if (state.activeId === id) commit({ messages: [] });
    } finally {
      if (state.activeId === id) commit({ loading: false });
    }
  }

  /** 向上加载更早消息（返回新插入条数，供滚动定位）。 */
  async function loadMore(): Promise<number> {
    const convId = state.activeId;
    const oldest = state.messages[0];
    if (convId === null || !state.hasMore || state.loadingMore || !oldest || oldest.id <= 0) {
      return 0;
    }
    commit({ loadingMore: true });
    try {
      const r = await listMessages(convId, oldest.id, PAGE_SIZE);
      if (state.activeId !== convId) return 0;
      const older = (r.messages ?? []).filter((m) => !state.messages.some((x) => x.id === m.id));
      commit({ messages: [...older, ...state.messages], hasMore: r.hasMore });
      hydrateMessages(new Set(older.map((m) => m.id)));
      return older.length;
    } catch {
      return 0;
    } finally {
      commit({ loadingMore: false });
    }
  }

  let readTimer: number | null = null;
  let readPending: { convId: number; upToId: number } | null = null;
  /** 300ms 去抖：打开会话/新消息到达才发已读，避免刷屏。 */
  function sendRead(convId: number, upToId: number) {
    readPending = { convId, upToId };
    if (readTimer) window.clearTimeout(readTimer);
    readTimer = window.setTimeout(() => {
      if (!readPending) return;
      const { convId: cid, upToId: up } = readPending;
      readPending = null;
      ws.send({ type: "read", convId: cid, upToId: up });
      void markRead(cid, up).catch(() => undefined);
    }, 300);
  }

  /** 乐观插入一条消息（文本/媒体共用）。E2EE 会话先加密再发，乐观消息保留本地明文。 */
  async function pushAndSend(
    convId: number,
    msgType: string,
    content: string,
    extra?: { replyToId?: number; mentions?: number[]; forwarded?: boolean },
  ): Promise<SendResult> {
    const wire = await wireContent(convId, content, "msg");
    if (wire === null) return "encrypt-failed";
    const clientMsgId = uuid();
    const frame: WsFrame = {
      type: "chat",
      convId,
      clientMsgId,
      content: wire,
      msgType,
    };
    if (extra?.replyToId) frame.replyToId = extra.replyToId;
    if (extra?.mentions?.length) frame.mentions = extra.mentions;
    if (extra?.forwarded) frame.forwarded = true;
    const reply = state.replyTarget;
    const optimistic: Message = {
      id: 0,
      conversationId: convId,
      senderId: state.myId,
      clientMsgId,
      msgType,
      content,
      createdAt: new Date().toISOString(),
      replyToId: extra?.replyToId,
      replyTo: reply
        ? {
            id: reply.id,
            senderId: reply.senderId,
            senderNickname: "",
            msgType: reply.msgType,
            content: reply.content,
            isRecalled: !!reply.isRecalled,
          }
        : undefined,
      mentions: extra?.mentions,
      forwarded: extra?.forwarded,
      pending: true,
    };
    commit({ messages: [...state.messages, optimistic] });
    const sent = ws.send(frame);
    if (sent && isEncrypted(wire) && msgType !== "text" && msgType !== "chatcard") {
      reportProtectedUrl(convId, content);
    }
    return sent ? "ok" : "offline";
  }

  function sendFailureText(result: Exclude<SendResult, "ok">): string {
    return result === "encrypt-failed" ? "加密失败，消息未发送" : "连接已断开，请稍后重试";
  }

  async function sendText(content: string) {
    const text = content.trim();
    const convId = state.activeId;
    if (!text || convId === null) return;
    const result = await pushAndSend(convId, "text", text);
    if (result !== "ok") {
      showError(sendFailureText(result));
      return;
    }
    if (state.activeId === convId) commit({ replyTarget: null });
    // 发出后才清草稿：断线/加密失败时保留原文，用户可直接重试
    saveDraft(convId, "");
  }

  /** 群聊 @ 提及发送：sendText 的带提及版本。 */
  async function sendWithMentions(content: string, mentionIds: number[]) {
    const text = content.trim();
    const convId = state.activeId;
    if (!text || convId === null) return;
    const result = await pushAndSend(convId, "text", text, { mentions: mentionIds });
    if (result !== "ok") {
      showError(sendFailureText(result));
      return;
    }
    if (state.activeId === convId) commit({ replyTarget: null });
    saveDraft(convId, "");
  }

  /** 发送媒体消息（content 为上传接口返回的站内地址）。 */
  async function sendMedia(
    convId: number,
    msgType: "image" | "audio" | "sticker" | "video" | "file",
    url: string,
  ) {
    if (!url || convId !== state.activeId) return;
    const result = await pushAndSend(convId, msgType, url);
    if (result !== "ok") {
      showError(sendFailureText(result));
      return;
    }
    if (state.activeId === convId) commit({ replyTarget: null });
  }

  /** 重发失败的消息（保留原 clientMsgId，服务端幂等；E2EE 会话重新加密）。 */
  async function resend(msg: Message) {
    if (!msg.clientMsgId || msg.id > 0) return;
    const cid = msg.clientMsgId;
    patchByClientMsgId(cid, { pending: true, failed: false });
    const wire = await wireContent(msg.conversationId, msg.content, "msg");
    if (wire === null) {
      patchByClientMsgId(cid, { pending: false, failed: true });
      showError("加密失败，消息未发送");
      return;
    }
    const sent = ws.send({
      type: "chat",
      convId: msg.conversationId,
      clientMsgId: msg.clientMsgId,
      content: wire,
      msgType: msg.msgType,
      forwarded: msg.forwarded,
      replyToId: msg.replyToId ?? undefined,
      mentions: msg.mentions?.length ? msg.mentions : undefined,
    });
    if (!sent) {
      patchByClientMsgId(cid, { pending: false, failed: true });
    }
  }

  function recallMessage(id: number) {
    if (id > 0) ws.send({ type: "recall", messageId: id });
  }

  async function editMessage(id: number, content: string) {
    const text = content.trim();
    const convId = state.activeId;
    if (id <= 0 || !text || convId === null) return;
    const wire = await wireContent(convId, text, "edit");
    if (wire === null) {
      showError("加密失败，消息未发送");
      return;
    }
    ws.send({ type: "edit", messageId: id, content: wire });
  }

  function toggleReaction(messageId: number, emoji: string) {
    const target = findMessage({ id: messageId });
    if (!target) return;
    const mine = (target.reactions ?? []).some((r) => r.mine && r.emoji === emoji);
    ws.send({ type: "reaction", messageId, emoji, action: mine ? "remove" : "set" });
  }

  /** 转发消息到目标会话（按目标会话的 E2EE 状态重新加密，不照搬源会话密文）。 */
  async function forwardMessage(targetConvId: number, m: Message): Promise<boolean> {
    if (!m.content || m.isRecalled || targetConvId === m.conversationId) return false;
    // 还在解密 / 解密失败的密文消息，content 仍是源会话的 enc1. 信封：
    // wireContent 的 isEncrypted 快捷路径会原样放行，目标端因 AAD 不符必然解密失败，这里直接拒绝。
    if (m.decrypting || m.decryptFailed || isEncrypted(m.content)) {
      showError("消息尚未解密，无法转发");
      return false;
    }
    const wire = await wireContent(targetConvId, m.content, "msg");
    if (wire === null) {
      showError("加密失败，消息未发送");
      return false;
    }
    const clientMsgId = uuid();
    return ws.send({
      type: "chat",
      convId: targetConvId,
      clientMsgId,
      content: wire,
      msgType: m.msgType,
      forwarded: true,
    });
  }

  // ---- 收藏 ----

  async function loadFavorites() {
    try {
      commit({ favorites: await listFavorites() });
    } catch {
      // 保留旧列表
    }
  }

  async function toggleFavorite(m: Message) {
    if (m.id <= 0) return;
    const favorited = state.favorites.some((f) => f.messageId === m.id);
    try {
      if (favorited) {
        await removeFavorite(m.id);
        commit({ favorites: state.favorites.filter((f) => f.messageId !== m.id) });
      } else {
        await addFavorite(m.id);
        void loadFavorites();
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : "操作失败");
    }
  }

  function isFavorited(messageId: number): boolean {
    return state.favorites.some((f) => f.messageId === messageId);
  }

  // ---- 搜索 ----

  async function runSearch(kw: string, convId?: number) {
    const key = kw.trim();
    if (!key) {
      commit({ searchHits: [] });
      return;
    }
    commit({ searching: true });
    try {
      commit({ searchHits: await searchMessages(key, convId) });
    } catch (err) {
      commit({ searchHits: [] });
      showError(err instanceof Error ? err.message : "搜索失败");
    } finally {
      commit({ searching: false });
    }
  }

  // ---- 会话操作 ----

  async function togglePinned(c: Conversation) {
    try {
      const r = await setPrefs(c.id, { pinned: !c.pinned });
      commit({
        conversations: state.conversations.map((x) =>
          x.id === c.id ? { ...x, pinned: r.pinned } : x,
        ),
      });
    } catch (err) {
      showError(err instanceof Error ? err.message : "操作失败");
    }
  }

  async function toggleMuted(c: Conversation) {
    try {
      const r = await setPrefs(c.id, { muted: !c.muted });
      commit({
        conversations: state.conversations.map((x) =>
          x.id === c.id ? { ...x, muted: r.muted } : x,
        ),
      });
    } catch (err) {
      showError(err instanceof Error ? err.message : "操作失败");
    }
  }

  async function toggleArchived(c: Conversation) {
    try {
      await setPrefs(c.id, { archived: !c.archived });
      commit({
        conversations: state.conversations.map((x) =>
          x.id === c.id ? { ...x, archived: !c.archived } : x,
        ),
      });
    } catch (err) {
      showError(err instanceof Error ? err.message : "操作失败");
    }
  }

  async function removeConv(c: Conversation) {
    try {
      await apiRemoveConversation(c.id);
      if (state.activeId === c.id) {
        commit({ activeId: null, messages: [] });
      }
      void loadConversations();
    } catch (err) {
      showError(err instanceof Error ? err.message : "操作失败");
    }
  }

  /** 新建单聊（好友 id）；成功后刷新列表并打开。 */
  async function startSingle(user: UserBrief): Promise<boolean> {
    try {
      const conv = await createSingle(user.id);
      void loadConversations();
      void openConversation(conv.id);
      return true;
    } catch (err) {
      showError(err instanceof Error ? err.message : "创建会话失败");
      return false;
    }
  }

  /** 新建群聊（名称；后续用邀请能力拉人）。 */
  async function startGroup(name: string): Promise<boolean> {
    const trimmed = name.trim();
    if (!trimmed) return false;
    try {
      const conv = await createGroup(trimmed);
      void loadConversations();
      void openConversation(conv.id);
      return true;
    } catch (err) {
      showError(err instanceof Error ? err.message : "建群失败");
      return false;
    }
  }

  // ---- 草稿 ----

  function draftOf(convId: number | null): string {
    return convId === null ? "" : (state.drafts[convId] ?? "");
  }

  function saveDraft(convId: number | null, text: string) {
    if (convId === null) return;
    if (text) commit({ drafts: { ...state.drafts, [convId]: text } });
    else {
      const next = { ...state.drafts };
      delete next[convId];
      commit({ drafts: next });
    }
  }

  // ---- 在线状态 / 成员 ----

  function isOnline(userId: number): boolean {
    return state.onlineUsers[userId] === true;
  }

  function memberNickname(userId: number): string {
    if (userId === state.myId) return "我";
    const m = state.members.find((x) => x.userId === userId);
    if (m) return m.user.nickname;
    const conv = state.activeConv;
    if (conv?.peer?.id === userId) return conv.peer.nickname;
    return "";
  }

  let lastTyping = 0;
  function notifyTyping() {
    if (state.activeId === null) return;
    const now = Date.now();
    if (now - lastTyping < TYPING_THROTTLE) return;
    lastTyping = now;
    ws.send({ type: "typing", convId: state.activeId });
  }

  /** 通话组件的上行出口（发送失败返回 false 由其回滚状态）。 */
  function sendFrame(frame: Record<string, unknown>): boolean {
    return ws.send(frame as WsFrame);
  }

  /** 附加帧监听（插件宿主旁路）：返回解绑函数。 */
  function addFrameListener(fn: (frame: WsFrame) => void): () => void {
    return ws.addFrameListener(fn);
  }

  function reportError(reason: string) {
    showError(reason);
  }

  function changeUploadCount(delta: number) {
    commit({ uploadCount: Math.max(0, state.uploadCount + delta) });
  }

  function setReplyTarget(target: Message | null) {
    commit({ replyTarget: target });
  }

  function start() {
    void fetchMe()
      .then((me) => commit({ myId: me.id }))
      .catch(() => undefined);
    void loadConversations();
    void loadFavorites();
    ws.connect();
  }

  function dispose() {
    if (readTimer) window.clearTimeout(readTimer);
    if (errorTimer) window.clearTimeout(errorTimer);
    typingTimers.forEach((t) => window.clearTimeout(t));
    typingTimers.clear();
    ws.disconnect();
  }

  return {
    subscribe,
    getSnapshot,
    start,
    dispose,
    openConversation,
    loadMore,
    sendText,
    sendWithMentions,
    sendMedia,
    resend,
    recallMessage,
    editMessage,
    toggleReaction,
    forwardMessage,
    approveAgent,
    loadFavorites,
    toggleFavorite,
    isFavorited,
    runSearch,
    togglePinned,
    toggleMuted,
    toggleArchived,
    removeConv,
    startSingle,
    startGroup,
    draftOf,
    saveDraft,
    isOnline,
    memberNickname,
    notifyTyping,
    sendFrame,
    addFrameListener,
    reportError,
    changeUploadCount,
    setReplyTarget,
  };
}

export type ChatStore = ReturnType<typeof createChatStore>;

export function useChat(
  onKicked: (reason: string) => void,
  onCallFrame?: (frame: WsFrame) => void,
) {
  const cbRef = useRef({ onKicked, onCallFrame });
  useEffect(() => {
    cbRef.current = { onKicked, onCallFrame };
  }, [onKicked, onCallFrame]);
  const [store] = useState<ChatStore>(() =>
    createChatStore(
      (reason) => cbRef.current.onKicked(reason),
      (frame) => cbRef.current.onCallFrame?.(frame),
    ),
  );
  useEffect(() => {
    store.start();
    return () => store.dispose();
  }, [store]);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return { ...snapshot, ...store };
}
