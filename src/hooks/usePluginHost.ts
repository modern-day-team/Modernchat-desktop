/**
 * 插件宿主（与主仓库 web 端 usePluginHost 同模型，桌面适配版）。
 *
 * 运行模型：每个启用的插件一个 sandbox iframe（allow-scripts，无 same-origin），
 * srcdoc 内注入 SDK + 插件代码，插件经 postMessage 与本桥接层通信。
 * 桌面端没有 Pinia：宿主通过注入的上下文对象访问聊天状态（useChat 的只读快照），
 * 拿不到 JWT、碰不到主站 window 与其他插件。
 */
import { uuid } from '../core/network/uuid'
import {
  addConvFile,
  addFavorite,
  aiApi,
  blockStatus,
  blockUser,
  clearConversation,
  createGroup,
  createInviteLink,
  createSingle,
  deleteOwnMessage,
  inviteConversation,
  joinGroup,
  kickMember,
  leaveGroup,
  listActivePlugins,
  listConversations,
  listConvFiles,
  listMessages,
  listMessagesAfter,
  muteMember,
  pluginCode,
  pluginDataApi,
  removeConvFile,
  removeFavorite,
  removeConversation,
  renameGroup,
  reportMessage,
  searchMessages,
  searchUsers,
  setAnnouncement,
  setGroupAdmin,
  setPrefs,
  transferGroup,
  unblockUser,
  uploadMedia,
  type Conversation,
  type ConversationMember,
  type Message,
} from '../core/network'
import { API_PERMISSION, EVENT_PERMISSION } from '../core/plugin/permissions'
import { bootHtml, isForbiddenHost } from '../core/plugin/sandbox'
import type { PanelDesc, Plugin, PluginMessageAction } from '../core/plugin/types'
import { validatePanel, validateRenderDesc } from '../core/plugin/uiDesc'

/** 桌面聊天状态的只读快照（ChatView 组装，宿主不反向依赖组件）。 */
export interface PluginHostContext {
  send: (frame: Record<string, unknown>) => boolean
  myId: () => number
  nickname: () => string
  activeConv: () => Conversation | null
  conversations: () => Conversation[]
  activeMembers: () => ConversationMember[]
  activeMessages: () => Message[]
  draftOf: (convId: number) => string
  saveDraft: (convId: number, text: string) => void
  openConversation: (convId: number) => void
  recallMessage: (messageId: number) => void
  editMessage: (messageId: number, content: string) => boolean
  toggleReaction: (messageId: number, emoji: string) => void
  toast: (text: string, kind: string) => void
}

// ===== allowed_hosts 匹配 =====

function hostAllowed(hostname: string, patterns: string[]): boolean {
  // 双保险：本站主机名一律不放行代理（桌面 WebView 的 Origin 是 tauri.localhost，
  // 但 API_BASE 也可能是同主机，按主机名兜底）
  try {
    const selfHost = new URL(window.location.href).hostname
    if (hostname.toLowerCase() === selfHost.toLowerCase()) return false
  } catch {
    /* ignore */
  }
  if (isForbiddenHost(hostname)) return false
  return patterns.some((p) => {
    const pat = p.trim().toLowerCase()
    if (!pat) return false
    if (pat.startsWith('*.')) {
      const suffix = pat.slice(1)
      return hostname === pat.slice(2) || hostname.endsWith(suffix)
    }
    return hostname === pat
  })
}

// ===== 工具闸门 =====

/** 只含定位信息的消息摘要：未声明 message:read 的插件只能拿到这些 */
function messageMeta(message: unknown): Record<string, unknown> | null {
  if (!message || typeof message !== 'object') return null
  const m = message as Record<string, unknown>
  return {
    id: m.id,
    conversationId: m.conversationId,
    senderId: m.senderId,
    msgType: m.msgType,
    createdAt: m.createdAt,
    isRecalled: m.isRecalled,
  }
}

function storageKey(pluginId: number, key: string) {
  return `mc_plug_${pluginId}_${key}`
}

const STORAGE_PREFIX = 'mc_plug_'

/** 插件可见的会话摘要：只给定位字段，不带未读 / 预览正文等隐私数据。 */
function convBrief(c: Conversation) {
  return {
    id: c.id,
    type: c.type,
    name: c.name ?? '',
    peerNickname: c.peer?.nickname ?? '',
    memberCount: c.memberCount,
  }
}

/** 正整数 id 闸门：插件传来的任何 id 都必须先过这里。 */
function positiveId(v: unknown): number {
  const n = Number(v)
  return Number.isInteger(n) && n > 0 ? n : 0
}

/** 短文本闸门：按上限截断。 */
function boundedText(v: unknown, max: number): string {
  return String(v ?? '').slice(0, max)
}

const UPLOAD_KINDS = ['image', 'audio', 'sticker', 'file', 'video'] as const

// ===== 运行时 =====

