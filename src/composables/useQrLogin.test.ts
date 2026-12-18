import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  ApiError,
  qrStart,
  qrStatus,
  setToken,
  twofaEmailCode,
  twofaVerify,
} from '../core/network'
import { useQrLogin } from './useQrLogin'

vi.mock('qrcode', () => ({
  default: { toDataURL: vi.fn(() => Promise.resolve('data:image/png;base64,AA')) },
}))

vi.mock('../core/network', () => {
  class MockApiError extends Error {
    status: number
    constructor(message: string, status: number) {
      super(message)
      this.status = status
    }
  }
  return {
    ApiError: MockApiError,
    qrPayload: vi.fn((token: string) => `https://chat.example/app/qr/${token}`),
    qrStart: vi.fn(),
    qrStatus: vi.fn(),
    setToken: vi.fn(() => Promise.resolve()),
    twofaVerify: vi.fn(),
    twofaEmailCode: vi.fn(),
  }
})

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve()
}

function futureIso(seconds = 300): string {
  return new Date(Date.now() + seconds * 1000).toISOString()
}

describe('useQrLogin（bind 回传 + 2FA 状态机）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    vi.mocked(qrStart).mockReset()
    vi.mocked(qrStatus).mockReset()
    vi.mocked(setToken).mockClear()
    vi.mocked(twofaVerify).mockReset()
    vi.mocked(twofaEmailCode).mockReset()
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('轮询回传 start 返回的 bind；2FA confirmed 进入第二因子并提交验证码', async () => {
    vi.mocked(qrStart).mockResolvedValue({ token: 't1', expiresAt: futureIso(), bind: 'b1' })
    vi.mocked(qrStatus).mockResolvedValue({
      status: 'confirmed',
      twofa: true,
      ticket: 'tk',
      method: '' as unknown as 'app',
    })
    vi.mocked(twofaVerify).mockResolvedValue({ token: 'jwt-1', user: {} })
    const onLoggedIn = vi.fn()
    const flow = useQrLogin(onLoggedIn)

    await flow.start()
    expect(flow.state.value).toBe('ready')

    await vi.advanceTimersByTimeAsync(2500)
    await flush()
    expect(vi.mocked(qrStatus)).toHaveBeenCalledWith('t1', 'b1')
    expect(flow.state.value).toBe('twofa')
    // 空串 method 兜底为 app
    expect(flow.twofaMethod.value).toBe('app')

    flow.code.value = '123456'
    await flow.submitCode()
    expect(vi.mocked(twofaVerify)).toHaveBeenCalledWith('tk', '123456')
    expect(vi.mocked(setToken)).toHaveBeenCalledWith('jwt-1')
    expect(onLoggedIn).toHaveBeenCalledTimes(1)
  })

  it('验证码错误清空输入并保留第二因子；票据失效回到 expired 引导重新生成', async () => {
    vi.mocked(qrStart).mockResolvedValue({ token: 't1', expiresAt: futureIso(), bind: 'b1' })
    vi.mocked(qrStatus).mockResolvedValue({ status: 'confirmed', twofa: true, ticket: 'tk', method: 'app' })
    const flow = useQrLogin(() => undefined)
    await flow.start()
    await vi.advanceTimersByTimeAsync(2500)
    await flush()
    expect(flow.state.value).toBe('twofa')

    vi.mocked(twofaVerify).mockRejectedValue(new ApiError('验证码不正确或已过期', 400))
    flow.code.value = '000000'
    await flow.submitCode()
    expect(flow.submitError.value).toContain('验证码不正确')
    expect(flow.code.value).toBe('')
    expect(flow.state.value).toBe('twofa')
    expect(flow.submitting.value).toBe(false)

    vi.mocked(twofaVerify).mockRejectedValue(new ApiError('登录会话已失效，请重新登录', 400))
    flow.code.value = '111111'
    await flow.submitCode()
    expect(flow.state.value).toBe('expired')
    expect(flow.message.value).toContain('重新生成')
  })

  it('邮箱发码防重入：在途期间重复点击只发一次，成功后进入 60s 冷却', async () => {
    vi.mocked(qrStart).mockResolvedValue({ token: 't1', expiresAt: futureIso(), bind: 'b1' })
    vi.mocked(qrStatus).mockResolvedValue({ status: 'confirmed', twofa: true, ticket: 'tk', method: 'email' })
    let resolveCode: (v: { ok: boolean; cooldownSeconds: number }) => void = () => undefined
    vi.mocked(twofaEmailCode).mockImplementation(
      () => new Promise((resolve) => { resolveCode = resolve }),
    )
    const flow = useQrLogin(() => undefined)
    await flow.start()
    await vi.advanceTimersByTimeAsync(2500)
    await flush()
    expect(flow.twofaMethod.value).toBe('email')

    const first = flow.requestEmailCode()
    const second = flow.requestEmailCode()
    expect(flow.sendingEmail.value).toBe(true)
    expect(vi.mocked(twofaEmailCode)).toHaveBeenCalledTimes(1)

    resolveCode({ ok: true, cooldownSeconds: 60 })
    await Promise.all([first, second])
    expect(flow.sendingEmail.value).toBe(false)
    expect(flow.emailCooldown.value).toBe(60)

    await vi.advanceTimersByTimeAsync(1000)
    expect(flow.emailCooldown.value).toBe(59)
  })
})
