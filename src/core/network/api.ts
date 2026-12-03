import { CLIENT_IDENTITY, QR_BASE } from './config'
import { request, upload } from './http'

// ---- 扫码登录（桌面展示二维码，手机端确认）----

export interface QrStart {
  token: string
  expiresAt: string
}

export interface QrStatus {
  status: 'pending' | 'confirmed' | 'expired'
  token?: string
  user?: unknown
}

/** 发起扫码会话（公开接口）。票据仅存 body，不进 URL/日志。 */
export function qrStart() {
  return request<QrStart>('/auth/qr/start', { method: 'POST' })
}

/** 轮询扫码结果（2.5s 一次，confirmed 一次性消费）。 */
export function qrStatus(ticket: string) {
  return request<QrStatus>('/auth/qr/status', {
    method: 'POST',
    body: JSON.stringify({ token: ticket }),
  })
}

/** 二维码内容：手机端扫此链接后提取票据并调用 confirm。 */
export function qrPayload(ticket: string) {
  return `${QR_BASE.replace(/\/$/, '')}/app/qr/${ticket}`
}

// ---- 当前用户 ----

/** 与 proto.ts User 摘要对齐（桌面端只消费展示字段）。 */
export interface Me {
  id: number
  username: string
  nickname: string
  avatarColor: string
  avatar?: string
  avatarThumb?: string
}

export function fetchMe() {
  return request<Me>('/me')
}

// ---- 会话 ----

/** 1=单聊 2=群聊 3=系统公告会话（不展示）。 */
export type ConvType = 1 | 2 | 3

export interface UserBrief {
  id: number
  username: string
  nickname: string
  avatarColor: string
  avatarThumb?: string
  avatar?: string
}

/** 会话行，与 proto.ts Conversation 对齐。 */
export interface Conversation {
  id: number
  type: ConvType
  /** 群名；单聊为 null，展示取 peer 昵称 */
  name: string | null
  avatar?: string
  peer: UserBrief | null
  ownerId: number | null
  memberCount: number
  lastMessageId?: number
  lastMessagePreview?: string
  lastMessageAt?: string
  lastMessageType?: string | null
  lastReadMessageId?: number
  unreadCount?: number
  pinned?: boolean
  muted?: boolean
  archived?: boolean
  mentionUnread?: boolean
}

export function listConversations() {
  return request<Conversation[]>('/conversations')
}

/** 拉好友列表（转发目标 / @ 提及来源）。 */
export function listFriends() {
  return request<{ id: number; friend: UserBrief }[]>('/friends')
}

/** 按用户名/昵称搜用户（≤20 条）。 */
export function searchUsers(kw: string) {
  return request<UserBrief[]>('/users/search', {}, { kw })
}

/** 创建单聊会话（须为好友；幂等复用）。 */
export function createSingle(toUserId: number) {
  return request<Conversation>('/conversations/single', { method: 'POST' }, undefined, {
    toUserId,
  })
}

/** 创建群聊。 */
export function createGroup(name: string) {
  return request<Conversation>('/conversations/group', { method: 'POST' }, undefined, { name })
}

// ---- 消息 ----

/** 引用消息摘要（与 proto.ts ReplyBrief 对齐）。 */
export interface ReplyBrief {
  id: number
  senderId: number
  senderNickname: string
  msgType: string
  content: string
  isRecalled: boolean
}

export interface ReactionView {
  emoji: string
  count: number
  mine: boolean
}

export interface Message {
  id: number
  conversationId: number
  senderId: number
  clientMsgId?: string
  msgType: string
  content: string
  createdAt: string
  replyToId?: number
  replyTo?: ReplyBrief
  isRecalled?: boolean
  recalledAt?: string
  editedAt?: string
  /** 单聊送达时间（服务端回传 message_delivered 后的本地状态） */
  deliveredAt?: string
  /** 被 @ 的用户 id（仅群聊） */
  mentions?: number[]
  /** 转发来的消息 */
  forwarded?: boolean
  reactions?: ReactionView[]
  pending?: boolean
  failed?: boolean
}

export interface MessagesPage {
  messages: Message[]
  hasMore: boolean
}

