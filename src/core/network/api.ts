import { CLIENT_IDENTITY, QR_BASE } from './config'
import { request, requestText, upload, uploadRaw } from './http'
import type { Plugin } from '../plugin/types'

// ---- 扫码登录（桌面展示二维码，手机端确认）----

export interface QrStart {
  token: string
  expiresAt: string
  /** 发起方绑定令牌：浏览器也可走 mc_qr_bind Cookie，Tauri/原生端必须在 status body 回传。 */
  bind?: string
}

/** 第二因子方式（与主仓库 user.TwofaMethod 对齐：app = 验证器，email = 邮箱码）。 */
export type TwofaMethod = 'app' | 'email'

export interface QrStatus {
  status: 'pending' | 'confirmed' | 'expired'
  token?: string
  user?: unknown
  /** 账号开启 2FA 时：confirmed 不带 token，改为下发一次性票据与验证方式。 */
  twofa?: boolean
  ticket?: string
  method?: TwofaMethod
}

/** 发起扫码会话（公开接口）。票据与 bind 仅存 body，不进 URL/日志。 */
export function qrStart() {
  return request<QrStart>('/auth/qr/start', { method: 'POST' })
}

/** 轮询扫码结果（2.5s 一次，confirmed 一次性消费）；原生端需回传 start 返回的 bind。 */
export function qrStatus(ticket: string, bind?: string) {
  return request<QrStatus>('/auth/qr/status', {
    method: 'POST',
    body: JSON.stringify(bind ? { token: ticket, bind } : { token: ticket }),
  })
}

/** 二维码内容：手机端扫此链接后提取票据并调用 confirm。 */
export function qrPayload(ticket: string) {
  return `${QR_BASE.replace(/\/$/, '')}/app/qr/${ticket}`
}

/** 扫码登录的第二因子：票据 5 分钟、最多 5 次；6 位 = TOTP/邮箱码，8 位十六进制 = 恢复码。 */
export function twofaVerify(ticket: string, code: string) {
  return request<{ token: string; user: unknown }>('/auth/2fa/verify', {
    method: 'POST',
    body: JSON.stringify({ ticket, code }),
  })
}

