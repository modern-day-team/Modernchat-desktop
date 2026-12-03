<script setup lang="ts">
import { computed, ref, watch } from 'vue'

import { compressImage, VoiceRecorder } from '../../composables/media'
import {
  type Conversation,
  type ConversationMember,
  type Message,
} from '../../core/network'
import { previewOf } from '../../composables/useChat'

const props = defineProps<{
  conv: Conversation | null
  members: ConversationMember[]
  replyTarget: Message | null
  myId: number
  draft: string
  uploading: boolean
  error: string
}>()

const emit = defineEmits<{
  (e: 'send', text: string, mentionIds: number[]): void
  (e: 'media', msgType: 'image' | 'audio', blob: Blob, filename: string): void
  (e: 'typing'): void
  (e: 'update:draft', text: string): void
  (e: 'clear-reply'): void
  (e: 'error', message: string): void
}>()

const imageInput = ref<HTMLInputElement | null>(null)
const recording = ref(false)
const recSeconds = ref(0)
const recorder = new VoiceRecorder()
let recTimer: number | undefined

const text = computed({
  get: () => props.draft,
  set: (v: string) => emit('update:draft', v),
})

// ---- @ 提及（仅群聊）----
const mentionPopup = ref(false)
const mentionKw = ref('')
/** 已选中的成员 id（发送时随帧带上，正文被删的自动剔除） */
const mentionIds = ref<number[]>([])
const mentionStart = ref(-1)

const mentionCandidates = computed(() =>
  props.members.filter((m) => {
    if (m.userId === props.myId) return false
    if (!mentionKw.value) return true
    return m.user.nickname.toLowerCase().includes(mentionKw.value.toLowerCase())
  }),
)

function onInput() {
  emit('typing')
  if (props.conv?.type !== 2) return
  // 光标前最近的 @：以 @ 起始位置到光标的内容作为过滤词
  const el = document.activeElement as HTMLTextAreaElement | null
  if (!el) return
  const upto = text.value.slice(0, el.selectionStart ?? text.value.length)
  const at = upto.lastIndexOf('@')
  if (at >= 0 && !/\s/.test(upto.slice(at + 1))) {
    mentionStart.value = at
    mentionKw.value = upto.slice(at + 1)
    mentionPopup.value = true
  } else {
    mentionPopup.value = false
  }
}

function pickMention(m: ConversationMember) {
  const el = document.activeElement as HTMLTextAreaElement | null
  const cursor = el?.selectionStart ?? text.value.length
  const name = `${m.user.nickname} `
  const next = text.value.slice(0, mentionStart.value) + '@' + name + text.value.slice(cursor)
  text.value = next
  if (!mentionIds.value.includes(m.userId)) mentionIds.value = [...mentionIds.value, m.userId]
  mentionPopup.value = false
  mentionKw.value = ''
}

// ---- 发送 ----
function send() {
  const content = text.value.trim()
  if (!content || !props.conv) return
  // 只保留正文里仍存在的 @
  const active = mentionIds.value.filter((id) => {
    const m = props.members.find((x) => x.userId === id)
    return m && content.includes(`@${m.user.nickname}`)
  })
  emit('send', content, active)
  mentionIds.value = []
  mentionPopup.value = false
}

// ---- 图片 ----
function pickImage() {
  imageInput.value?.click()
}

async function onImageChange(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file || !props.conv) return
  if (!file.type.startsWith('image/')) {
    emit('error', '请选择图片文件')
    return
  }
  try {
    const { blob, name } = await compressImage(file)
    emit('media', 'image', blob, name)
  } catch {
    emit('error', '图片处理失败')
  }
}

// ---- 语音 ----
async function toggleRecord() {
  if (recording.value) {
    window.clearInterval(recTimer)
    recording.value = false
    const blob = await recorder.stop()
    if (!blob) {
      emit('error', '录音时间太短')
      return
    }
    emit('media', 'audio', blob, 'voice.webm')
    return
  }
  if (!props.conv) return
  const ok = await recorder.start()
  if (!ok) {
    emit('error', '当前环境不支持录音或麦克风被拒绝')
    return
  }
  recording.value = true
  recSeconds.value = 0
  recTimer = window.setInterval(() => {
    recSeconds.value += 1
    if (recSeconds.value >= 60) void toggleRecord()
  }, 1000)
}

// 切会话时取消录音与提及状态
watch(
  () => props.conv?.id,
  () => {
    if (recording.value) {
      window.clearInterval(recTimer)
      recording.value = false
      recorder.cancel()
    }
    mentionPopup.value = false
    mentionIds.value = []
  },
)

const replyPreview = computed(() => {
  const r = props.replyTarget
  if (!r) return ''
  if (r.isRecalled) return '原消息已撤回'
  return r.msgType === 'text' ? r.content : previewOf(r.msgType, r.content)
})
</script>

