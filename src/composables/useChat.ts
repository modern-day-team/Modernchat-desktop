import { computed, onBeforeUnmount, ref } from 'vue'

import {
  decodeAgentEnvelope,
  decryptContent,
  encryptContent,
  isEncrypted,
  parseConversationKey,
} from '../core/crypto/e2ee'
import { uuid } from '../core/network/uuid'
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
} from '../core/network'

const TYPING_THROTTLE = 2_000
const TYPING_EXPIRE = 3_000
const PAGE_SIZE = 30
/** 媒体消息预览占位（会话列表与引用块用）；encrypted 为主仓库密文末条的 lastMessageType。 */
export const MEDIA_PREVIEWS: Record<string, string> = {
  image: '[图片]',
  audio: '[语音]',
  video: '[视频]',
  sticker: '[表情]',
  file: '[文件]',
  chatcard: '[聊天记录]',
  encrypted: '[加密消息]',
}

export function previewOf(
  msgType: string | null | undefined,
  preview: string | null | undefined,
): string {
  if (msgType && MEDIA_PREVIEWS[msgType]) return MEDIA_PREVIEWS[msgType] ?? ''
  return preview ?? ''
}

/** 会话列表展示名：群聊取群名，单聊取对方昵称。 */
export function convTitle(c: Conversation): string {
  return c.type === 1 ? (c.peer?.nickname ?? c.name ?? '') : (c.name ?? '')
}

