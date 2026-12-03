import { describe, expect, it } from 'vitest'

import {
  endedPresentation,
  formatDuration,
  isCallFrame,
  normalizeMediaType,
  safeParseJson,
  shouldHandleFrame,
  type CallState,
  type FrameFilterContext,
} from './callLogic'

// 通话信令帧过滤与呈现决策（与主仓库 web 端 logic.test.ts 同口径）。

const callerCtx = (over: Partial<FrameFilterContext> = {}): FrameFilterContext => ({
  callId: 'c-1',
  state: 'connecting' as CallState,
  isCaller: true,
  selfId: 1,
  hasPeerConnection: false,
  ...over,
})

describe('isCallFrame', () => {
  it('call.* 前缀识别，其它帧忽略', () => {
    expect(isCallFrame({ type: 'call.ice' })).toBe(true)
    expect(isCallFrame({ type: 'call.incoming' })).toBe(true)
    expect(isCallFrame({ type: 'message' })).toBe(false)
    expect(isCallFrame({ type: 'ping' })).toBe(false)
  })
})

describe('shouldHandleFrame', () => {
  it('callId 不匹配的帧一律不处理（防串话）', () => {
    expect(
      shouldHandleFrame({ type: 'call.answer', callId: 'other' }, callerCtx()),
    ).toBe(false)
  })

  it('incoming 只过滤自己的回环帧，空闲/占线都可进入（占线需回绝）', () => {
    const frame = { type: 'call.incoming', callId: 'c-new', fromUserId: 2 }
    expect(shouldHandleFrame(frame, callerCtx({ callId: '', state: 'idle' }))).toBe(true)
    expect(
      shouldHandleFrame({ ...frame, fromUserId: 1 }, callerCtx({ callId: '', state: 'idle' })),
    ).toBe(false)
  })

  it('accepted 只发给主叫；offer 只发给已接听的被叫', () => {
    expect(
      shouldHandleFrame({ type: 'call.accepted', callId: 'c-1' }, callerCtx()),
    ).toBe(true)
    expect(
      shouldHandleFrame(
        { type: 'call.accepted', callId: 'c-1' },
        callerCtx({ isCaller: false }),
      ),
    ).toBe(false)
    expect(
      shouldHandleFrame({ type: 'call.offer', callId: 'c-1', sdp: '{}' }, callerCtx({ isCaller: false, state: 'connecting', hasPeerConnection: true })),
    ).toBe(true)
    expect(
      shouldHandleFrame(
        { type: 'call.offer', callId: 'c-1', sdp: '{}' },
        callerCtx({ isCaller: false, state: 'incoming', hasPeerConnection: true }),
      ),
    ).toBe(false)
  })

  it('answer 只发给主叫且已建 PC；ice 需已建 PC', () => {
    expect(
      shouldHandleFrame({ type: 'call.answer', callId: 'c-1', sdp: '{}' }, callerCtx({ hasPeerConnection: true })),
    ).toBe(true)
    expect(
      shouldHandleFrame({ type: 'call.answer', callId: 'c-1', sdp: '{}' }, callerCtx()),
    ).toBe(false)
    expect(
      shouldHandleFrame({ type: 'call.ice', callId: 'c-1', candidate: '{}' }, callerCtx({ hasPeerConnection: true })),
    ).toBe(true)
  })

  it('ended / rejected / busy 无条件进入（需清理状态）', () => {
    expect(shouldHandleFrame({ type: 'call.ended', callId: 'c-1' }, callerCtx())).toBe(true)
    expect(shouldHandleFrame({ type: 'call.rejected', callId: 'c-1' }, callerCtx())).toBe(true)
    expect(shouldHandleFrame({ type: 'call.busy', callId: 'c-1' }, callerCtx())).toBe(true)
  })
})

describe('safeParseJson', () => {
  it('合法 JSON 解析，坏包返回 null', () => {
    expect(safeParseJson<{ a: number }>('{"a":1}')).toEqual({ a: 1 })
    expect(safeParseJson('not-json')).toBeNull()
    expect(safeParseJson(undefined)).toBeNull()
  })
})

describe('endedPresentation', () => {
  it('accepted-elsewhere 只给提示不进结束面板', () => {
    const p = endedPresentation('accepted-elsewhere')
    expect(p.panel).toBe(false)
    expect(p.toast).toContain('其他设备')
  })

  it('hangup / disconnect 进面板不弹错误', () => {
    expect(endedPresentation('hangup')).toEqual({ panel: true, toast: null })
    expect(endedPresentation('disconnect')).toEqual({ panel: true, toast: null })
  })

  it('其余原因面板 + 提示都给', () => {
    const p = endedPresentation('timeout')
    expect(p.panel).toBe(true)
    expect(p.toast).toContain('timeout')
  })
})

describe('formatDuration / normalizeMediaType', () => {
  it('秒转 mm:ss', () => {
    expect(formatDuration(0)).toBe('00:00')
    expect(formatDuration(75)).toBe('01:15')
  })

  it('未知 mediaType 归一为 audio', () => {
    expect(normalizeMediaType('video')).toBe('video')
    expect(normalizeMediaType('audio')).toBe('audio')
    expect(normalizeMediaType('weird')).toBe('audio')
    expect(normalizeMediaType(undefined)).toBe('audio')
  })
})
