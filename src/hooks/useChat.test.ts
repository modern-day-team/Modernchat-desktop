import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { bytesToBase64Url, decryptContent, encryptContent } from '../core/crypto/e2ee'
import { getE2eeConvKey, listMessages, listMessagesAfter, type Message } from '../core/network'
import { createChatStore } from './useChat'

// 复用现有 ws.test.ts 的 vitest 体系：node 环境 + 纯逻辑断言，不引入新的测试依赖。
type Frame = { type: string; [key: string]: unknown }
type WsLike = {
  onFrame: ((frame: Frame) => void) | null
  onKicked: ((reason: string) => void) | null
  onOpen: ((reconnected: boolean) => void) | null
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  send: ReturnType<typeof vi.fn>
}

const hoisted = vi.hoisted(() => ({ ws: null as WsLike | null }))

vi.mock('../core/network', () => {
  class MockWsClient {
    onFrame: ((frame: Frame) => void) | null = null
    onKicked: ((reason: string) => void) | null = null
    onOpen: ((reconnected: boolean) => void) | null = null
    connect = vi.fn()
    disconnect = vi.fn()
    send = vi.fn()

    constructor() {
      hoisted.ws = this as unknown as WsLike
    }
  }

  return {
    WsClient: MockWsClient,
    fetchMe: vi.fn(() => Promise.resolve({ id: 1 })),
    listConversations: vi.fn(() => Promise.resolve([])),
    listMessages: vi.fn(() => Promise.resolve({ messages: [], hasMore: false })),
    listMessagesAfter: vi.fn(() => Promise.resolve({ messages: [], hasMore: false })),
    listMembers: vi.fn(() => Promise.resolve([])),
    listFavorites: vi.fn(() => Promise.resolve([])),
    markRead: vi.fn(() => Promise.resolve({ ok: true })),
    getE2eeConvKey: vi.fn(() => Promise.resolve({ enabled: false })),
    addE2eeProtectedUrls: vi.fn(() => Promise.resolve({ ok: true })),
    listConvAgents: vi.fn(() => Promise.resolve([])),
  }
})

function makeMessage(id: number, content: string): Message {
  return {
    id,
    conversationId: 1,
    senderId: 2,
    msgType: 'text',
    content,
    createdAt: '2026-01-01T00:00:00Z',
  }
}