/** 历史消息（降序，beforeId 游标向上翻页）。 */
export function listMessages(convId: number, beforeId?: number, limit = 30) {
  const q = new URLSearchParams({ limit: String(limit) })
  if (beforeId) q.set('beforeId', String(beforeId))
  return request<MessagesPage>(`/conversations/${convId}/messages?${q.toString()}`)
}

/** 离线/断线增量补齐：afterId 之后的消息（升序）。 */
export function listMessagesAfter(convId: number, afterId: number, limit = 100) {
  const q = new URLSearchParams({ afterId: String(afterId), limit: String(limit) })
  return request<MessagesPage>(`/conversations/${convId}/messages?${q.toString()}`)
}

/** 标记已读（REST 兜底，WS read 帧为实时通道）。 */
export function markRead(convId: number, upToId: number) {
  return request<{ ok: boolean }>(`/conversations/${convId}/read`, {
    method: 'POST',
    body: JSON.stringify({ upToId }),
  })
}

// ---- 群成员 ----

export interface ConversationMember {
  userId: number
  role: 'owner' | 'admin' | 'member'
  mutedUntil?: string | null
  user: UserBrief
}

export function listMembers(convId: number) {
  return request<ConversationMember[]>(`/conversations/${convId}/members`)
}

/** 拉好友入群：只能邀请自己的好友，已入群的人会被忽略。 */
export function inviteConversation(convId: number, userIds: number[]) {
  return request<{ ok: boolean; added: number }>(`/conversations/${convId}/invite`, {
    method: 'POST',
    body: JSON.stringify({ userIds }),
  })
}

// ---- 会话个人设置 ----

/** 置顶 / 免打扰 / 归档：不传的字段表示不修改，只影响自己。 */
export function setPrefs(
  convId: number,
  prefs: { pinned?: boolean; muted?: boolean; archived?: boolean },
) {
  return request<{ ok: boolean; pinned: boolean; muted: boolean; archived: boolean }>(
    `/conversations/${convId}/prefs`,
    { method: 'PATCH', body: JSON.stringify(prefs) },
  )
}

/** 从自己的会话列表移除（不退群、不删消息）。 */
export function removeConversation(convId: number) {
  return request<{ ok: boolean }>(`/conversations/${convId}`, { method: 'DELETE' })
}

// ---- 媒体上传 ----

export interface UploadResult {
  kind: string
  size: number
  url: string
}

/** 图片 / 语音 / 视频上传：先传拿 URL，再经 WS chat 帧发消息。 */
export function uploadMedia(
  kind: 'image' | 'audio' | 'sticker' | 'file' | 'video',
  file: File | Blob,
  filename = 'file',
) {
  return upload<UploadResult>(`/upload?kind=${kind}`, file, filename)
}

// ---- 消息搜索 ----

export interface SearchHit {
  messageId: number
  conversationId: number
  convType: ConvType
  convName: string
  senderId: number
  senderNickname: string
  msgType: string
  content: string
  createdAt: string
}

/** convId 省略时为全局搜索。 */
export function searchMessages(kw: string, convId?: number, limit = 30) {
  const q = new URLSearchParams({ kw, limit: String(limit) })
  if (convId) q.set('convId', String(convId))
  return request<SearchHit[]>(`/search/messages?${q.toString()}`)
}

// ---- 收藏 ----

export interface FavoriteItem {
  messageId: number
  conversationId: number
  convType: ConvType
  convName: string
  senderId: number
  senderNickname: string
  msgType: string
  content: string
  isRecalled: boolean
  createdAt: string
  favoritedAt: string
}

export function listFavorites(limit = 200) {
  return request<FavoriteItem[]>('/favorites', {}, { limit: String(limit) })
}

export function addFavorite(messageId: number) {
  return request<{ ok: boolean }>(`/messages/${messageId}/favorite`, { method: 'POST' })
}

export function removeFavorite(messageId: number) {
  return request<{ ok: boolean }>(`/messages/${messageId}/favorite`, { method: 'DELETE' })
}

// ---- 版本协商 ----

export interface VersionCheck {
  version: string
  minVersion: string
  upgradeRequired: boolean
  message?: string
}

export function checkVersion() {
  const q = new URLSearchParams({
    platform: CLIENT_IDENTITY.platform,
    clientType: CLIENT_IDENTITY.clientType,
    appVersion: CLIENT_IDENTITY.appVersion,
  })
  return request<VersionCheck>(`/client/version?${q.toString()}`)
}
