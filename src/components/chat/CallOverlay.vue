<script setup lang="ts">
/**
 * 一对一音视频通话（WebRTC 信令 UI）。
 * 媒体端到端（RTCPeerConnection），服务端只中继 call.* 帧（后端需求规格 §3.3.1）。
 * 自包含 Teleport：父组件把 call.* 帧喂给 handleFrame()、把 startCall() 接到
 * 会话头部按钮，send prop 提供上行出口。
 */
import { computed, onBeforeUnmount, ref } from 'vue'

import { uuid } from '../../core/network/uuid'
import { callConfig } from '../../core/network'
import Avatar from './ChatAvatar.vue'
import {
  endedPresentation,
  formatDuration,
  normalizeMediaType,
  safeParseJson,
  shouldHandleFrame,
  type CallState,
  type IceServer,
  type MediaType,
} from './callLogic'

const props = defineProps<{
  /** 上行出口：返回 false 表示 WS 未连接 */
  send: (frame: Record<string, unknown>) => boolean
  /** 当前登录用户 id（用于判断来电是否自己发起） */
  selfId: number
}>()
const emit = defineEmits<{ error: [message: string] }>()

const state = ref<CallState>('idle')
const callId = ref('')
const peerId = ref(0)
const peerName = ref('')
const peerColor = ref('')
const mediaType = ref<MediaType>('video')
const isCaller = ref(false)
const localStream = ref<MediaStream | null>(null)
const localVideo = ref<HTMLVideoElement | null>(null)
const remoteVideo = ref<HTMLVideoElement | null>(null)
// 语音通话用隐藏 audio 元素播放远端声音（video 元素在语音模式下不渲染）
const remoteAudio = ref<HTMLAudioElement | null>(null)
const micOn = ref(true)
const camOn = ref(true)
const elapsed = ref(0)
const iceServers = ref<IceServer[]>([])
let pc: RTCPeerConnection | null = null
let elapsedTimer: ReturnType<typeof setInterval> | null = null
let incomingTimer: ReturnType<typeof setTimeout> | null = null
let connectingTimer: ReturnType<typeof setTimeout> | null = null
// 连接暂态中断的宽限计时器：disconnected 可能是 ICE 换路径 / 网络抖动
let disconnectTimer: ReturnType<typeof setTimeout> | null = null
// 防重入守卫：state 检查在 await 之前，快速双击会在 await 期间二次进入
let starting = false
let accepting = false
const pendingIce: RTCIceCandidateInit[] = []

const statusText = computed(() => {
  if (state.value === 'incoming') {
    return mediaType.value === 'video' ? '视频来电' : '语音来电'
  }
  if (state.value === 'connecting') return '连接中…'
  if (state.value === 'active') return `通话中 ${formatDuration(elapsed.value)}`
  return ''
})

const peerLabel = computed(() => peerName.value || `用户 ${peerId.value}`)

/** 返回是否发送成功；关键帧发送失败由调用方回滚状态（避免前后端状态分叉）。 */
function post(frame: Record<string, unknown>): boolean {
  const ok = props.send(frame)
  if (!ok) emit('error', '连接已断开，通话中止')
  return ok
}

async function loadIceConfig() {
  if (iceServers.value.length) return
  try {
    // /api/call/config 在鉴权组，必须走带 Bearer 的统一 REST 客户端
    const data = await callConfig()
    iceServers.value = data.iceServers ?? []
  } catch {
    // 失败时退回空配置：只有 host candidates，同网可用；跨网需部署 TURN，不阻断通话
  }
}

function createPC(): boolean {
  if (pc) return true
  if (typeof RTCPeerConnection === 'undefined') {
    emit('error', '当前环境不支持音视频通话')
    return false
  }
  pc = new RTCPeerConnection({ iceServers: iceServers.value })
  pc.onicecandidate = (e) => {
    if (e.candidate && state.value !== 'idle') {
      post({ type: 'call.ice', callId: callId.value, candidate: JSON.stringify(e.candidate) })
    }
  }
  pc.ontrack = (e) => {
    const stream = e.streams[0] ?? new MediaStream([e.track])
    if (e.track.kind === 'audio') {
      // 语音通话：远端音轨绑到隐藏 audio；视频通话时 video 元素自带声音，不重复绑定
      if (mediaType.value === 'audio' && remoteAudio.value) remoteAudio.value.srcObject = stream
      return
    }
    if (remoteVideo.value) remoteVideo.value.srcObject = stream
  }
  pc.onconnectionstatechange = () => {
    const st = pc?.connectionState
    // failed 是终态；closed 由本端 pc.close() 触发（cleanup 中），不在此处理；
    // disconnected 常是暂时性的（ICE 换路径、Wi-Fi 抖动），给 10s 宽限
    if (st === 'failed') {
      finish('error')
      return
    }
    if (st === 'disconnected') {
      if (!disconnectTimer) {
        disconnectTimer = setTimeout(() => {
          disconnectTimer = null
          if (pc?.connectionState === 'disconnected') finish('error')
        }, 10_000)
      }
      return
    }
    if (st === 'connected' && state.value === 'connecting') {
      if (disconnectTimer) { clearTimeout(disconnectTimer); disconnectTimer = null }
      if (connectingTimer) { clearTimeout(connectingTimer); connectingTimer = null }
      state.value = 'active'
      elapsed.value = 0
      elapsedTimer = setInterval(() => { elapsed.value += 1 }, 1000)
    } else if (st === 'connected') {
      // 通话中从 disconnected 恢复：撤销宽限
      if (disconnectTimer) { clearTimeout(disconnectTimer); disconnectTimer = null }
    }
  }
  return true
}

