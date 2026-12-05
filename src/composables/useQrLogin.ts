import { onBeforeUnmount, onMounted, ref } from 'vue'
import QRCode from 'qrcode'

import {
  ApiError,
  qrPayload,
  qrStart,
  qrStatus,
  setToken,
  twofaEmailCode,
  twofaVerify,
  type TwofaMethod,
} from '../core/network'

/** 扫码登录流程状态机：生成票据 → 渲染二维码 → 2.5s 轮询 → 一次性消费 → 落 token。
 *  账号开启 2FA 时 confirmed 只下发第二因子票据（`twofa:true` + `method`），
 *  需再经 /auth/2fa/verify 换登录态（主仓库 2026-12 起登录链路强制 2FA）。 */
export function useQrLogin(onLoggedIn: () => void) {
  const qrImage = ref('')
  const state = ref<'loading' | 'ready' | 'twofa' | 'expired' | 'error'>('loading')
  const message = ref('正在生成登录二维码…')
  const secondsLeft = ref(0)

  // ---- 第二因子 ----
  const code = ref('')
  const twofaMethod = ref<TwofaMethod | ''>('')
  const submitting = ref(false)
  const submitError = ref('')
  /** 邮箱方式发码冷却（秒），0 表示可发送 */
  const emailCooldown = ref(0)

  let ticket = ''
  let twofaTicket = ''
  let pollTimer: number | null = null
  let countdownTimer: number | null = null
  let cooldownTimer: number | null = null
  let disposed = false
  /** 每次 start 递增；异步返回后据此丢弃旧一轮（重复点「重新生成」）的结果。 */
  let runId = 0
  /** 正在轮询的那一轮 id（<=0 表示空闲），防止同一轮重叠请求，又不阻塞新一轮。 */
  let pollingRun = 0

  function stopTimers() {
    if (pollTimer) window.clearInterval(pollTimer)
    if (countdownTimer) window.clearInterval(countdownTimer)
    if (cooldownTimer) window.clearInterval(cooldownTimer)
    pollTimer = null
    countdownTimer = null
    cooldownTimer = null
  }

  function resetTwofa() {
    twofaTicket = ''
    twofaMethod.value = ''
    code.value = ''
    submitting.value = false
    submitError.value = ''
    emailCooldown.value = 0
    if (cooldownTimer) window.clearInterval(cooldownTimer)
    cooldownTimer = null
  }

  function enterTwofa(t: string, method: TwofaMethod) {
    stopTimers()
    twofaMethod.value = method
    twofaTicket = t
    state.value = 'twofa'
    message.value =
      method === 'email'
        ? '账号已开启两步验证，请输入邮箱验证码（可点下方发送）'
        : '账号已开启两步验证，请输入验证器 6 位验证码或恢复码'
  }

  async function poll() {
    if (!ticket || disposed || pollingRun === runId) return
    const id = runId
    const current = ticket
    pollingRun = id
    try {
      const r = await qrStatus(current)
      if (disposed || id !== runId) return
      if (r.status === 'confirmed') {
        if (r.token) {
          stopTimers()
          await setToken(r.token)
          message.value = '登录成功'
          onLoggedIn()
          return
        }
        if (r.twofa && r.ticket) {
          // 二维码票据已被服务端作废，后续轮询只会拿到 expired，必须停掉
          ticket = ''
          enterTwofa(r.ticket, r.method ?? 'app')
          return
        }
        return
      }
      if (r.status === 'expired') {
        stopTimers()
        state.value = 'expired'
        message.value = '二维码已过期，请重新生成'
      }
    } catch {
      // 网络抖动不打断轮询，下一次自然重试
    } finally {
      if (pollingRun === id) pollingRun = 0
    }
  }

  async function start() {
    stopTimers()
    resetTwofa()
    const id = ++runId
    state.value = 'loading'
    message.value = '正在生成登录二维码…'
    try {
      const r = await qrStart()
      if (disposed || id !== runId) return
      ticket = r.token
      const image = await QRCode.toDataURL(qrPayload(ticket), {
        width: 220,
        margin: 1,
        color: { dark: '#1a1a1a', light: '#ffffff' },
      })
      if (disposed || id !== runId) return
      qrImage.value = image
      state.value = 'ready'
      message.value = '请用手机端扫描二维码并确认登录'
      secondsLeft.value = Math.max(0, Math.ceil((new Date(r.expiresAt).getTime() - Date.now()) / 1000))
      countdownTimer = window.setInterval(() => {
        secondsLeft.value = Math.max(0, secondsLeft.value - 1)
      }, 1000)
      pollTimer = window.setInterval(poll, 2500)
    } catch {
      if (disposed || id !== runId) return
      state.value = 'error'
      message.value = '无法连接主仓库，请检查服务地址'
    }
  }

  /** 校验第二因子并落 token。错误文案直接取服务端中文（票据失效 / 验证码不正确 / 次数用尽）。 */
  async function submitCode() {
    const value = code.value.trim()
    if (!value || submitting.value || !twofaTicket) return
    submitting.value = true
    submitError.value = ''
    try {
      const r = await twofaVerify(twofaTicket, value)
      await setToken(r.token)
      message.value = '登录成功'
      onLoggedIn()
    } catch (err) {
      submitError.value = err instanceof ApiError ? err.message : '验证失败，请重试'
      // 验证码一次性：失败后清空，避免把旧码再提交一次白扣次数
      code.value = ''
    } finally {
      submitting.value = false
    }
  }

  /** 邮箱方式补发验证码（60s 冷却，冷却期内服务端仍返回剩余秒数）。 */
  async function requestEmailCode() {
    if (!twofaTicket || emailCooldown.value > 0) return
    submitError.value = ''
    try {
      const r = await twofaEmailCode(twofaTicket)
      emailCooldown.value = r.cooldownSeconds ?? 60
      if (cooldownTimer) window.clearInterval(cooldownTimer)
      cooldownTimer = window.setInterval(() => {
        emailCooldown.value = Math.max(0, emailCooldown.value - 1)
        if (emailCooldown.value === 0) {
          window.clearInterval(cooldownTimer as number)
          cooldownTimer = null
        }
      }, 1000)
    } catch (err) {
      submitError.value = err instanceof ApiError ? err.message : '验证码发送失败，请重试'
    }
  }

  onMounted(start)
  onBeforeUnmount(() => {
    disposed = true
    stopTimers()
  })

  return {
    qrImage,
    state,
    message,
    secondsLeft,
    start,
    code,
    twofaMethod,
    submitting,
    submitError,
    emailCooldown,
    submitCode,
    requestEmailCode,
  }
}
