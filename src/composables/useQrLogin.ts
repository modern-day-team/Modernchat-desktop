import { onBeforeUnmount, onMounted, ref } from 'vue'
import QRCode from 'qrcode'

import { qrPayload, qrStart, qrStatus, setToken } from '../core/network'

/** 扫码登录流程状态机：生成票据 → 渲染二维码 → 2.5s 轮询 → 一次性消费 → 落 token。 */
export function useQrLogin(onLoggedIn: () => void) {
  const qrImage = ref('')
  const state = ref<'loading' | 'ready' | 'expired' | 'error'>('loading')
  const message = ref('正在生成登录二维码…')
  const secondsLeft = ref(0)

  let ticket = ''
  let pollTimer: number | null = null
  let countdownTimer: number | null = null
  let disposed = false
  /** 每次 start 递增；异步返回后据此丢弃旧一轮（重复点「重新生成」）的结果。 */
  let runId = 0
  /** 正在轮询的那一轮 id（<=0 表示空闲），防止同一轮重叠请求，又不阻塞新一轮。 */
  let pollingRun = 0

  function stopTimers() {
    if (pollTimer) window.clearInterval(pollTimer)
    if (countdownTimer) window.clearInterval(countdownTimer)
    pollTimer = null
    countdownTimer = null
  }

  async function poll() {
    if (!ticket || disposed || pollingRun === runId) return
    const id = runId
    const current = ticket
    pollingRun = id
    try {
      const r = await qrStatus(current)
      if (disposed || id !== runId) return
      if (r.status === 'confirmed' && r.token) {
        stopTimers()
        await setToken(r.token)
        message.value = '登录成功'
        onLoggedIn()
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

  onMounted(start)
  onBeforeUnmount(() => {
    disposed = true
    stopTimers()
  })

  return { qrImage, state, message, secondsLeft, start }
}