async function getMedia(): Promise<boolean> {
  try {
    localStream.value = await navigator.mediaDevices.getUserMedia({
      audio: true,
      video: mediaType.value === 'video',
    })
    if (localVideo.value) localVideo.value.srcObject = localStream.value
    for (const track of localStream.value.getTracks()) {
      pc?.addTrack(track, localStream.value)
    }
    return true
  } catch {
    emit('error', '麦克风/摄像头不可用或被拒绝')
    finish('error')
    return false
  }
}

async function flushPendingIce() {
  if (!pc || !pc.remoteDescription) return
  while (pendingIce.length) {
    try { await pc.addIceCandidate(pendingIce.shift()!) } catch { /* 过期 candidate 忽略 */ }
  }
}

function cleanup() {
  if (elapsedTimer) { clearInterval(elapsedTimer); elapsedTimer = null }
  if (incomingTimer) { clearTimeout(incomingTimer); incomingTimer = null }
  if (connectingTimer) { clearTimeout(connectingTimer); connectingTimer = null }
  if (disconnectTimer) { clearTimeout(disconnectTimer); disconnectTimer = null }
  localStream.value?.getTracks().forEach((track) => track.stop())
  localStream.value = null
  if (localVideo.value) localVideo.value.srcObject = null
  if (remoteVideo.value) remoteVideo.value.srcObject = null
  if (remoteAudio.value) remoteAudio.value.srcObject = null
  pc?.close()
  pc = null
  pendingIce.length = 0
  peerId.value = 0
  peerName.value = ''
  peerColor.value = ''
  isCaller.value = false
  micOn.value = true
  camOn.value = true
}

/** connecting 兜底：30s 未建立连接则自动结束（后端 accept 后会停 60s timer）。 */
function armConnectingTimer() {
  if (connectingTimer) clearTimeout(connectingTimer)
  connectingTimer = setTimeout(() => {
    if (state.value === 'connecting') finish('error')
  }, 30_000)
}

function finish(reason: string) {
  if (callId.value) post({ type: 'call.hangup', callId: callId.value })
  cleanup()
  state.value = 'ended'
  callId.value = ''
  // 让结束态短暂展示后回到 idle
  setTimeout(() => { if (state.value === 'ended') state.value = 'idle' }, 1800)
  if (reason && reason !== 'hangup') emit('error', reason === 'timeout' ? '对方未应答' : '通话异常结束')
}

/** 主叫发起通话（由会话头部「语音/视频通话」按钮调用）。 */
async function startCall(toUserId: number, type: MediaType = 'video', convId = 0) {
  if (state.value !== 'idle' || starting) return
  starting = true
  try {
    await loadIceConfig()
    callId.value = uuid()
    peerId.value = toUserId
    peerName.value = ''
    mediaType.value = type
    isCaller.value = true
    state.value = 'connecting'
    armConnectingTimer()
    const frame: Record<string, unknown> = {
      type: 'call.invite', callId: callId.value, toUserId, mediaType: type,
    }
    if (convId > 0) frame.convId = convId
    if (!post(frame)) { cleanup(); state.value = 'idle'; callId.value = '' }
  } finally {
    starting = false
  }
}

/** 被叫接听。 */
async function accept() {
  if (state.value !== 'incoming' || accepting) return
  accepting = true
  try {
    await loadIceConfig()
    if (!createPC() || !(await getMedia())) return
    state.value = 'connecting'
    armConnectingTimer()
    if (!post({ type: 'call.accept', callId: callId.value })) {
      cleanup()
      state.value = 'idle'
      callId.value = ''
    }
  } finally {
    accepting = false
  }
}

function reject() {
  if (state.value !== 'incoming') return
  post({ type: 'call.reject', callId: callId.value })
  cleanup()
  state.value = 'idle'
  callId.value = ''
}