<template>
  <div class="composer">
    <div v-if="replyTarget" class="composer__reply">
      <span>引用 {{ replyTarget.senderId === myId ? '我' : '' }}：{{ replyPreview }}</span>
      <button type="button" @click="emit('clear-reply')">取消</button>
    </div>
    <p v-if="error" class="composer__error">{{ error }}</p>

    <!-- @ 候选浮层 -->
    <div v-if="mentionPopup && mentionCandidates.length" class="composer__mentions">
      <button
        v-for="m in mentionCandidates.slice(0, 8)"
        :key="m.userId"
        type="button"
        @mousedown.prevent="pickMention(m)"
      >
        @{{ m.user.nickname }}
        <span v-if="m.role !== 'member'" class="composer__role">{{ m.role === 'owner' ? '群主' : '管理员' }}</span>
      </button>
    </div>

    <div class="composer__row">
      <button type="button" class="composer__tool" title="发送图片" :disabled="uploading" @click="pickImage">🖼</button>
      <button
        type="button"
        class="composer__tool"
        :class="{ 'is-recording': recording }"
        :title="recording ? `停止录音（${recSeconds}s）` : '语音消息'"
        :disabled="uploading"
        @click="toggleRecord"
      >🎙</button>
      <textarea
        v-model="text"
        class="composer__input"
        rows="1"
        placeholder="输入消息…（群聊输入 @ 提及成员）"
        @input="onInput"
        @keydown.enter.exact.prevent="send"
        @blur="mentionPopup = false"
      />
      <button
        type="button"
        class="composer__send"
        :disabled="!text.trim() || uploading"
        @click="send"
      >发送</button>
    </div>
    <input ref="imageInput" type="file" accept="image/*" hidden @change="onImageChange" />
  </div>
</template>

<style scoped>
.composer {
  position: relative;
  border-top: 1px solid var(--mc-hairline);
  background: var(--mc-bg-container);
}

.composer__row {
  display: flex;
  align-items: flex-end;
  gap: 8px;
  padding: 10px 16px 12px;
}

.composer__tool {
  width: 30px;
  height: 30px;
  border: none;
  border-radius: var(--mc-radius-sm);
  background: none;
  color: var(--mc-text-muted);
  cursor: pointer;
  font-size: var(--mc-fs-emphasis);
  line-height: 1;
}

.composer__tool:hover:not(:disabled) {
  background: var(--mc-bg-raised);
}

.composer__tool:disabled {
  opacity: 0.4;
  cursor: default;
}

.composer__tool.is-recording {
  color: var(--mc-danger);
  animation: pulse 1.2s infinite;
}

@keyframes pulse {
  50% {
    opacity: 0.45;
  }
}

@media (prefers-reduced-motion: reduce) {
  .composer__tool.is-recording {
    animation: none;
  }
}

.composer__input {
  flex: 1;
  min-height: 34px;
  max-height: 120px;
  padding: 8px 10px;
  border: 1px solid var(--mc-hairline);
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-page);
  color: var(--mc-text);
  font: inherit;
  font-size: var(--mc-fs-body);
  resize: none;
}

.composer__send {
  padding: 8px 16px;
  border: none;
  border-radius: var(--mc-radius-sm);
  background: var(--mc-brand);
  color: #fff;
  cursor: pointer;
  font-size: var(--mc-fs-body);
}

.composer__send:disabled {
  opacity: 0.5;
  cursor: default;
}

.composer__reply {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin: 10px 16px 0;
  padding: 6px 10px;
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-raised);
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-muted);
}

.composer__reply button {
  border: none;
  background: none;
  color: var(--mc-link);
  cursor: pointer;
  font-size: var(--mc-fs-sm);
}

.composer__error {
  margin: 8px 16px 0;
  font-size: var(--mc-fs-sm);
  color: var(--mc-danger);
}

.composer__mentions {
  position: absolute;
  bottom: calc(100% - 4px);
  left: 16px;
  z-index: 30;
  display: flex;
  flex-direction: column;
  min-width: 180px;
  padding: 4px;
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-raised);
  box-shadow: 0 -6px 20px rgb(0 0 0 / 25%);
}

.composer__mentions button {
  padding: 6px 10px;
  border: none;
  background: none;
  color: var(--mc-text);
  font-size: var(--mc-fs-sm);
  text-align: left;
  cursor: pointer;
}

.composer__mentions button:hover {
  background: var(--mc-bg-page);
  color: var(--mc-brand);
}

.composer__role {
  margin-left: 6px;
  font-size: var(--mc-fs-caption);
  color: var(--mc-text-faint);
}
</style>
