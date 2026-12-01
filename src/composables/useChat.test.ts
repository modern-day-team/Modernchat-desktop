import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { listMessages, type Message } from '../core/network'
import { useChat } from './useChat'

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
    markRead: vi.fn(() => Promise.resolve({ ok: true })),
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

describe('useChat', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    hoisted.ws = null
    vi.mocked(listMessages).mockReset()
    vi.mocked(listMessages).mockResolvedValue({ messages: [], hasMore: false })
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('typing 续期后不会被先前的过期定时器提前清除', async () => {
    const chat = useChat(() => undefined)
    await chat.openConversation(1)
    const ws = hoisted.ws!
    ws.onFrame!({ type: 'typing', userId: 2, convId: 1 })
    vi.advanceTimersByTime(1_000)
    ws.onFrame!({ type: 'typing', userId: 2, convId: 1 })

    // 第一帧的 3s 定时器已到期，但第二帧把它续到 4s，状态必须仍在
    vi.advanceTimersByTime(2_000)
    expect(chat.typingUntil.value[2]).toBeTypeOf('number')

    vi.advanceTimersByTime(1_000)
    expect(chat.typingUntil.value[2]).toBeUndefined()
  })

  it('快速切换会话时，先发起的旧请求不覆盖新会话消息', async () => {
    const chat = useChat(() => undefined)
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

    expect(chat.messages.value.map((m) => m.content)).toEqual(['B'])
  })
})