function toggleMic() {
  micOn.value = !micOn.value
  localStream.value?.getAudioTracks().forEach((track) => { track.enabled = micOn.value })
}

function toggleCam() {
  camOn.value = !camOn.value
  localStream.value?.getVideoTracks().forEach((track) => { track.enabled = camOn.value })
}

/** 接收服务端下发的 call.* 帧（由 useChat 的帧旁路驱动）。 */
async function handleFrame(frame: { type: string; [key: string]: unknown }) {
  const shouldHandle = shouldHandleFrame(frame, {
    callId: callId.value,
    state: state.value,
    isCaller: isCaller.value,
    selfId: props.selfId,
    hasPeerConnection: !!pc,
  })
  if (!shouldHandle) return
  switch (frame.type) {
    case 'call.incoming': {
      if (state.value !== 'idle') {
        post({ type: 'call.reject', callId: frame.callId })
        return
      }
      callId.value = String(frame.callId ?? '')
      peerId.value = Number(frame.fromUserId ?? 0)
      peerName.value = String(frame.nickname ?? '')
      peerColor.value = String(frame.avatarColor ?? '')
      mediaType.value = normalizeMediaType(frame.mediaType as string | undefined)
      isCaller.value = false
      state.value = 'incoming'
      incomingTimer = setTimeout(() => finish('timeout'), 60_000)
      break
    }
    case 'call.busy':
      cleanup(); state.value = 'idle'; emit('error', '对方正忙')
      break
    case 'call.rejected':
      cleanup(); state.value = 'idle'; emit('error', '对方已拒绝')
      break
    case 'call.accepted': {
      if (incomingTimer) { clearTimeout(incomingTimer); incomingTimer = null }
      if (!createPC() || !(await getMedia())) break
      state.value = 'connecting'
      armConnectingTimer()
      const offer = await pc!.createOffer()
      await pc!.setLocalDescription(offer)
      // 目标设备由服务端按 callId 推导，不传 toSid
      if (!post({ type: 'call.offer', callId: callId.value, sdp: JSON.stringify(offer) })) finish('error')
      break
    }
    case 'call.offer': {
      // SDP 是对端经服务端原文转发的字符串：坏包结束通话，不让异常悬挂
      const remote = safeParseJson<RTCSessionDescriptionInit>(frame.sdp as string | undefined)
      if (!remote) { finish('error'); break }
      await pc!.setRemoteDescription(remote)
      await flushPendingIce()
      const answer = await pc!.createAnswer()
      await pc!.setLocalDescription(answer)
      if (!post({ type: 'call.answer', callId: callId.value, sdp: JSON.stringify(answer) })) finish('error')
      break
    }
    case 'call.answer': {
      const remote = safeParseJson<RTCSessionDescriptionInit>(frame.sdp as string | undefined)
      if (!remote) { finish('error'); break }
      await pc!.setRemoteDescription(remote)
      await flushPendingIce()
      break
    }
    case 'call.ice': {
      // 坏 candidate 只丢弃不挂断：丢个别 ICE 不影响已有连接
      const candidate = safeParseJson<RTCIceCandidateInit>(frame.candidate as string | undefined)
      if (!candidate) break
      if (pc!.remoteDescription) await pc!.addIceCandidate(candidate)
      else pendingIce.push(candidate)
      break
    }
    case 'call.ended': {
      cleanup()
      callId.value = ''
      // 挂断/断线也短暂展示「通话已结束」面板；accepted-elsewhere 只终止响铃
      const p = endedPresentation(frame.reason as string | undefined)
      if (p.panel) {
        state.value = 'ended'
        setTimeout(() => { if (state.value === 'ended') state.value = 'idle' }, 1800)
      } else {
        state.value = 'idle'
      }
      if (p.toast) emit('error', p.toast)
      break
    }
  }
}

function onWsDisconnect() {
  if (state.value === 'idle') return
  cleanup()
  state.value = 'idle'
  callId.value = ''
}

onBeforeUnmount(cleanup)
defineExpose({ handleFrame, startCall, onWsDisconnect })
</script>