/** 登录期邮箱验证码（仅 method=email）：60s 冷却，冷却期内仍返回剩余秒数。 */
export function twofaEmailCode(ticket: string) {
  return request<{ ok: boolean; cooldownSeconds: number }>('/auth/2fa/email-code', {
    method: 'POST',
    body: JSON.stringify({ ticket }),
  })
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
  /** 发送者类型：Agent 消息（from.kind=agent / 历史消息 senderKind）不再按 senderId=0 的普通用户展示 */
  senderKind?: 'user' | 'agent'
  senderAgentId?: number
  senderAgentName?: string
  senderAgentAvatarColor?: string
  /** E2EE 密文异步解密中 / 解密失败（渲染占位，不把密文当明文或媒体地址） */
  decrypting?: boolean
  decryptFailed?: boolean
  /** Agent 流式气泡（agent_start/delta/end 驱动，最终 message 帧到达后替换为正式消息） */
  streaming?: boolean
  agentRunId?: number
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

// ---- 群管理（SDK v5 conv 写操作共用）----

export function renameGroup(convId: number, name: string) {
  return request<{ ok: boolean }>(`/conversations/${convId}`, { method: 'PATCH', body: JSON.stringify({ name }) })
}

export function joinGroup(convId: number) {
  return request<{ ok: boolean }>(`/conversations/${convId}/join`, { method: 'POST' })
}

export function leaveGroup(convId: number) {
  return request<{ ok: boolean }>(`/conversations/${convId}/leave`, { method: 'POST' })
}

export function clearConversation(convId: number, upToId?: number) {
  return request<{ ok: boolean; clearedBeforeId: number }>(`/conversations/${convId}/clear`, {
    method: 'POST',
    body: JSON.stringify({ upToId }),
  })
}

export interface ConversationFileItem {
  id: number
  conversationId: number
  uploaderId: number
  uploaderName: string
  name: string
  url: string
  size: number
  createdAt: string
}

export function listConvFiles(convId: number) {
  return request<ConversationFileItem[]>(`/conversations/${convId}/files`)
}

export function addConvFile(convId: number, f: { name: string; url: string; size: number }) {
  return request<ConversationFileItem>(`/conversations/${convId}/files`, {
    method: 'POST',
    body: JSON.stringify(f),
  })
}

export function removeConvFile(fileId: number) {
  return request<{ ok: boolean }>(`/files/${fileId}`, { method: 'DELETE' })
}

export function setAnnouncement(convId: number, content: string) {
  return request<{ ok: boolean }>(`/conversations/${convId}/announcement`, {
    method: 'PUT',
    body: JSON.stringify({ content }),
  })
}

export function kickMember(convId: number, userId: number) {
  return request<{ ok: boolean }>(`/conversations/${convId}/kick`, {
    method: 'POST',
    body: JSON.stringify({ userId }),
  })
}

export function setGroupAdmin(convId: number, userId: number, admin: boolean) {
  return request<{ ok: boolean }>(`/conversations/${convId}/admin`, {
    method: 'POST',
    body: JSON.stringify({ userId, admin }),
  })
}

export function muteMember(convId: number, userId: number, minutes: number) {
  return request<{ ok: boolean; mutedUntil?: string }>(`/conversations/${convId}/mute`, {
    method: 'POST',
    body: JSON.stringify({ userId, minutes }),
  })
}

export function transferGroup(convId: number, userId: number) {
  return request<{ ok: boolean }>(`/conversations/${convId}/transfer`, {
    method: 'POST',
    body: JSON.stringify({ userId }),
  })
}

export function createInviteLink(convId: number, expiresDays = 7) {
  return request<{ token: string; path: string; expiresAt?: string }>(`/conversations/${convId}/invite-link`, {
    method: 'POST',
    body: JSON.stringify({ expiresDays }),
  })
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

// ---- E2EE（默认开启；服务端托管会话密钥）----

export interface E2eeConvKeyInfo {
  enabled: boolean
  /** 服务端托管的会话密钥（base64url 32 字节），enabled 时由服务端解封/生成并下发 */
  key?: string
  found?: boolean
  fromPublicKey?: string
  wrappedKey?: string
}

/** 取当前会话的 E2EE 开关与托管会话密钥（会话成员）。 */
export function getE2eeConvKey(convId: number) {
  return request<E2eeConvKeyInfo>(`/e2ee/conversations/${convId}/key`)
}

/** 上报加密会话引用的 /uploads 附件地址，防止孤儿文件 GC 误删。 */
export function addE2eeProtectedUrls(convId: number, urls: string[]) {
  return request<{ ok: boolean }>(`/e2ee/conversations/${convId}/protected-urls`, {
    method: 'PUT',
    body: JSON.stringify({ urls }),
  })
}

// ---- Agent（会话内 Agent 列表与审批卡片）----

export interface AgentBrief {
  id: number
  name: string
  avatarColor?: string
}

/** 会话绑定的启用 Agent 列表（流式气泡展示昵称/头像色用）。 */
export function listConvAgents(convId: number) {
  return request<AgentBrief[]>(`/conversations/${convId}/agents`)
}

export type AgentApprovalStatus = 'pending' | 'approved' | 'rejected' | 'timeout' | 'canceled'

/** 审批卡片状态（不落消息表，由 agent_tool_call / agent_approval 驱动）。 */
export interface AgentApprovalState {
  approvalId: number
  runId: number
  convId: number
  tool: string
  risk: string
  argsSummary: string
  status: AgentApprovalStatus
  expiresAt?: string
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

// ---- 站点配置 / 通话 ----

export interface SiteInfo {
  name: string
  call: { enabled: boolean }
}

/** 站点公开配置（免登录）：桌面端只消费 call.enabled 判断入口显隐。 */
export function siteInfo() {
  return request<SiteInfo>('/site')
}

export interface CallConfig {
  enabled: boolean
  iceServers: { urls: string; username?: string; credential?: string }[]
}

/** WebRTC ICE 配置（需登录）：登录后取一次并缓存。 */
export function callConfig() {
  return request<CallConfig>('/call/config')
}

// ---- 插件 ----

export interface PluginInstallResult {
  plugin: Plugin
  /** 同名升级覆盖 */
  updated: boolean
  /** 升级覆盖了权限 / 域名白名单：旧授权不能默认延续到新代码 */
  permsChanged: boolean
  oldVersion?: string
}

/** 本人安装的插件列表（createdAt 降序）。 */
export function listPlugins() {
  return request<Plugin[]>('/plugins')
}

/** 全站启用中的插件（enabled 且未被下架）。 */
export function listActivePlugins() {
  return request<Plugin[]>('/plugins/active')
}

/** 下发插件 JS 代码（文本）。失败/无权限返回空串。 */
export function pluginCode(id: number) {
  return requestText(`/plugins/${id}/code`)
}

/** 上传安装插件：.ts/.mts 由服务端 esbuild 转译。 */
export async function installPluginFromFile(file: File): Promise<PluginInstallResult> {
  const lang = /\.m?ts$/i.test(file.name) ? 'ts' : 'js'
  const res = await uploadRaw(`/plugins/upload?lang=${lang}`, file)
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    const msg = typeof data.error === 'string' ? data.error : '上传失败'
    throw new Error(msg)
  }
  return {
    plugin: data as unknown as Plugin,
    updated: res.headers.get('X-Plugin-Updated') === 'true',
    permsChanged: res.headers.get('X-Plugin-Perms-Changed') === 'true',
    oldVersion: res.headers.get('X-Plugin-Old-Version') || undefined,
  }
}

/** URL 安装插件（服务端做 SSRF 校验后拉取）。 */
export async function installPluginFromUrl(url: string): Promise<PluginInstallResult> {
  const data = await request<Record<string, unknown>>('/plugins/from-url', {
    method: 'POST',
    body: JSON.stringify({ url }),
  })
  return { plugin: data as unknown as Plugin, updated: false, permsChanged: false }
}

export function setPluginEnabled(id: number, enabled: boolean) {
  return request<Plugin>(`/plugins/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) })
}

export function uninstallPlugin(id: number) {
  return request<{ ok: boolean }>(`/plugins/${id}`, { method: 'DELETE' })
}

// ---- 插件数据 / AI（SDK v3/v4 宿主能力）----

export const pluginDataApi = {
  get: (pluginId: number, key: string) =>
    request<{ value: string }>(`/plugins/${pluginId}/data`, {}, { key }),
  set: (pluginId: number, key: string, value: string) =>
    request<{ ok: boolean }>(`/plugins/${pluginId}/data`, { method: 'PUT', body: JSON.stringify({ key, value }) }),
  remove: (pluginId: number, key: string) =>
    request<{ ok: boolean }>(`/plugins/${pluginId}/data`, { method: 'DELETE' }, { key }),
  keys: (pluginId: number) => request<{ keys: string[] }>(`/plugins/${pluginId}/data/keys`),
}

export interface AIMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export const aiApi = {
  status: () => request<{ enabled: boolean; model: string }>('/ai/status'),
  chat: (messages: AIMessage[]) => request<{ content: string }>('/ai/chat', { method: 'POST', body: JSON.stringify({ messages }) }),
}

// ---- 账号关系（SDK v5 宿主能力）----

export function blockStatus(userId: number) {
  return request<{ blocked: boolean }>(`/users/${userId}/block`)
}

export function blockUser(userId: number) {
  return request<{ ok: boolean }>(`/users/${userId}/block`, { method: 'POST' })
}

export function unblockUser(userId: number) {
  return request<{ ok: boolean }>(`/users/${userId}/block`, { method: 'DELETE' })
}

/** 仅自己删除消息（对方仍可见）。 */
export function deleteOwnMessage(convId: number, messageId: number) {
  return request<{ ok: boolean }>(`/conversations/${convId}/messages/${messageId}`, { method: 'DELETE' })
}

/** 举报消息。 */
export function reportMessage(messageId: number, reason: string) {
  return request<{ ok: boolean; duplicate?: boolean }>(`/messages/${messageId}/report`, {
    method: 'POST',
    body: JSON.stringify({ reason }),
  })
}