describe('useChat store', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    hoisted.ws = null
    vi.mocked(listMessages).mockReset()
    vi.mocked(listMessages).mockResolvedValue({ messages: [], hasMore: false })
    vi.mocked(listMessagesAfter).mockReset()
    vi.mocked(listMessagesAfter).mockResolvedValue({ messages: [], hasMore: false })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('typing 续期后不会被先前的过期定时器提前清除', async () => {
    const chat = createChatStore(() => undefined)
    await chat.openConversation(1)
    const ws = hoisted.ws!
    ws.onFrame!({ type: 'typing', userId: 2, convId: 1 })
    vi.advanceTimersByTime(1_000)
    ws.onFrame!({ type: 'typing', userId: 2, convId: 1 })

    // 第一帧的 3s 定时器已到期，但第二帧把它续到 4s，状态必须仍在
    vi.advanceTimersByTime(2_000)
    expect(chat.getSnapshot().typingUntil[2]).toBeTypeOf('number')

    vi.advanceTimersByTime(1_000)
    expect(chat.getSnapshot().typingUntil[2]).toBeUndefined()
  })

  it('快速切换会话时，先发起的旧请求不覆盖新会话消息', async () => {
    const chat = createChatStore(() => undefined)
    const resolvers: Record<number, (r: { messages: Message[]; hasMore: boolean }) => void> = {}
    vi.mocked(listMessages).mockImplementation(
      (id) => new Promise<{ messages: Message[]; hasMore: boolean }>((resolve) => {
        resolvers[id] = resolve
      }),
    )

    const first = chat.openConversation(1)
    const second = chat.openConversation(2)
    resolvers[2]!({ messages: [makeMessage(2, 'B')], hasMore: false })
    await second
    resolvers[1]!({ messages: [makeMessage(1, 'A')], hasMore: false })
    await first

    expect(chat.getSnapshot().messages.map((m) => m.content)).toEqual(['B'])
  })

  it('message 帧按 clientMsgId 替换乐观消息，未知 id 去重后追加', async () => {
    const chat = createChatStore(() => undefined)
    await chat.openConversation(1)
    const ws = hoisted.ws!

    ws.onFrame!({
      type: 'message',
      id: 10,
      convId: 1,
      from: { id: 2 },
      content: 'hi',
      msgType: 'text',
      createdAt: '2026-01-01T00:00:00Z',
    })
    expect(chat.getSnapshot().messages.map((m) => m.id)).toEqual([10])

    // 同 id 重复帧（服务端重放）不重复追加
    ws.onFrame!({
      type: 'message',
      id: 10,
      convId: 1,
      from: { id: 2 },
      content: 'hi',
      msgType: 'text',
      createdAt: '2026-01-01T00:00:00Z',
    })
    expect(chat.getSnapshot().messages).toHaveLength(1)
  })

  it('reaction 帧维护聚合计数（set 增 / remove 减，本人标记）', async () => {
    const chat = createChatStore(() => undefined)
    chat.start()
    // fetchMe 是异步落值：先冲刷微任务队列等 myId 就绪，再开始收帧
    for (let i = 0; i < 5; i++) await Promise.resolve()
    await chat.openConversation(1)
    const ws = hoisted.ws!
    ws.onFrame!({
      type: 'message',
      id: 10,
      convId: 1,
      from: { id: 2 },
      content: 'hi',
      msgType: 'text',
      createdAt: '2026-01-01T00:00:00Z',
    })

    ws.onFrame!({ type: 'reaction', messageId: 10, convId: 1, emoji: '👍', userId: 2, action: 'set' })
    expect(chat.getSnapshot().messages[0]?.reactions).toEqual([{ emoji: '👍', count: 1, mine: false }])

    // 本人把旧表情换成新表情：before 计数减、新计数加且 mine=true；计数归零的条目被移除
    ws.onFrame!({
      type: 'reaction',
      messageId: 10,
      convId: 1,
      emoji: '🎉',
      before: '👍',
      userId: 1,
      action: 'set',
    })
    expect(chat.getSnapshot().messages[0]?.reactions).toEqual([{ emoji: '🎉', count: 1, mine: true }])
  })

  it('发送成功才清草稿，发送失败保留原文供重试', async () => {
    const chat = createChatStore(() => undefined)
    await chat.openConversation(1)
    const ws = hoisted.ws!

    ws.send.mockReturnValue(true)
    chat.saveDraft(1, '你好')
    await chat.sendText('你好')
    expect(chat.draftOf(1)).toBe('')

    // 断线时 ws.send 返回 false：原文必须留在输入框里
    ws.send.mockReturnValue(false)
    chat.saveDraft(1, '重试内容')
    await chat.sendText('重试内容')
    expect(chat.draftOf(1)).toBe('重试内容')
  })

  it('E2EE 会话发送加密（乐观消息保留明文），草稿在发出后清空', async () => {
    // WebCrypto 需要真实事件循环
    vi.useRealTimers()
    const ck = new Uint8Array(32).map((_, i) => i + 7)
    const b64 = bytesToBase64Url(ck)
    vi.mocked(getE2eeConvKey).mockResolvedValue({ enabled: true, key: b64 })

    const chat = createChatStore(() => undefined)
    await chat.openConversation(1)
    const ws = hoisted.ws!
    ws.send.mockReturnValue(true)
    chat.saveDraft(1, '机密内容')
    await chat.sendText('机密内容')

    expect(ws.send).toHaveBeenCalledTimes(1)
    const frame = ws.send.mock.calls[0]?.[0] as Frame
    expect(String(frame.content).startsWith('enc1.')).toBe(true)
    expect(await decryptContent(String(frame.content), ck, 1, 'msg')).toBe('机密内容')
    // 本地乐观气泡显示明文
    expect(chat.getSnapshot().messages[0]?.content).toBe('机密内容')
    expect(chat.draftOf(1)).toBe('')
  })

  it('E2EE 会话加密失败（enabled 但无密钥）时不发明文且保留草稿', async () => {
    vi.useRealTimers()
    vi.mocked(getE2eeConvKey).mockResolvedValue({ enabled: true })
    const chat = createChatStore(() => undefined)
    await chat.openConversation(1)
    const ws = hoisted.ws!
    ws.send.mockReturnValue(true)
    chat.saveDraft(1, '不能泄露')
    await chat.sendText('不能泄露')

    expect(ws.send).not.toHaveBeenCalled()
    expect(chat.draftOf(1)).toBe('不能泄露')
    expect(chat.getSnapshot().lastError).toContain('加密失败')
  })

  it('E2EE 取钥瞬时失败（网络错误）时不降级明文发送', async () => {
    vi.useRealTimers()
    // 取钥接口失败不等于会话未开启 E2EE：必须按「加密失败」处理，而不是回退明文。
    vi.mocked(getE2eeConvKey).mockRejectedValue(new Error('network error'))
    const chat = createChatStore(() => undefined)
    await chat.openConversation(1)
    const ws = hoisted.ws!
    ws.send.mockReturnValue(true)
    chat.saveDraft(1, '不能泄露')
    await chat.sendText('不能泄露')

    expect(ws.send).not.toHaveBeenCalled()
    expect(chat.draftOf(1)).toBe('不能泄露')
    expect(chat.getSnapshot().lastError).toContain('加密失败')
  })

  it('E2EE 入站密文异步解密，e2ee_state 帧更新开关', async () => {
    vi.useRealTimers()
    const ck = new Uint8Array(32).map((_, i) => i + 3)
    const b64 = bytesToBase64Url(ck)
    vi.mocked(getE2eeConvKey).mockResolvedValue({ enabled: true, key: b64 })
    const chat = createChatStore(() => undefined)
    await chat.openConversation(1)
    const ws = hoisted.ws!
    const enc = await encryptContent('你好，加密世界', ck, 1, 'msg')
    ws.onFrame!({
      type: 'message',
      id: 21,
      convId: 1,
      from: { id: 2 },
      content: enc,
      msgType: 'text',
      createdAt: '2026-01-01T00:00:00Z',
    })
    const first = chat.getSnapshot().messages[0]
    expect(first?.decrypting).toBe(true)
    await new Promise((r) => setTimeout(r, 20))
    expect(chat.getSnapshot().messages[0]?.content).toBe('你好，加密世界')
    expect(chat.getSnapshot().messages[0]?.decrypting).toBe(false)

    ws.onFrame!({ type: 'e2ee_state', convId: 1, enabled: false, byUserId: 2 })
    // 关闭后明文发送不应再加密
    ws.send.mockReturnValue(true)
    await chat.sendText('明文消息')
    const calls = ws.send.mock.calls
    const frame = calls[calls.length - 1]?.[0] as Frame
    expect(frame.content).toBe('明文消息')
  })

  it('Agent 消息（from.kind=agent）保留 Agent 身份用于展示，不显示为用户 0', async () => {
    const chat = createChatStore(() => undefined)
    await chat.openConversation(1)
    const ws = hoisted.ws!
    ws.onFrame!({
      type: 'message',
      id: 31,
      convId: 1,
      from: { id: 0, kind: 'agent', agentId: 3, nickname: '小助手', avatarColor: '#0052D9' },
      content: '来自 Agent 的回复',
      msgType: 'text',
      createdAt: '2026-01-01T00:00:00Z',
    })
    const m = chat.getSnapshot().messages[0]
    expect(m?.senderKind).toBe('agent')
    expect(m?.senderAgentId).toBe(3)
    expect(m?.senderAgentName).toBe('小助手')
    expect(m?.senderAgentAvatarColor).toBe('#0052D9')
  })

  it('Agent 流式气泡：按 (runId, seq) 去重拼接 delta，最终 message 帧替换临时气泡', async () => {
    const chat = createChatStore(() => undefined)
    await chat.openConversation(1)
    const ws = hoisted.ws!

    ws.onFrame!({ type: 'agent_start', convId: 1, runId: 9, agentId: 3, clientMsgId: 'p-1', seq: 0, startedAt: '2026-01-01T00:00:00Z' })
    expect(chat.getSnapshot().messages).toHaveLength(1)
    const stream = chat.getSnapshot().messages[0]
    expect(stream?.senderKind).toBe('agent')
    expect(stream?.streaming).toBe(true)
    expect(stream?.clientMsgId).toBe('ar-9')

    ws.onFrame!({ type: 'agent_delta', convId: 1, runId: 9, seq: 1, text: '好的，' })
    ws.onFrame!({ type: 'agent_delta', convId: 1, runId: 9, seq: 1, text: '好的，' }) // 重放去重
    ws.onFrame!({ type: 'agent_delta', convId: 1, runId: 9, seq: 2, text: '这是总结。' })
    expect(chat.getSnapshot().messages[0]?.content).toBe('好的，这是总结。')

    // 最终 message 帧（clientMsgId 与服务端约定 ar-<runId>）替换临时气泡
    ws.onFrame!({
      type: 'message',
      id: 1026,
      convId: 1,
      from: { id: 0, kind: 'agent', agentId: 3, nickname: '小助手', avatarColor: '#0052D9' },
      content: '好的，这是总结。',
      msgType: 'text',
      clientMsgId: 'ar-9',
      createdAt: '2026-01-01T00:00:04Z',
    })
    expect(chat.getSnapshot().messages).toHaveLength(1)
    expect(chat.getSnapshot().messages[0]?.id).toBe(1026)
    expect(chat.getSnapshot().messages[0]?.streaming).toBeFalsy()
    expect(chat.getSnapshot().messages[0]?.senderAgentName).toBe('小助手')

    ws.onFrame!({ type: 'agent_end', convId: 1, runId: 9, messageId: 1026, seq: 3, endedAt: '2026-01-01T00:00:04Z' })
    expect(chat.getSnapshot().messages).toHaveLength(1)
  })

  it('Agent 审批卡片：tool_call 创建 pending，approve 发送 agent.approve，agent_approval 更新终态', async () => {
    const chat = createChatStore(() => undefined)
    await chat.openConversation(1)
    const ws = hoisted.ws!

    ws.onFrame!({
      type: 'agent_tool_call',
      convId: 1,
      runId: 9,
      approvalId: 12,
      tool: 'conv_send',
      risk: 'write',
      argsSummary: '提醒大家开会',
      seq: 6,
    })
    expect(chat.getSnapshot().activeApprovals).toHaveLength(1)
    expect(chat.getSnapshot().activeApprovals[0]?.status).toBe('pending')
    expect(chat.getSnapshot().activeApprovals[0]?.tool).toBe('conv_send')

    chat.approveAgent(1, 12, 'approve')
    expect(ws.send).toHaveBeenCalledWith({ type: 'agent.approve', convId: 1, approvalId: 12, decision: 'approve' })

    ws.onFrame!({ type: 'agent_approval', convId: 1, runId: 9, approvalId: 12, status: 'approved', seq: 7 })
    expect(chat.getSnapshot().activeApprovals[0]?.status).toBe('approved')

    // 新一轮工具调用 + 运行结束：未决审批自动取消
    ws.onFrame!({ type: 'agent_tool_call', convId: 1, runId: 10, approvalId: 13, tool: 'http', risk: 'external', argsSummary: '{}', seq: 1 })
    expect(chat.getSnapshot().activeApprovals.some((a) => a.approvalId === 13 && a.status === 'pending')).toBe(true)
    ws.onFrame!({ type: 'agent_end', convId: 1, runId: 10, messageId: 0, seq: 2, endedAt: '2026-01-01T00:00:05Z' })
    expect(chat.getSnapshot().activeApprovals.find((a) => a.approvalId === 13)?.status).toBe('canceled')
  })

  it('Agent invoke 级失败（无 runId）：按 clientMsgId 标记乐观消息失败并提示', async () => {
    const chat = createChatStore(() => undefined)
    await chat.openConversation(1)
    const ws = hoisted.ws!
    ws.send.mockReturnValue(true)
    await chat.sendText('触发 Agent')
    const optimistic = chat.getSnapshot().messages[0]
    expect(optimistic?.pending).toBe(true)

    ws.onFrame!({ type: 'agent_error', convId: 1, clientMsgId: optimistic?.clientMsgId, reason: '未配置 AI 服务' })
    expect(chat.getSnapshot().messages[0]?.failed).toBe(true)
    expect(chat.getSnapshot().messages[0]?.pending).toBe(false)
    expect(chat.getSnapshot().lastError).toBe('未配置 AI 服务')
  })
})