<template>
  <Teleport to="body">
    <!-- 来电弹窗 -->
    <div v-if="state === 'incoming'" class="call-overlay" role="dialog" aria-modal="true">
      <div class="call-card">
        <div class="call-card__icon">{{ mediaType === 'video' ? '📹' : '📞' }}</div>
        <p class="call-card__label">{{ statusText }}</p>
        <h3 class="call-card__name">{{ peerLabel }}</h3>
        <div class="call-card__actions">
          <button type="button" class="call-btn is-danger" aria-label="拒绝" @click="reject">✕</button>
          <button type="button" class="call-btn is-success" aria-label="接听" @click="accept">
            {{ mediaType === 'video' ? '📹' : '📞' }}
          </button>
        </div>
      </div>
    </div>

    <!-- 通话中悬浮窗 -->
    <div v-else-if="state === 'connecting' || state === 'active'" class="call-float">
      <!-- 视频通话：远端 + 本地预览 -->
      <div v-if="mediaType === 'video'" class="call-float__videos">
        <video ref="remoteVideo" class="call-float__remote" autoplay playsinline />
        <video ref="localVideo" class="call-float__local" autoplay playsinline muted />
      </div>
      <!-- 语音通话：无视频画面，展示对方头像 + 状态 -->
      <div v-else class="call-float__voice">
        <Avatar :name="peerLabel" :color="peerColor" :size="64" />
        <span class="call-float__voice-label">语音通话</span>
      </div>
      <!-- 语音模式下播放远端声音 -->
      <audio v-if="mediaType === 'audio'" ref="remoteAudio" autoplay />
      <div class="call-float__bar">
        <span class="call-float__status">{{ statusText }}</span>
        <button type="button" class="call-btn is-ghost" :aria-label="micOn ? '关闭麦克风' : '开启麦克风'" @click="toggleMic">
          {{ micOn ? '🎙' : '🔇' }}
        </button>
        <button
          v-if="mediaType === 'video'"
          type="button"
          class="call-btn is-ghost"
          :aria-label="camOn ? '关闭摄像头' : '开启摄像头'"
          @click="toggleCam"
        >{{ camOn ? '📷' : '🚫' }}</button>
        <button type="button" class="call-btn is-danger" aria-label="挂断" @click="finish('hangup')">✕</button>
      </div>
    </div>

    <!-- 结束提示 -->
    <div v-else-if="state === 'ended'" class="call-toast" role="status">通话已结束</div>
  </Teleport>
</template>

<style scoped>
.call-overlay {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(0 0 0 / 55%);
  animation: call-fade var(--mc-dur-base) var(--mc-ease-out);
}

@keyframes call-fade {
  from {
    opacity: 0;
  }
}

@media (prefers-reduced-motion: reduce) {
  .call-overlay {
    animation: none;
  }
}

.call-card {
  width: min(340px, calc(100vw - 32px));
  padding: 28px 24px 24px;
  border-radius: var(--mc-radius-lg);
  background: var(--mc-bg-container);
  border: 1px solid var(--mc-hairline);
  text-align: center;
}

.call-card__icon {
  width: 64px;
  height: 64px;
  margin: 0 auto 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-brand);
  color: #fff;
  font-size: 28px;
  animation: call-ring 1.6s ease-in-out infinite;
}

@keyframes call-ring {
  0%,
  100% {
    transform: scale(1);
  }

  50% {
    transform: scale(1.06);
  }
}

@media (prefers-reduced-motion: reduce) {
  .call-card__icon {
    animation: none;
  }
}

.call-card__label {
  margin: 0 0 2px;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.call-card__name {
  margin: 0 0 18px;
  font-size: var(--mc-fs-title);
}

.call-card__actions {
  display: flex;
  justify-content: center;
  gap: 20px;
}

.call-btn {
  width: 48px;
  height: 48px;
  border: none;
  border-radius: var(--mc-radius-pill);
  color: #fff;
  font-size: 20px;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
}

.call-btn.is-danger {
  background: var(--mc-danger);
}

.call-btn.is-success {
  background: var(--mc-success);
}

.call-btn.is-ghost {
  width: 34px;
  height: 34px;
  font-size: 16px;
  background: rgb(255 255 255 / 14%);
}

.call-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.call-float {
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 100;
  width: 300px;
  border-radius: var(--mc-radius-lg);
  background: var(--mc-bg-raised);
  border: 1px solid var(--mc-hairline);
  box-shadow: 0 12px 40px rgb(0 0 0 / 35%);
  overflow: hidden;
}

.call-float__videos {
  position: relative;
  height: 200px;
  background: rgb(0 0 0 / 85%);
}

.call-float__remote {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.call-float__local {
  position: absolute;
  right: 8px;
  bottom: 8px;
  width: 84px;
  height: 60px;
  border-radius: var(--mc-radius-sm);
  object-fit: cover;
  background: rgb(0 0 0 / 40%);
}

.call-float__voice {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 24px 0 16px;
}

.call-float__voice-label {
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.call-float__bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-top: 1px solid var(--mc-hairline);
}

.call-float__status {
  flex: 1;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-muted);
  font-variant-numeric: tabular-nums;
}

.call-toast {
  position: fixed;
  top: 20px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 100;
  padding: 8px 18px;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-bg-raised);
  border: 1px solid var(--mc-hairline);
  box-shadow: 0 6px 20px rgb(0 0 0 / 25%);
  font-size: var(--mc-fs-body);
}
</style>