interface Runtime {
  plugin: Plugin
  iframe: HTMLIFrameElement
  token: string
  verified: boolean
  verifyTimer: ReturnType<typeof setTimeout> | null
  rendererTypes: Set<string>
  renderSeq: number
  pendingRenders: Map<number, { resolve: (d: PanelDesc) => void; reject: (e: Error) => void }>
  onMessage: (ev: MessageEvent) => void
  themeVars: Map<string, string>
}

interface PluginHostState {
  started: boolean
  panels: Record<number, PanelDesc>
  actions: Record<number, Array<{ id: string; label: string }>>
}

export function createPluginHost(ctx: PluginHostContext) {
  const state: PluginHostState = { started: false, panels: {}, actions: {} }
  let version = 0
  const listeners = new Set<() => void>()
  function bump() {
    version += 1
    listeners.forEach((l) => l())
  }
  const runtimes = new Map<number, Runtime>()

  // ----- 消息桥 -----

  function handleSandboxMessage(runtime: Runtime, ev: MessageEvent) {
    if (ev.source !== runtime.iframe.contentWindow) return
    const m = ev.data as Record<string, unknown>
    if (!m || typeof m !== 'object' || !m.__mc) return
    // 文档身份校验：自导航后的新文档读不到引导期 token，一律拒收
    if (m.tk !== runtime.token) return
    runtime.verified = true
    if (runtime.verifyTimer) {
      clearTimeout(runtime.verifyTimer)
      runtime.verifyTimer = null
    }
    if (m.__mc === 'pong') return

    if (m.__mc === 'call') {
      void executeCall(runtime, m.callId as number, m.api as string, (m.args as unknown[]) ?? [])
    } else if (m.__mc === 'renderResult') {
      const p = runtime.pendingRenders.get(m.callId as number)
      if (!p) return
      runtime.pendingRenders.delete(m.callId as number)
      if (m.error) p.reject(new Error(String(m.error)))
      else {
        const panel = validateRenderDesc(m.desc)
        if (panel) p.resolve(panel)
        else p.reject(new Error('invalid ui desc'))
      }
    } else if (m.__mc === 'ready') {
      if (m.error) console.warn(`[plugin:${runtime.plugin.name}] boot warning:`, m.error)
    }
  }

  /** 宿主 → 沙箱统一出口：文档身份未确认期间暂停投递（防陌生文档收正文）。 */
  function postToSandbox(runtime: Runtime, msg: Record<string, unknown>) {
    if (!runtime.verified) return
    runtime.iframe.contentWindow?.postMessage(msg, '*')
  }

  function reply(runtime: Runtime, callId: number, ok: boolean, data?: unknown, error?: string) {
    postToSandbox(runtime, { __mc: 'result', callId, ok, data, error })
  }

  async function executeCall(runtime: Runtime, callId: number, apiName: string, args: unknown[]) {
    const perm = API_PERMISSION[apiName]
    if (!perm || !runtime.plugin.permissions.includes(perm)) {
      reply(runtime, callId, false, undefined, `permission denied: ${apiName}`)
      return
    }
    try {
      switch (apiName) {
        case 'send': {
          const [convId, payload, msgType] = args as [number, unknown, string | undefined]
          const content = typeof payload === 'string' ? payload : JSON.stringify(payload)
          const ok = ctx.send({
            type: 'chat',
            convId: Number(convId),
            clientMsgId: uuid(),
            content,
            msgType: msgType || 'text',
          })
          if (!ok) {
            reply(runtime, callId, false, undefined, 'connection offline')
            return
          }
          reply(runtime, callId, true)
          break
        }
        case 'registerMessageRenderer': {
          runtime.rendererTypes.add(String(args[0]))
          bump()
          reply(runtime, callId, true)
          break
        }
        case 'addSidePanel': {
          const panel = validatePanel(args[0])
          if (!panel) {
            reply(runtime, callId, false, undefined, 'invalid panel desc')
            return
          }
          state.panels[runtime.plugin.id] = panel
          bump()
          reply(runtime, callId, true)
          break
        }
        case 'removeSidePanel': {
          delete state.panels[runtime.plugin.id]
          bump()
          reply(runtime, callId, true)
          break
        }
        case 'storage.get': {
          reply(runtime, callId, true, localStorage.getItem(storageKey(runtime.plugin.id, String(args[0]))))
          break
        }
        case 'storage.set': {
          const key = String(args[0])
          const value = String(args[1] ?? '')
          if (value.length > 64 * 1024) {
            reply(runtime, callId, false, undefined, 'storage value too large')
            return
          }
          // 每插件总量配额 256KB，防止单个插件吃满整站本地存储
          const prefix = `mc_plug_${runtime.plugin.id}_`
          let total = value.length
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i)
            if (k && k.startsWith(prefix) && k !== prefix + key) {
              total += (localStorage.getItem(k) ?? '').length
            }
          }
          if (total > 256 * 1024) {
            reply(runtime, callId, false, undefined, 'storage quota exceeded (256KB per plugin)')
            return
          }
          localStorage.setItem(storageKey(runtime.plugin.id, key), value)
          reply(runtime, callId, true)
          break
        }
        case 'storage.remove': {
          localStorage.removeItem(storageKey(runtime.plugin.id, String(args[0] ?? '')))
          reply(runtime, callId, true)
          break
        }
        case 'storage.keys': {
          const prefix = `${STORAGE_PREFIX}${runtime.plugin.id}_`
          const keys: string[] = []
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i)
            if (k?.startsWith(prefix)) keys.push(k.slice(prefix.length))
          }
          reply(runtime, callId, true, keys.sort().slice(0, 500))
          break
        }
        case 'request': {
          const url = String(args[0])
          const opts = (args[1] ?? {}) as { method?: string; headers?: Record<string, string>; body?: string }
          let parsed: URL
          try {
            parsed = new URL(url)
          } catch {
            reply(runtime, callId, false, undefined, 'invalid url')
            return
          }
          if (!['http:', 'https:'].includes(parsed.protocol) || !hostAllowed(parsed.hostname, runtime.plugin.allowedHosts)) {
            reply(runtime, callId, false, undefined, `host not allowed: ${parsed.hostname}`)
            return
          }
          const res = await fetch(url, {
            method: opts.method ?? 'GET',
            headers: opts.headers,
            body: opts.body,
            credentials: 'omit',
          })
          const MAX_BODY = 2 * 1024 * 1024
          let text = ''
          if (res.body) {
            const reader = res.body.getReader()
            const chunks: Uint8Array[] = []
            let received = 0
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              received += value.byteLength
              if (received > MAX_BODY) {
                await reader.cancel()
                reply(runtime, callId, false, undefined, 'response too large (max 2MB)')
                return
              }
              chunks.push(value)
            }
            const merged = new Uint8Array(received)
            let offset = 0
            for (const chunk of chunks) {
              merged.set(chunk, offset)
              offset += chunk.byteLength
            }
            text = new TextDecoder().decode(merged)
          } else {
            text = await res.text()
          }
          let body: unknown = text
          try {
            body = JSON.parse(text)
          } catch {
            /* keep text */
          }
          reply(runtime, callId, true, { status: res.status, ok: res.ok, body })
          break
        }
        case 'theme.apply': {
          const vars = args[0] as Record<string, unknown>
          if (!vars || typeof vars !== 'object') {
            reply(runtime, callId, false, undefined, 'invalid css vars')
            return
          }
          for (const [k, v] of Object.entries(vars)) {
            // 桌面令牌体系是 --mc-*，同时兼容主仓库插件的 --td-*；杜绝任意 CSS 注入
            if (typeof k === 'string' && /^--(td|mc)-[a-z0-9-]+$/i.test(k) && typeof v === 'string' && v.length <= 100 && !/url\(|;|\{/i.test(v)) {
              if (!runtime.themeVars.has(k)) {
                runtime.themeVars.set(k, document.documentElement.style.getPropertyValue(k))
              }
              document.documentElement.style.setProperty(k, v)
            }
          }
          reply(runtime, callId, true)
          break
        }
        case 'registerMessageAction': {
          const desc = (args[0] ?? {}) as { id?: unknown; label?: unknown }
          const id = String(desc.id ?? '').trim()
          const label = String(desc.label ?? '').trim()
          if (!id || !label || label.length > 16) {
            reply(runtime, callId, false, undefined, 'invalid action desc')
            return
          }
          const list = state.actions[runtime.plugin.id] ?? (state.actions[runtime.plugin.id] = [])
          if (!list.some((a) => a.id === id)) {
            if (list.length >= 10) {
              reply(runtime, callId, false, undefined, 'too many message actions (max 10)')
              return
            }
            list.push({ id, label })
            bump()
          }
          reply(runtime, callId, true)
          break
        }
        case 'me': {
          reply(runtime, callId, true, { id: ctx.myId(), nickname: ctx.nickname() })
          break
        }
        case 'conv.current': {
          const c = ctx.activeConv()
          reply(runtime, callId, true, c ? convBrief(c) : null)
          break
        }
        case 'conv.list': {
          const rows = await listConversations()
          reply(runtime, callId, true, (rows ?? []).slice(0, 50).map(convBrief))
          break
        }
        case 'conv.members': {
          const rows = ctx.activeMembers()
          reply(
            runtime,
            callId,
            true,
            rows.map((m) => ({ userId: m.userId, nickname: m.user?.nickname ?? '', role: m.role })),
          )
          break
        }
        case 'users.search': {
          const kw = String(args[0] ?? '').slice(0, 50)
          if (!kw) {
            reply(runtime, callId, true, [])
            return
          }
          const rows = await searchUsers(kw)
          reply(
            runtime,
            callId,
            true,
            (rows ?? []).map((u) => ({ id: u.id, username: u.username, nickname: u.nickname, avatarColor: u.avatarColor })),
          )
          break
        }
        case 'messages.recent': {
          const want = Math.max(1, Math.min(50, Number(args[0] ?? 20) || 20))
          // 只给「已落库的可见消息」：乐观消息与撤回正文不下发
          const msgs = ctx
            .activeMessages()
            .filter((m) => m.id > 0 && !m.pending && !m.failed)
            .slice(-want)
          reply(
            runtime,
            callId,
            true,
            msgs.map((m) => ({
              id: m.id,
              senderId: m.senderId,
              msgType: m.msgType,
              content: m.isRecalled ? '' : m.content,
              createdAt: m.createdAt,
              recalled: m.isRecalled,
            })),
          )
          break
        }
        case 'messages.search': {
          const kw = String(args[0] ?? '').trim().slice(0, 50)
          const opts = (args[1] ?? {}) as { convId?: unknown; limit?: unknown }
          const convId = Number(opts.convId)
          const limit = Math.max(1, Math.min(50, Number(opts.limit ?? 20) || 20))
          if (!kw) {
            reply(runtime, callId, true, [])
            return
          }
          const rows = await searchMessages(kw, Number.isFinite(convId) && convId > 0 ? convId : undefined, limit)
          reply(runtime, callId, true, rows ?? [])
          break
        }
        case 'draft.get': {
          const c = ctx.activeConv()
          reply(runtime, callId, true, c ? ctx.draftOf(c.id) : '')
          break
        }
        case 'draft.set': {
          const c = ctx.activeConv()
          const text = String(args[0] ?? '')
          if (!c) {
            reply(runtime, callId, false, undefined, 'no current conversation')
            return
          }
          if (text.length > 8192) {
            reply(runtime, callId, false, undefined, 'draft too large (max 8192)')
            return
          }
          ctx.saveDraft(c.id, text)
          reply(runtime, callId, true)
          break
        }
        case 'clipboard.writeText': {
          const text = String(args[0] ?? '')
          if (!text) {
            reply(runtime, callId, true)
            return
          }
          if (text.length > 8192) {
            reply(runtime, callId, false, undefined, 'text too large (max 8192)')
            return
          }
          try {
            await navigator.clipboard.writeText(text)
            reply(runtime, callId, true)
          } catch {
            reply(runtime, callId, false, undefined, 'clipboard write failed')
          }
          break
        }
        case 'nav.openConversation': {
          const convId = positiveId(args[0])
          if (!convId) {
            reply(runtime, callId, false, undefined, 'invalid conversation id')
            return
          }
          ctx.openConversation(convId)
          reply(runtime, callId, true)
          break
        }
        case 'toast': {
          const text = String(args[0] ?? '').slice(0, 200)
          if (!text) {
            reply(runtime, callId, true)
            return
          }
          ctx.toast(text, String(args[1] ?? 'info'))
          reply(runtime, callId, true)
          break
        }
        case 'addPage':
        case 'setPage':
        case 'removePage':
        case 'nav.openPluginPage': {
          // 全站页面需要前端路由支持，桌面端暂未开放
          reply(runtime, callId, false, undefined, 'unsupported on desktop: plugin pages')
          break
        }
        case 'data.get': {
          const key = String(args[0] ?? '')
          if (!key || key.length > 120) {
            reply(runtime, callId, false, undefined, 'invalid data key')
            return
          }
          const r = await pluginDataApi.get(runtime.plugin.id, key)
          reply(runtime, callId, true, r.value ?? '')
          break
        }
        case 'data.set': {
          const key = String(args[0] ?? '')
          const value = String(args[1] ?? '')
          if (!key || key.length > 120 || value.length > 64 * 1024) {
            reply(runtime, callId, false, undefined, 'invalid data key or value too large')
            return
          }
          await pluginDataApi.set(runtime.plugin.id, key, value)
          reply(runtime, callId, true)
          break
        }
        case 'data.remove': {
          const key = String(args[0] ?? '')
          if (!key || key.length > 120) {
            reply(runtime, callId, false, undefined, 'invalid data key')
            return
          }
          await pluginDataApi.remove(runtime.plugin.id, key)
          reply(runtime, callId, true)
          break
        }
        case 'data.keys': {
          const r = await pluginDataApi.keys(runtime.plugin.id)
          reply(runtime, callId, true, (r.keys ?? []).slice(0, 500))
          break
        }
        case 'ai.status': {
          const r = await aiApi.status()
          reply(runtime, callId, true, { enabled: r.enabled === true, model: String(r.model ?? '') })
          break
        }
        case 'ai.chat': {
          const raw = Array.isArray(args[0]) ? (args[0] as unknown[]) : []
          if (!raw.length || raw.length > 40) {
            reply(runtime, callId, false, undefined, 'messages 数量需为 1-40')
            return
          }
          const messages: { role: 'system' | 'user' | 'assistant'; content: string }[] = []
          let total = 0
          for (const item of raw) {
            const m = item as { role?: unknown; content?: unknown }
            const role = String(m?.role ?? '')
            const content = String(m?.content ?? '')
            if (role !== 'system' && role !== 'user' && role !== 'assistant') {
              reply(runtime, callId, false, undefined, '非法消息角色')
              return
            }
            if (content.length > 32 * 1024) {
              reply(runtime, callId, false, undefined, '单条消息超过 32KB')
              return
            }
            total += content.length
            messages.push({ role, content })
          }
          if (total > 96 * 1024) {
            reply(runtime, callId, false, undefined, '上下文超过 96KB')
            return
          }
          const r = await aiApi.chat(messages)
          reply(runtime, callId, true, { content: String(r.content ?? '') })
          break
        }
        // ===== SDK v5：会话写操作 =====
        case 'conv.createSingle': {
          const userId = positiveId(args[0])
          if (!userId) {
            reply(runtime, callId, false, undefined, 'invalid user id')
            return
          }
          const c = await createSingle(userId)
          reply(runtime, callId, true, convBrief(c))
          break
        }
        case 'conv.createGroup': {
          const name = boundedText(args[0], 60).trim()
          if (!name) {
            reply(runtime, callId, false, undefined, 'invalid group name')
            return
          }
          const c = await createGroup(name)
          reply(runtime, callId, true, convBrief(c))
          break
        }
        case 'conv.rename': {
          const convId = positiveId(args[0])
          const name = boundedText(args[1], 60).trim()
          if (!convId || !name) {
            reply(runtime, callId, false, undefined, 'invalid conversation id or name')
            return
          }
          await renameGroup(convId, name)
          reply(runtime, callId, true)
          break
        }
        case 'conv.invite': {
          const convId = positiveId(args[0])
          const userIds = Array.isArray(args[1])
            ? (args[1] as unknown[]).map(positiveId).filter((id) => id > 0).slice(0, 50)
            : []
          if (!convId || !userIds.length) {
            reply(runtime, callId, false, undefined, 'invalid conversation id or user ids')
            return
          }
          await inviteConversation(convId, userIds)
          reply(runtime, callId, true)
          break
        }
        case 'conv.leave':
        case 'conv.join':
        case 'conv.remove': {
          const convId = positiveId(args[0])
          if (!convId) {
            reply(runtime, callId, false, undefined, 'invalid conversation id')
            return
          }
          if (apiName === 'conv.leave') await leaveGroup(convId)
          else if (apiName === 'conv.join') await joinGroup(convId)
          else await removeConversation(convId)
          reply(runtime, callId, true)
          break
        }
        case 'conv.setPrefs': {
          const convId = positiveId(args[0])
          if (!convId) {
            reply(runtime, callId, false, undefined, 'invalid conversation id')
            return
          }
          const raw = (args[1] ?? {}) as Record<string, unknown>
          const prefs: { pinned?: boolean; muted?: boolean; archived?: boolean } = {}
          for (const key of ['pinned', 'muted', 'archived'] as const) {
            if (typeof raw[key] === 'boolean') prefs[key] = raw[key]
          }
          const r = await setPrefs(convId, prefs)
          reply(runtime, callId, true, { pinned: r.pinned, muted: r.muted, archived: r.archived })
          break
        }
        case 'conv.clear': {
          const convId = positiveId(args[0])
          const upToId = args[1] === undefined ? undefined : positiveId(args[1])
          if (!convId || (args[1] !== undefined && !upToId)) {
            reply(runtime, callId, false, undefined, 'invalid conversation id or message id')
            return
          }
          const r = await clearConversation(convId, upToId)
          reply(runtime, callId, true, { clearedBeforeId: Number(r.clearedBeforeId ?? 0) })
          break
        }
        case 'conv.files': {
          const convId = positiveId(args[0])
          if (!convId) {
            reply(runtime, callId, false, undefined, 'invalid conversation id')
            return
          }
          const rows = await listConvFiles(convId)
          reply(
            runtime,
            callId,
            true,
            (rows ?? []).slice(0, 100).map((f) => ({
              id: f.id,
              name: f.name,
              url: f.url,
              size: f.size,
              uploaderId: f.uploaderId,
              uploaderName: f.uploaderName,
              createdAt: f.createdAt,
            })),
          )
          break
        }
        case 'conv.addFile': {
          const convId = positiveId(args[0])
          const f = (args[1] ?? {}) as Record<string, unknown>
          const name = boundedText(f.name, 60).trim()
          const url = boundedText(f.url, 2000)
          const size = Number(f.size)
          if (
            !convId ||
            !name ||
            !/^https?:\/\//i.test(url) ||
            !Number.isFinite(size) ||
            !Number.isInteger(size) ||
            size < 0
          ) {
            reply(runtime, callId, false, undefined, 'invalid file desc')
            return
          }
          const row = await addConvFile(convId, { name, url, size })
          reply(runtime, callId, true, row)
          break
        }
        case 'conv.removeFile': {
          const fileId = positiveId(args[0])
          if (!fileId) {
            reply(runtime, callId, false, undefined, 'invalid file id')
            return
          }
          await removeConvFile(fileId)
          reply(runtime, callId, true)
          break
        }
        case 'conv.setAnnouncement': {
          const convId = positiveId(args[0])
          if (!convId) {
            reply(runtime, callId, false, undefined, 'invalid conversation id')
            return
          }
          await setAnnouncement(convId, boundedText(args[1], 8000))
          reply(runtime, callId, true)
          break
        }
        case 'conv.kick':
        case 'conv.transfer': {
          const convId = positiveId(args[0])
          const userId = positiveId(args[1])
          if (!convId || !userId) {
            reply(runtime, callId, false, undefined, 'invalid conversation id or user id')
            return
          }
          if (apiName === 'conv.kick') await kickMember(convId, userId)
          else await transferGroup(convId, userId)
          reply(runtime, callId, true)
          break
        }
        case 'conv.setAdmin': {
          const convId = positiveId(args[0])
          const userId = positiveId(args[1])
          if (!convId || !userId) {
            reply(runtime, callId, false, undefined, 'invalid conversation id or user id')
            return
          }
          await setGroupAdmin(convId, userId, args[2] === true)
          reply(runtime, callId, true)
          break
        }
        case 'conv.mute': {
          const convId = positiveId(args[0])
          const userId = positiveId(args[1])
          const minutes = Number(args[2])
          if (!convId || !userId || !Number.isFinite(minutes) || minutes < 0 || minutes > 60 * 24 * 30) {
            reply(runtime, callId, false, undefined, 'invalid mute arguments')
            return
          }
          const r = await muteMember(convId, userId, Math.trunc(minutes))
          reply(runtime, callId, true, { mutedUntil: r.mutedUntil ?? null })
          break
        }
        case 'conv.createInviteLink': {
          const convId = positiveId(args[0])
          if (!convId) {
            reply(runtime, callId, false, undefined, 'invalid conversation id')
            return
          }
          const raw = args[1]
          const expiresDays = raw === undefined ? 7 : Math.max(0, Math.min(365, Math.trunc(Number(raw) || 0)))
          const r = await createInviteLink(convId, expiresDays)
          reply(runtime, callId, true, { token: r.token, path: r.path, expiresAt: r.expiresAt ?? null })
          break
        }
        // ===== SDK v5：消息历史与写操作 =====
        case 'message.history': {
          const convId = positiveId(args[0])
          if (!convId) {
            reply(runtime, callId, false, undefined, 'invalid conversation id')
            return
          }
          const opts = (args[1] ?? {}) as Record<string, unknown>
          const limit = Math.max(1, Math.min(50, Math.trunc(Number(opts.limit ?? 30) || 30)))
          const beforeId = opts.beforeId === undefined ? undefined : positiveId(opts.beforeId)
          const afterId = opts.afterId === undefined ? undefined : positiveId(opts.afterId)
          if ((opts.beforeId !== undefined && !beforeId) || (opts.afterId !== undefined && !afterId)) {
            reply(runtime, callId, false, undefined, 'invalid cursor id')
            return
          }
          const page = afterId
            ? await listMessagesAfter(convId, afterId, limit)
            : await listMessages(convId, beforeId, limit)
          reply(runtime, callId, true, {
            hasMore: page.hasMore === true,
            messages: (page.messages ?? []).map((m) => ({
              id: m.id,
              senderId: m.senderId,
              msgType: m.msgType,
              content: m.isRecalled ? '' : m.content,
              createdAt: m.createdAt,
              recalled: m.isRecalled,
            })),
          })
          break
        }
        case 'message.delete': {
          const convId = positiveId(args[0])
          const messageId = positiveId(args[1])
          if (!convId || !messageId) {
            reply(runtime, callId, false, undefined, 'invalid conversation id or message id')
            return
          }
          await deleteOwnMessage(convId, messageId)
          reply(runtime, callId, true)
          break
        }
        case 'message.recall': {
          const messageId = positiveId(args[0])
          if (!messageId) {
            reply(runtime, callId, false, undefined, 'invalid message id')
            return
          }
          ctx.recallMessage(messageId)
          reply(runtime, callId, true)
          break
        }
        case 'message.edit': {
          const messageId = positiveId(args[0])
          const content = boundedText(args[1], 8000)
          if (!messageId || !content.trim()) {
            reply(runtime, callId, false, undefined, 'invalid message id or content')
            return
          }
          reply(runtime, callId, true, ctx.editMessage(messageId, content))
          break
        }
        case 'message.react': {
          const messageId = positiveId(args[0])
          const emoji = boundedText(args[1], 16)
          if (!messageId || !emoji) {
            reply(runtime, callId, false, undefined, 'invalid message id or emoji')
            return
          }
          ctx.toggleReaction(messageId, emoji)
          reply(runtime, callId, true)
          break
        }
        case 'message.favorite': {
          const messageId = positiveId(args[0])
          if (!messageId) {
            reply(runtime, callId, false, undefined, 'invalid message id')
            return
          }
          if (args[1] === false) await removeFavorite(messageId)
          else await addFavorite(messageId)
          reply(runtime, callId, true)
          break
        }
        case 'message.report': {
          const messageId = positiveId(args[0])
          if (!messageId) {
            reply(runtime, callId, false, undefined, 'invalid message id')
            return
          }
          await reportMessage(messageId, boundedText(args[1], 200))
          reply(runtime, callId, true)
          break
        }
        // ===== SDK v5：账号关系 =====
        case 'users.blockStatus': {
          const userId = positiveId(args[0])
          if (!userId) {
            reply(runtime, callId, false, undefined, 'invalid user id')
            return
          }
          const r = await blockStatus(userId)
          reply(runtime, callId, true, { blocked: r.blocked === true })
          break
        }
        case 'users.block':
        case 'users.unblock': {
          const userId = positiveId(args[0])
          if (!userId) {
            reply(runtime, callId, false, undefined, 'invalid user id')
            return
          }
          if (apiName === 'users.block') await blockUser(userId)
          else await unblockUser(userId)
          reply(runtime, callId, true)
          break
        }
        case 'file.upload': {
          const kind = String(args[0] ?? '')
          if (!UPLOAD_KINDS.includes(kind as (typeof UPLOAD_KINDS)[number])) {
            reply(runtime, callId, false, undefined, 'invalid upload kind')
            return
          }
          const dataUrl = String(args[1] ?? '')
          const match = /^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl)
          if (!match || dataUrl.length > 1.5 * 1024 * 1024) {
            reply(runtime, callId, false, undefined, 'invalid data url')
            return
          }
          let bytes: Uint8Array<ArrayBuffer>
          try {
            const binary = atob(match[2]!)
            bytes = new Uint8Array(new ArrayBuffer(binary.length))
            for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
          } catch {
            reply(runtime, callId, false, undefined, 'invalid base64 data')
            return
          }
          if (bytes.byteLength > 1024 * 1024) {
            reply(runtime, callId, false, undefined, 'file too large (max 1MB)')
            return
          }
          const filename = boundedText(args[2], 120) || 'file'
          const r = await uploadMedia(kind as (typeof UPLOAD_KINDS)[number], new Blob([bytes], { type: match[1]! }), filename)
          reply(runtime, callId, true, {
            url: String(r.url ?? ''),
            size: Number(r.size ?? bytes.byteLength),
            kind: String(r.kind ?? kind),
          })
          break
        }
        default:
          reply(runtime, callId, false, undefined, `unknown api: ${apiName}`)
      }
    } catch (e) {
      reply(runtime, callId, false, undefined, String((e as Error)?.message ?? e))
    }
  }

  // ----- 事件分发 -----

  function dispatchEvent(event: string, payload: unknown) {
    const required = EVENT_PERMISSION[event]
    for (const rt of runtimes.values()) {
      if (required && !rt.plugin.permissions.includes(required)) continue
      postToSandbox(rt, { __mc: 'event', event, payload })
    }
  }

  function handleBroadcastFrame(frame: { type: string; [key: string]: unknown }) {
    if (frame.type === 'message') dispatchEvent('message:new', frame)
    else if (frame.type === 'recall') dispatchEvent('message:recall', frame)
    else if (frame.type === 'presence') dispatchEvent('presence', frame)
  }

  /** 自定义消息类型渲染：向注册了该类型的插件请求 UI 描述（1.5s 超时回退默认渲染）。 */
  function requestRender(msgType: string, payload: unknown): Promise<PanelDesc | null> {
    for (const rt of runtimes.values()) {
      if (!rt.rendererTypes.has(msgType)) continue
      return new Promise((resolve) => {
        const callId = ++rt.renderSeq
        const timer = setTimeout(() => {
          rt.pendingRenders.delete(callId)
          resolve(null)
        }, 1500)
        rt.pendingRenders.set(callId, {
          resolve: (d) => {
            clearTimeout(timer)
            resolve(d)
          },
          reject: () => {
            clearTimeout(timer)
            resolve(null)
          },
        })
        postToSandbox(rt, { __mc: 'render', callId, msgType, payload })
      })
    }
    return Promise.resolve(null)
  }

  function hasRenderer(msgType: string): boolean {
    for (const rt of runtimes.values()) if (rt.rendererTypes.has(msgType)) return true
    return false
  }

  // ----- 生命周期 -----

  function mountRuntime(plugin: Plugin, code: string) {
    if (runtimes.has(plugin.id)) return
    const iframe = document.createElement('iframe')
    iframe.setAttribute('sandbox', 'allow-scripts')
    iframe.setAttribute('allow', 'autoplay')
    iframe.setAttribute('referrerpolicy', 'no-referrer')
    iframe.style.display = 'none'
    // eslint-disable-next-line prefer-const
    let runtime: Runtime
    const onMessage = (ev: MessageEvent) => handleSandboxMessage(runtime, ev)
    runtime = {
      plugin,
      iframe,
      token: uuid(),
      verified: true,
      verifyTimer: null,
      rendererTypes: new Set(),
      renderSeq: 0,
      pendingRenders: new Map(),
      onMessage,
      themeVars: new Map(),
    }
    iframe.addEventListener('load', () => handleFrameLoad(runtime))
    iframe.srcdoc = bootHtml(code, plugin.allowedHosts ?? [], runtime.token, window.location.origin)
    window.addEventListener('message', onMessage)
    document.body.appendChild(iframe)
    runtimes.set(plugin.id, runtime)
  }

  /** iframe 每次 load（含初始 srcdoc）都要重新确认当前文档身份（防自导航顶包）。 */
  function handleFrameLoad(runtime: Runtime) {
    runtime.verified = false
    if (runtime.verifyTimer) clearTimeout(runtime.verifyTimer)
    runtime.verifyTimer = setTimeout(() => {
      console.warn(`[plugin:${runtime.plugin.name}] 沙箱文档未通过身份校验（可能发生自导航），已卸载`)
      unmountRuntime(runtime.plugin.id)
    }, 1500)
    // ping 故意穿过「未验证不投递」闸门唤醒沙箱回 pong
    runtime.iframe.contentWindow?.postMessage({ __mc: 'ping' }, '*')
  }

  function unmountRuntime(pluginId: number) {
    const rt = runtimes.get(pluginId)
    if (!rt) return
    if (rt.verifyTimer) {
      clearTimeout(rt.verifyTimer)
      rt.verifyTimer = null
    }
    window.removeEventListener('message', rt.onMessage)
    for (const p of rt.pendingRenders.values()) p.reject(new Error('runtime unmounted'))
    rt.pendingRenders.clear()
    rt.iframe.remove()
    // 还原这个插件改过的主题变量
    for (const [key, original] of rt.themeVars) {
      if (original) document.documentElement.style.setProperty(key, original)
      else document.documentElement.style.removeProperty(key)
    }
    rt.themeVars.clear()
    runtimes.delete(pluginId)
    delete state.panels[pluginId]
    delete state.actions[pluginId]
    bump()
  }

  async function start() {
    if (state.started) return
    state.started = true
    bump()
    const active = await listActivePlugins().catch(() => [] as Plugin[])
    const failed: string[] = []
    const loaded = await Promise.all(
      active.map(async (p) => {
        try {
          const code = await pluginCode(p.id)
          if (!code) throw new Error('empty plugin code')
          return { p, code }
        } catch (e) {
          failed.push(p.name)
          console.warn(`[plugin:${p.name}] load failed:`, e)
          return null
        }
      }),
    )
    for (const row of loaded) {
      if (!row) continue
      mountRuntime(row.p, row.code)
    }
    if (failed.length) {
      ctx.toast(
        failed.length === 1
          ? `插件「${failed[0]}」加载失败，可在插件管理中重新启用`
          : `${failed.length} 个插件加载失败：${failed.join('、')}`,
        'warning',
      )
    }
  }

  function stop() {
    for (const id of runtimes.keys()) unmountRuntime(id)
    state.panels = {}
    state.started = false
    bump()
  }

  /** 用户启停插件后调用：卸载对应运行时或挂载新运行时。 */
  async function reloadPlugin(plugin: Plugin) {
    if (plugin.globalDisabled || !plugin.enabled) {
      unmountRuntime(plugin.id)
      return
    }
    let code = ''
    try {
      code = await pluginCode(plugin.id)
    } catch (e) {
      console.warn(`[plugin:${plugin.name}] reload failed:`, e)
    }
    if (!code) {
      ctx.toast(`插件「${plugin.name}」加载失败，请稍后重试`, 'error')
      return
    }
    unmountRuntime(plugin.id)
    mountRuntime(plugin, code)
  }

  /** 侧边栏 UI 动作回传（§8.2 button/input 的 action）。 */
  function panelAction(pluginId: number, action: string, value?: unknown) {
    const rt = runtimes.get(pluginId)
    if (!rt) return
    postToSandbox(rt, { __mc: 'event', event: 'ui:action', payload: { action, value } })
  }

  /** 所有插件注册的右键菜单动作。 */
  function pluginActions(): PluginMessageAction[] {
    const out: PluginMessageAction[] = []
    for (const [key, list] of Object.entries(state.actions)) {
      const pluginId = Number(key)
      const rt = runtimes.get(pluginId)
      if (!rt) continue
      for (const a of list) out.push({ pluginId, pluginName: rt.plugin.name, id: a.id, label: a.label })
    }
    return out
  }

  /** 触发某个插件的消息动作：只投递给该插件（无 message:read 时降级为元信息）。 */
  function runMessageAction(pluginId: number, actionId: string, message: unknown) {
    const rt = runtimes.get(pluginId)
    if (!rt || !rt.plugin.permissions.includes('ui:actions')) return
    const payload = rt.plugin.permissions.includes('message:read')
      ? { actionId, message }
      : { actionId, message: messageMeta(message) }
    postToSandbox(rt, { __mc: 'event', event: 'message:action', payload })
  }

  return {
    state,
    subscribe: (fn: () => void) => {
      listeners.add(fn)
      return () => {
        listeners.delete(fn)
      }
    },
    version: () => version,
    start,
    stop,
    reloadPlugin,
    handleBroadcastFrame,
    requestRender,
    hasRenderer,
    panelAction,
    pluginActions,
    runMessageAction,
    notifyConvOpen: (convId: number) => dispatchEvent('conv:open', { convId }),
  }
}

export type PluginHost = ReturnType<typeof createPluginHost>