/** 桌面端聊天状态机：会话 / 历史 / 媒体发送 / 已读 / 撤回 / 编辑 / 引用 / 转发 / 收藏 / 搜索 / 通话帧旁路。 */
export function useChat(
  onKicked: (reason: string) => void,
  /** call.* 信令帧旁路：CallOverlay 注册后由 handleFrame 转发（不进聊天状态机）。 */
  onCallFrame?: (frame: WsFrame) => void,
) {
  const conversations = ref<Conversation[]>([])
  const myId = ref<number>(0)
  const activeId = ref<number | null>(null)
  const messages = ref<Message[]>([])
  const loading = ref(false)
  /** 向上翻更早消息：hasMore=false 后不再请求。 */
  const hasMore = ref(false)
  const loadingMore = ref(false)
  /** 引用目标：发送时映射为 replyToId，切会话清空。 */
  const replyTarget = ref<Message | null>(null)
  /** 对方正在输入：userId → 过期时间戳。 */
  const typingUntil = ref<Record<number, number>>({})
  /** 在线状态：userId → online。 */
  const onlineUsers = ref<Record<number, boolean>>({})
  /** 群成员缓存（@ 选择与昵称显示）。 */
  const members = ref<ConversationMember[]>([])
  /** 每会话未发送草稿（跨会话切换保留）。 */
  const drafts = ref<Record<number, string>>({})
  /** 收藏夹。 */
  const favorites = ref<FavoriteItem[]>([])
  /** 消息搜索结果。 */
  const searchHits = ref<SearchHit[]>([])
  const searching = ref(false)
  /** 全局错误提示（服务端拒绝原因）。 */
  const lastError = ref('')
  let errorTimer: number | null = null
  /** 每用户上传中计数（>0 时输入区显示上传状态）。 */
  const uploadCount = ref(0)
  /** Agent 审批卡片：approvalId → 状态（由 agent_tool_call / agent_approval 驱动）。 */
  const agentApprovals = ref<Record<number, AgentApprovalState>>({})
  /** runId → 已应用的 delta seq，按 (runId, seq) 去重。 */
  const agentStreamSeq = new Map<number, number>()
  /** convId → 会话 Agent 列表缓存（流式气泡展示名字/颜色）。 */
  const agentBriefs = new Map<number, AgentBrief[]>()

  const ws = new WsClient()
  ws.onKicked = onKicked
  ws.onFrame = handleFrame
  ws.onDisconnect = () => onCallFrame?.({ type: 'call.wsdisconnect' })
  ws.onOpen = (reconnected) => {
    if (reconnected) void resync()
  }

  /** 当前会话对象。 */
  const activeConv = computed(
    () => conversations.value.find((c) => c.id === activeId.value) ?? null,
  )

  /** 当前会话的 Agent 审批卡片（按 approvalId 排序）。 */
  const activeApprovals = computed(() =>
    Object.values(agentApprovals.value)
      .filter((a) => a.convId === activeId.value)
      .sort((a, b) => a.approvalId - b.approvalId),
  )

  function clearApprovalsForRun(runId: number) {
    let changed = false
    const next: Record<number, AgentApprovalState> = { ...agentApprovals.value }
    for (const a of Object.values(next)) {
      if (a.runId === runId && a.status === 'pending') {
        next[a.approvalId] = { ...a, status: 'canceled' }
        changed = true
      }
    }
    if (changed) agentApprovals.value = next
  }

  function loadConvAgentBriefs(convId: number) {
    if (agentBriefs.has(convId)) return
    agentBriefs.set(convId, [])
    void listConvAgents(convId)
      .then((list) => {
        const briefs = list ?? []
        agentBriefs.set(convId, briefs)
        for (const m of messages.value) {
          if (m.senderAgentId === undefined) continue
          const b = briefs.find((x) => x.id === m.senderAgentId)
          if (!b) continue
          if (b.name) m.senderAgentName = b.name
          if (b.avatarColor) m.senderAgentAvatarColor = b.avatarColor
        }
      })
      .catch(() => undefined)
  }

  /** 创建 Agent 流式临时气泡：clientMsgId 与服务端最终回复 ar-<runId> 对齐，最终 message 帧直接替换。 */
  function ensureAgentStream(convId: number, runId: number, agentId: number, startedAt: string) {
    if (convId !== activeId.value) return
    loadConvAgentBriefs(convId)
    if (messages.value.some((m) => m.streaming && m.agentRunId === runId)) return
    const brief = agentBriefs.get(convId)?.find((x) => x.id === agentId)
    messages.value.push({
      id: 0,
      conversationId: convId,
      senderId: 0,
      senderKind: 'agent',
      senderAgentId: agentId,
      senderAgentName: brief?.name || 'Agent',
      senderAgentAvatarColor: brief?.avatarColor || '#0052D9',
      clientMsgId: `ar-${runId}`,
      msgType: 'text',
      content: '',
      createdAt: startedAt || new Date().toISOString(),
      pending: true,
      streaming: true,
      agentRunId: runId,
    })
    agentStreamSeq.set(runId, 0)
  }

  /** 审批 Agent 工具调用（触发者或群主/管理员；服务端广播终态后卡片更新）。 */
  function approveAgent(convId: number, approvalId: number, decision: 'approve' | 'reject') {
    if (!approvalId) return
    ws.send({ type: 'agent.approve', convId, approvalId, decision })
  }

  // ---- E2EE（默认开启 + 服务端托管会话密钥）----
  /** 加密会话媒体地址上报去重 */
  const e2eeReported = new Set<string>()
  const e2eeKeys = new Map<number, Uint8Array>()
  /** 会话 E2EE 开关已知态：false=明文；true=加密；未记录=尚未确认 */
  const e2eeKnown = new Map<number, boolean>()
  const e2eeKeyFlights = new Map<number, Promise<boolean>>()

  async function ensureE2eeKey(convId: number): Promise<boolean> {
    if (e2eeKeys.has(convId)) return true
    if (e2eeKnown.get(convId) === false) return false
    const inflight = e2eeKeyFlights.get(convId)
    if (inflight) return inflight
    const flight = (async () => {
      try {
        const info = await getE2eeConvKey(convId)
        e2eeKnown.set(convId, info.enabled)
        if (!info.enabled || !info.key) return false
        e2eeKeys.set(convId, parseConversationKey(info.key))
        return true
      } catch {
        return false
      } finally {
        e2eeKeyFlights.delete(convId)
      }
    })()
    e2eeKeyFlights.set(convId, flight)
    return flight
  }

  /** 发送前封装：启用 E2EE 的会话必须拿到密钥并加密；加密失败返回 null（绝不降级明文）。 */
  async function wireContent(
    convId: number,
    content: string,
    purpose: 'msg' | 'edit',
  ): Promise<string | null> {
    if (isEncrypted(content)) return content
    const ok = await ensureE2eeKey(convId)
    const known = e2eeKnown.get(convId)
    if (ok && known !== false) {
      const key = e2eeKeys.get(convId)
      if (key) return encryptContent(content, key, convId, purpose)
    }
    if (known === true) return null
    return content
  }

  function reportProtectedUrl(convId: number, url: string) {
    const dedupe = `${convId}:${url}`
    if (!url.startsWith('/uploads/') || e2eeReported.has(dedupe)) return
    e2eeReported.add(dedupe)
    void addE2eeProtectedUrls(convId, [url]).catch(() => undefined)
  }

  /** 解密后的明文可能是端侧 Agent 信封：渲染成 Agent 气泡，其余按普通文本回填。 */
  function applyDecrypted(target: Message, plain: string) {
    const env = decodeAgentEnvelope(plain)
    if (env) {
      target.content = env.text
      target.senderKind = 'agent'
      target.senderId = 0
      if (env.agent.id) target.senderAgentId = env.agent.id
      target.senderAgentName = env.agent.name
      target.senderAgentAvatarColor = env.agent.color
    } else {
      target.content = plain
    }
    if (target.msgType !== 'text' && target.msgType !== 'chatcard') {
      reportProtectedUrl(target.conversationId, target.content)
    }
    target.decrypting = false
    target.decryptFailed = false
  }

  async function decryptInto(target: Message, raw: string, purpose: 'msg' | 'edit') {
    target.decrypting = true
    target.decryptFailed = false
    try {
      const ok = await ensureE2eeKey(target.conversationId)
      const key = e2eeKeys.get(target.conversationId)
      if (!ok || !key) {
        target.decrypting = false
        target.decryptFailed = true
        return
      }
      const plain = await decryptContent(raw, key, target.conversationId, purpose)
      applyDecrypted(target, plain)
    } catch {
      target.decrypting = false
      target.decryptFailed = true
    }
  }

  /** 对 messages.value 中属于 ids 的密文消息异步解密（操作响应式代理以触发视图更新）。 */
  function hydrateMessages(ids: Set<number>) {
    if (!ids.size) return
    for (const m of messages.value) {
      if (ids.has(m.id) && isEncrypted(m.content)) void decryptInto(m, m.content, 'msg')
    }
  }

  function showError(reason: string) {
    lastError.value = reason
    if (errorTimer) window.clearTimeout(errorTimer)
    errorTimer = window.setTimeout(() => {
      lastError.value = ''
    }, 4_000)
  }

  function handleFrame(frame: WsFrame) {
    // call.* 信令帧不进聊天状态机：转发给 CallOverlay 旁路处理
    if (typeof frame.type === 'string' && frame.type.startsWith('call.')) {
      onCallFrame?.(frame)
      return
    }
    switch (frame.type) {
      case 'message': {
        const from = (frame.from ?? {}) as {
          id?: number
          nickname?: string
          kind?: string
          agentId?: number
          avatarColor?: string
        }
        const isAgent = from.kind === 'agent'
        const msg: Message = {
          id: Number(frame.id),
          conversationId: Number(frame.convId),
          senderId: Number(from.id ?? 0),
          clientMsgId: typeof frame.clientMsgId === 'string' ? frame.clientMsgId : undefined,
          msgType: String(frame.msgType ?? 'text'),
          content: String(frame.content ?? ''),
          createdAt: String(frame.createdAt ?? ''),
          replyToId: typeof frame.replyToId === 'number' ? frame.replyToId : undefined,
          replyTo: frame.replyTo as Message['replyTo'],
          mentions: Array.isArray(frame.mentions) ? (frame.mentions as number[]) : undefined,
          forwarded: frame.forwarded === true,
          ...(isAgent
            ? {
                senderKind: 'agent' as const,
                senderAgentId: typeof from.agentId === 'number' ? from.agentId : undefined,
                senderAgentName: typeof from.nickname === 'string' ? from.nickname : undefined,
                senderAgentAvatarColor:
                  typeof from.avatarColor === 'string' ? from.avatarColor : undefined,
              }
            : {}),
        }
        let stored: Message | undefined
        const idx = messages.value.findIndex((m) => m.pending && m.clientMsgId === msg.clientMsgId)
        if (idx >= 0) {
          messages.value.splice(idx, 1, msg)
          stored = messages.value[idx]
        } else if (msg.conversationId === activeId.value && !messages.value.some((m) => m.id === msg.id)) {
          messages.value.push(msg)
          stored = messages.value[messages.value.length - 1]
          void sendRead(activeId.value!, msg.id)
        }
        if (isAgent && typeof msg.clientMsgId === 'string' && msg.clientMsgId.startsWith('ar-')) {
          const runId = Number(msg.clientMsgId.slice(3))
          if (Number.isFinite(runId) && runId > 0) {
            clearApprovalsForRun(runId)
            agentStreamSeq.delete(runId)
          }
        }
        // E2EE：密文先占位再异步解密（含乐观消息回显替换）
        if (stored && isEncrypted(msg.content)) void decryptInto(stored, msg.content, 'msg')
        // 收到自己其它端发的消息时补充送达确认
        if (msg.senderId === myId.value && msg.conversationId === activeId.value && msg.id > 0) {
          ws.send({ type: 'delivered', messageId: msg.id })
        }
        void loadConversations()
        break
      }
      case 'recall': {
        const id = Number(frame.messageId)
        const target = messages.value.find((m) => m.id === id)
        if (target) {
          target.isRecalled = true
          target.recalledAt =
            typeof frame.recalledAt === 'string' ? frame.recalledAt : new Date().toISOString()
        }
        void loadConversations()
        break
      }
      case 'message_update': {
        const target = messages.value.find((m) => m.id === Number(frame.id))
        if (target) {
          const raw = String(frame.content ?? '')
          target.editedAt =
            typeof frame.editedAt === 'string' ? frame.editedAt : new Date().toISOString()
          if (isEncrypted(raw)) {
            void decryptInto(target, raw, 'edit')
          } else {
            target.content = raw
            target.decrypting = false
            target.decryptFailed = false
          }
        }
        break
      }
      case 'reaction': {
        applyReaction(
          Number(frame.messageId),
          String(frame.emoji ?? ''),
          String(frame.action ?? 'set'),
          Number(frame.userId ?? 0),
          typeof frame.before === 'string' ? frame.before : undefined,
        )
        break
      }
      case 'message_admin_deleted': {
        const id = Number(frame.messageId)
        messages.value = messages.value.filter((m) => m.id !== id)
        break
      }
      case 'message_delivered': {
        // 单聊：对方已收到（对发送者是即时反馈；桌面端气泡显示「已送达」）
        const target = messages.value.find((m) => m.id === Number(frame.messageId))
        if (target) target.deliveredAt = new Date().toISOString()
        break
      }
      case 'read': {
        if (Number(frame.userId) !== myId.value) break
        const upTo = Number(frame.upToId)
        const convId = Number(frame.convId)
        conversations.value = conversations.value.map((x) =>
          x.id === convId
            ? { ...x, unreadCount: upTo >= (x.lastMessageId ?? 0) ? 0 : x.unreadCount }
            : x,
        )
        break
      }
      case 'typing': {
        const uid = Number(frame.userId)
        if (uid === myId.value || Number(frame.convId) !== activeId.value) break
        const until = Date.now() + TYPING_EXPIRE
        typingUntil.value = { ...typingUntil.value, [uid]: until }
        scheduleTypingExpiry(uid, until)
        break
      }
      case 'presence': {
        const uid = Number(frame.userId)
        if (uid > 0) onlineUsers.value = { ...onlineUsers.value, [uid]: frame.online === true }
        break
      }
      case 'user_change': {
        // 昵称/头像变更：就地更新会话列表里的 peer 资料，避免全量刷新
        const uid = Number(frame.userId)
        const nickname = String(frame.nickname ?? '')
        conversations.value = conversations.value.map((c) =>
          c.peer && c.peer.id === uid ? { ...c, peer: { ...c.peer, nickname } } : c,
        )
        break
      }
      case 'conv_change':
        void loadConversations()
        break
      case 'e2ee_state': {
        const convId = Number(frame.convId)
        const enabled = frame.enabled === true
        e2eeKnown.set(convId, enabled)
        if (enabled) {
          if (convId === activeId.value && !e2eeKeys.has(convId)) void ensureE2eeKey(convId)
        } else {
          e2eeKeyFlights.delete(convId)
        }
        break
      }
      case 'agent_start': {
        ensureAgentStream(
          Number(frame.convId),
          Number(frame.runId),
          Number(frame.agentId ?? 0),
          typeof frame.startedAt === 'string' ? frame.startedAt : '',
        )
        break
      }
      case 'agent_delta': {
        const runId = Number(frame.runId)
        if (Number(frame.convId) !== activeId.value) break
        const msg = messages.value.find((m) => m.streaming && m.agentRunId === runId)
        if (!msg) break
        const seq = Number(frame.seq ?? 0)
        const applied = agentStreamSeq.get(runId) ?? 0
        if (seq <= applied) break
        agentStreamSeq.set(runId, seq)
        msg.content += String(frame.text ?? '')
        break
      }
      case 'agent_end': {
        const runId = Number(frame.runId)
        clearApprovalsForRun(runId)
        const msg = messages.value.find((m) => m.streaming && m.agentRunId === runId)
        if (msg) {
          msg.streaming = false
          const messageId = Number(frame.messageId ?? 0)
          if (messageId > 0) msg.id = messageId
          if (typeof frame.endedAt === 'string') msg.createdAt = frame.endedAt
          if (!msg.content && messageId <= 0) {
            messages.value = messages.value.filter((x) => x !== msg)
          }
        }
        agentStreamSeq.delete(runId)
        break
      }
      case 'agent_tool_call': {
        const approvalId = Number(frame.approvalId ?? 0)
        if (!approvalId) break
        agentApprovals.value = {
          ...agentApprovals.value,
          [approvalId]: {
            approvalId,
            runId: Number(frame.runId ?? 0),
            convId: Number(frame.convId ?? 0),
            tool: String(frame.tool ?? ''),
            risk: String(frame.risk ?? ''),
            argsSummary: String(frame.argsSummary ?? ''),
            status: 'pending',
          },
        }
        break
      }
      case 'agent_approval': {
        const approvalId = Number(frame.approvalId ?? 0)
        const cur = agentApprovals.value[approvalId]
        if (!cur) break
        agentApprovals.value = {
          ...agentApprovals.value,
          [approvalId]: {
            ...cur,
            status: String(frame.status ?? cur.status) as AgentApprovalState['status'],
            expiresAt: typeof frame.expiresAt === 'string' ? frame.expiresAt : cur.expiresAt,
          },
        }
        break
      }
      case 'agent_error': {
        const runId = Number(frame.runId ?? 0)
        if (runId > 0) {
          clearApprovalsForRun(runId)
          const msg = messages.value.find((m) => m.streaming && m.agentRunId === runId)
          const messageId = Number(frame.messageId ?? 0)
          if (msg) {
            if (messageId > 0) {
              msg.id = messageId
              msg.streaming = false
              msg.pending = false
            } else {
              messages.value = messages.value.filter((x) => x !== msg)
            }
          }
          agentStreamSeq.delete(runId)
        } else if (typeof frame.clientMsgId === 'string') {
          const idx = messages.value.findIndex((m) => m.pending && m.clientMsgId === frame.clientMsgId)
          if (idx >= 0) messages.value[idx] = { ...messages.value[idx], pending: false, failed: true }
        }
        if (typeof frame.reason === 'string' && frame.reason) showError(frame.reason)
        break
      }
      case 'error': {
        const reason = String(frame.reason ?? '操作失败')
        if (typeof frame.clientMsgId === 'string') {
          const idx = messages.value.findIndex((m) => m.clientMsgId === frame.clientMsgId)
          if (idx >= 0) messages.value[idx] = { ...messages.value[idx], failed: true }
        }
        showError(reason)
        break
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
    const target = messages.value.find((m) => m.id === messageId)
    if (!target || !emoji) return
    const list = [...(target.reactions ?? [])]
    const mine = userId === myId.value
    // 移除旧表情的计数
    if (before) {
      const i = list.findIndex((r) => r.emoji === before)
      if (i >= 0) {
        list[i] = { ...list[i], count: list[i].count - 1, mine: mine ? false : list[i].mine }
      }
    }
    if (action === 'set') {
      const i = list.findIndex((r) => r.emoji === emoji)
      if (i >= 0) list[i] = { ...list[i], count: list[i].count + 1, mine: list[i].mine || mine }
      else list.push({ emoji, count: 1, mine })
    }
    target.reactions = list.filter((r) => r.count > 0)
  }

  /** typing 过期：只清理自己这一轮写入的状态，续期由新的定时器负责。 */
  const typingTimers = new Map<number, number>()
  function scheduleTypingExpiry(uid: number, until: number) {
    const prev = typingTimers.get(uid)
    if (prev) window.clearTimeout(prev)
    typingTimers.set(
      uid,
      window.setTimeout(() => {
        typingTimers.delete(uid)
        const next = { ...typingUntil.value }
        delete next[uid]
        typingUntil.value = next
      }, Math.max(0, until - Date.now())),
    )
  }

  let convLoading = false
  let convReloadQueued = false
  async function loadConversations() {
    // 单飞 + 尾随刷新：消息/撤回/会话变更常连续触发，合并成一次请求，避免旧响应乱序覆盖。
    if (convLoading) {
      convReloadQueued = true
      return
    }
    convLoading = true
    try {
      const list = await listConversations()
      conversations.value = (list ?? []).filter((c) => c.type !== 3)
    } catch {
      // 拉取失败保留旧列表，避免网络抖动把侧栏清空
    } finally {
      convLoading = false
      if (convReloadQueued) {
        convReloadQueued = false
        void loadConversations()
      }
    }
  }

  /** 重连后补数据：会话列表 + 当前会话增量消息。 */
  async function resync() {
    void loadConversations()
    const convId = activeId.value
    if (convId === null) return
    const latest = messages.value[messages.value.length - 1]
    if (!latest || latest.id <= 0) return
    try {
      const r = await listMessagesAfter(convId, latest.id)
      const fresh = (r.messages ?? []).filter((m) => !messages.value.some((x) => x.id === m.id))
      if (convId === activeId.value && fresh.length) {
        messages.value = [...messages.value, ...fresh]
        hydrateMessages(new Set(fresh.map((m) => m.id)))
        const last = fresh[fresh.length - 1]
        if (last) void sendRead(convId, last.id)
      }
    } catch {
      // 增量补齐失败保持现状，下一轮心跳后重试
    }
  }

  async function openConversation(id: number) {
    activeId.value = id
    replyTarget.value = null
    searchHits.value = []
    loading.value = true
    hasMore.value = false
    messages.value = []
    members.value = []
    // 预取会话 E2EE 开关与托管密钥（明文会话后续发送不再重复请求）
    void ensureE2eeKey(id)
    try {
      const [r, mems] = await Promise.all([
        listMessages(id, undefined, PAGE_SIZE),
        listMembers(id).catch(() => [] as ConversationMember[]),
      ])
      // 快速切会话时旧请求可能后到，不能覆盖当前会话的消息与加载态
      if (activeId.value !== id) return
      messages.value = r.messages ?? []
      hydrateMessages(new Set(messages.value.map((m) => m.id)))
      members.value = mems ?? []
      hasMore.value = r.hasMore
      const latest = messages.value[messages.value.length - 1]
      if (latest) void sendRead(id, latest.id)
    } catch {
      if (activeId.value === id) messages.value = []
    } finally {
      if (activeId.value === id) loading.value = false
    }
  }

  /** 向上加载更早消息（返回新插入条数，供滚动定位）。 */
  async function loadMore(): Promise<number> {
    const convId = activeId.value
    const oldest = messages.value[0]
    if (convId === null || !hasMore.value || loadingMore.value || !oldest || oldest.id <= 0) return 0
    loadingMore.value = true
    try {
      const r = await listMessages(convId, oldest.id, PAGE_SIZE)
      if (activeId.value !== convId) return 0
      const older = (r.messages ?? []).filter((m) => !messages.value.some((x) => x.id === m.id))
      messages.value = [...older, ...messages.value]
      hydrateMessages(new Set(older.map((m) => m.id)))
      hasMore.value = r.hasMore
      return older.length
    } catch {
      return 0
    } finally {
      loadingMore.value = false
    }
  }

  let readTimer: number | null = null
  let readPending: { convId: number; upToId: number } | null = null
  /** 300ms 去抖：打开会话/新消息到达才发已读，避免刷屏。 */
  function sendRead(convId: number, upToId: number) {
    readPending = { convId, upToId }
    if (readTimer) window.clearTimeout(readTimer)
    readTimer = window.setTimeout(() => {
      if (!readPending) return
      const { convId: cid, upToId: up } = readPending
      readPending = null
      ws.send({ type: 'read', convId: cid, upToId: up })
      void markRead(cid, up).catch(() => undefined)
    }, 300)
  }

  type SendResult = 'ok' | 'offline' | 'encrypt-failed'

  /** 乐观插入一条消息（文本/媒体共用）。E2EE 会话先加密再发，乐观消息保留本地明文。 */
  async function pushAndSend(
    convId: number,
    msgType: string,
    content: string,
    extra?: { replyToId?: number; mentions?: number[]; forwarded?: boolean },
  ): Promise<SendResult> {
    const wire = await wireContent(convId, content, 'msg')
    if (wire === null) return 'encrypt-failed'
    const clientMsgId = uuid()
    const frame: WsFrame = {
      type: 'chat',
      convId,
      clientMsgId,
      content: wire,
      msgType,
    }
    if (extra?.replyToId) frame.replyToId = extra.replyToId
    if (extra?.mentions?.length) frame.mentions = extra.mentions
    if (extra?.forwarded) frame.forwarded = true
    messages.value.push({
      id: 0,
      conversationId: convId,
      senderId: myId.value,
      clientMsgId,
      msgType,
      content,
      createdAt: new Date().toISOString(),
      replyToId: extra?.replyToId,
      replyTo: replyTarget.value
        ? {
            id: replyTarget.value.id,
            senderId: replyTarget.value.senderId,
            senderNickname: '',
            msgType: replyTarget.value.msgType,
            content: replyTarget.value.content,
            isRecalled: !!replyTarget.value.isRecalled,
          }
        : undefined,
      mentions: extra?.mentions,
      forwarded: extra?.forwarded,
      pending: true,
    })
    const sent = ws.send(frame)
    if (sent && isEncrypted(wire) && msgType !== 'text' && msgType !== 'chatcard') {
      reportProtectedUrl(convId, content)
    }
    return sent ? 'ok' : 'offline'
  }

  function sendFailureText(result: Exclude<SendResult, 'ok'>): string {
    return result === 'encrypt-failed' ? '加密失败，消息未发送' : '连接已断开，请稍后重试'
  }

  async function sendText(content: string) {
    const text = content.trim()
    const convId = activeId.value
    if (!text || convId === null) return
    const result = await pushAndSend(convId, 'text', text)
    if (result !== 'ok') {
      showError(sendFailureText(result))
      return
    }
    if (activeId.value === convId) replyTarget.value = null
    // 发出后才清草稿：断线/加密失败时保留原文，用户可直接重试
    saveDraft(convId, '')
  }

  /** 群聊 @ 提及发送：sendText 的带提及版本。 */
  async function sendWithMentions(content: string, mentionIds: number[]) {
    const text = content.trim()
    const convId = activeId.value
    if (!text || convId === null) return
    const result = await pushAndSend(convId, 'text', text, { mentions: mentionIds })
    if (result !== 'ok') {
      showError(sendFailureText(result))
      return
    }
    if (activeId.value === convId) replyTarget.value = null
    saveDraft(convId, '')
  }

  /** 发送媒体消息（content 为上传接口返回的站内地址）。 */
  async function sendMedia(
    convId: number,
    msgType: 'image' | 'audio' | 'sticker' | 'video' | 'file',
    url: string,
  ) {
    if (!url || convId !== activeId.value) return
    const result = await pushAndSend(convId, msgType, url)
    if (result !== 'ok') {
      showError(sendFailureText(result))
      return
    }
    if (activeId.value === convId) replyTarget.value = null
  }

  /** 重发失败的消息（保留原 clientMsgId，服务端幂等；E2EE 会话重新加密）。 */
  async function resend(msg: Message) {
    if (!msg.clientMsgId || msg.id > 0) return
    msg.pending = true
    msg.failed = false
    const wire = await wireContent(msg.conversationId, msg.content, 'msg')
    if (wire === null) {
      msg.pending = false
      msg.failed = true
      showError('加密失败，消息未发送')
      return
    }
    const sent = ws.send({
      type: 'chat',
      convId: msg.conversationId,
      clientMsgId: msg.clientMsgId,
      content: wire,
      msgType: msg.msgType,
      forwarded: msg.forwarded,
      replyToId: msg.replyToId ?? undefined,
      mentions: msg.mentions?.length ? msg.mentions : undefined,
    })
    if (!sent) {
      msg.pending = false
      msg.failed = true
    }
  }

  function recallMessage(id: number) {
    if (id > 0) ws.send({ type: 'recall', messageId: id })
  }

  async function editMessage(id: number, content: string) {
    const text = content.trim()
    const convId = activeId.value
    if (id <= 0 || !text || convId === null) return
    const wire = await wireContent(convId, text, 'edit')
    if (wire === null) {
      showError('加密失败，消息未发送')
      return
    }
    ws.send({ type: 'edit', messageId: id, content: wire })
  }

  function toggleReaction(messageId: number, emoji: string) {
    const target = messages.value.find((m) => m.id === messageId)
    if (!target) return
    const mine = (target.reactions ?? []).some((r) => r.mine && r.emoji === emoji)
    ws.send({ type: 'reaction', messageId, emoji, action: mine ? 'remove' : 'set' })
  }

  /** 转发消息到目标会话（按目标会话的 E2EE 状态重新加密，不照搬源会话密文）。 */
  async function forwardMessage(targetConvId: number, m: Message): Promise<boolean> {
    if (!m.content || m.isRecalled || targetConvId === m.conversationId) return false
    const wire = await wireContent(targetConvId, m.content, 'msg')
    if (wire === null) {
      showError('加密失败，消息未发送')
      return false
    }
    const clientMsgId = uuid()
    return ws.send({
      type: 'chat',
      convId: targetConvId,
      clientMsgId,
      content: wire,
      msgType: m.msgType,
      forwarded: true,
    })
  }

  // ---- 收藏 ----

  async function loadFavorites() {
    try {
      favorites.value = await listFavorites()
    } catch {
      // 保留旧列表
    }
  }

  async function toggleFavorite(m: Message) {
    if (m.id <= 0) return
    const favorited = favorites.value.some((f) => f.messageId === m.id)
    try {
      if (favorited) {
        await removeFavorite(m.id)
        favorites.value = favorites.value.filter((f) => f.messageId !== m.id)
      } else {
        await addFavorite(m.id)
        void loadFavorites()
      }
    } catch (err) {
      showError(err instanceof Error ? err.message : '操作失败')
    }
  }

  function isFavorited(messageId: number): boolean {
    return favorites.value.some((f) => f.messageId === messageId)
  }

  // ---- 搜索 ----

  async function runSearch(kw: string, convId?: number) {
    const key = kw.trim()
    if (!key) {
      searchHits.value = []
      return
    }
    searching.value = true
    try {
      searchHits.value = await searchMessages(key, convId)
    } catch (err) {
      searchHits.value = []
      showError(err instanceof Error ? err.message : '搜索失败')
    } finally {
      searching.value = false
    }
  }

  // ---- 会话操作 ----

  async function togglePinned(c: Conversation) {
    try {
      const r = await setPrefs(c.id, { pinned: !c.pinned })
      conversations.value = conversations.value.map((x) =>
        x.id === c.id ? { ...x, pinned: r.pinned } : x,
      )
    } catch (err) {
      showError(err instanceof Error ? err.message : '操作失败')
    }
  }

  async function toggleMuted(c: Conversation) {
    try {
      const r = await setPrefs(c.id, { muted: !c.muted })
      conversations.value = conversations.value.map((x) =>
        x.id === c.id ? { ...x, muted: r.muted } : x,
      )
    } catch (err) {
      showError(err instanceof Error ? err.message : '操作失败')
    }
  }

  async function removeConv(c: Conversation) {
    try {
      await apiRemoveConversation(c.id)
      if (activeId.value === c.id) {
        activeId.value = null
        messages.value = []
      }
      void loadConversations()
    } catch (err) {
      showError(err instanceof Error ? err.message : '操作失败')
    }
  }

  /** 新建单聊（好友 id）；成功后刷新列表并打开。 */
  async function startSingle(user: UserBrief): Promise<boolean> {
    try {
      const conv = await createSingle(user.id)
      void loadConversations()
      void openConversation(conv.id)
      return true
    } catch (err) {
      showError(err instanceof Error ? err.message : '创建会话失败')
      return false
    }
  }

  /** 新建群聊（名称；后续用邀请能力拉人）。 */
  async function startGroup(name: string): Promise<boolean> {
    const trimmed = name.trim()
    if (!trimmed) return false
    try {
      const conv = await createGroup(trimmed)
      void loadConversations()
      void openConversation(conv.id)
      return true
    } catch (err) {
      showError(err instanceof Error ? err.message : '建群失败')
      return false
    }
  }

  // ---- 草稿 ----

  function draftOf(convId: number | null): string {
    return convId === null ? '' : (drafts.value[convId] ?? '')
  }

  function saveDraft(convId: number | null, text: string) {
    if (convId === null) return
    if (text) drafts.value = { ...drafts.value, [convId]: text }
    else {
      const next = { ...drafts.value }
      delete next[convId]
      drafts.value = next
    }
  }

  // ---- 在线状态 / 成员 ----

  function isOnline(userId: number): boolean {
    return onlineUsers.value[userId] === true
  }

  function memberNickname(userId: number): string {
    if (userId === myId.value) return '我'
    const m = members.value.find((x) => x.userId === userId)
    if (m) return m.user.nickname
    const conv = activeConv.value
    if (conv?.peer?.id === userId) return conv.peer.nickname
    return ''
  }

  let lastTyping = 0
  function notifyTyping() {
    if (activeId.value === null) return
    const now = Date.now()
    if (now - lastTyping < TYPING_THROTTLE) return
    lastTyping = now
    ws.send({ type: 'typing', convId: activeId.value })
  }

  /** 通话组件的上行出口（发送失败返回 false 由其回滚状态）。 */
  function sendFrame(frame: Record<string, unknown>): boolean {
    return ws.send(frame as WsFrame)
  }

  /** 附加帧监听（插件宿主旁路）：返回解绑函数。 */
  function addFrameListener(fn: (frame: WsFrame) => void): () => void {
    return ws.addFrameListener(fn)
  }

  function start() {
    void fetchMe().then((me) => {
      myId.value = me.id
    }).catch(() => undefined)
    void loadConversations()
    void loadFavorites()
    ws.connect()
  }

  onBeforeUnmount(() => {
    if (readTimer) window.clearTimeout(readTimer)
    if (errorTimer) window.clearTimeout(errorTimer)
    typingTimers.forEach((t) => window.clearTimeout(t))
    typingTimers.clear()
    ws.disconnect()
  })

  return {
    conversations,
    myId,
    activeId,
    activeConv,
    messages,
    loading,
    loadingMore,
    hasMore,
    replyTarget,
    typingUntil,
    onlineUsers,
    members,
    favorites,
    searchHits,
    searching,
    lastError,
    uploadCount,
    activeApprovals,
    start,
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
  }
}
