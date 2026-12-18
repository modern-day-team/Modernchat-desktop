<script setup lang="ts">
import { computed, ref } from 'vue'

import { useAttachment } from '../../composables/useAttachment'
import { isEncrypted } from '../../core/crypto/e2ee'
import { isUploadPath, type Message } from '../../core/network'
import type { PanelDesc } from '../../core/plugin/types'
import Avatar from './ChatAvatar.vue'
import DeclarativeNode from '../plugin/DeclarativeNode.vue'

const props = defineProps<{
  message: Message
  mine: boolean
  /** 会话类型：1=单聊（显示送达状态） 2=群聊（显示昵称） */
  convType: number
  /** 发送者展示名（群聊用） */
  senderName: string
  /** @ 提及里是否有我 */
  mentionsMe: boolean
  /** 是否已收藏（菜单态） */
  favorited: boolean
  /** 插件自定义渲染描述（非 null 时替代默认媒体/文本渲染） */
  customPanel?: PanelDesc | null
}>()

const emit = defineEmits<{
  (e: 'quote'): void
  (e: 'edit'): void
  (e: 'recall'): void
  (e: 'favorite'): void
  (e: 'forward'): void
  (e: 'react', emoji: string): void
  (e: 'resend'): void
  (e: 'preview'): void
}>()

const QUICK_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🎉']
const menuOpen = ref(false)
const emojiOpen = ref(false)

const isRecalled = computed(() => props.message.isRecalled)
const isMedia = computed(() => ['image', 'sticker'].includes(props.message.msgType))
const isAudio = computed(() => props.message.msgType === 'audio')
const isVideo = computed(() => props.message.msgType === 'video')
const isFile = computed(() => props.message.msgType === 'file')

const { src: attachSrc } = useAttachment(() => props.message.content)

/** 文件名：从 /uploads/ 路径尾段取。 */
const fileName = computed(() => {
  const p = props.message.content.split('/').pop() ?? ''
  return decodeURIComponent(p) || '文件'
})

/** 引用块展示文案：媒体类型给占位；E2EE 密文未解密时同样只显示占位，绝不露出 enc1. 串。 */
const replyPreview = computed(() => {
  const r = props.message.replyTo
  if (!r) return ''
  if (r.isRecalled) return '原消息已撤回'
  if (isEncrypted(r.content)) return '[加密消息]'
  const placeholders: Record<string, string> = {
    image: '[图片]',
    audio: '[语音]',
    video: '[视频]',
    sticker: '[表情]',
    file: '[文件]',
    chatcard: '[聊天记录]',
  }
  return placeholders[r.msgType] ?? r.content
})

function copyText() {
  const text = props.message.content
  if (isUploadPath(text) || props.message.msgType !== 'text') return
  void navigator.clipboard.writeText(text).catch(() => undefined)
  menuOpen.value = false
}

function onMenu(action: string) {
  menuOpen.value = false
  if (action === 'quote') emit('quote')
  else if (action === 'edit') emit('edit')
  else if (action === 'recall') emit('recall')
  else if (action === 'favorite') emit('favorite')
  else if (action === 'forward') emit('forward')
}

/** 下载文件消息：blob 下载（mcattach/blob 均可 fetch）。 */
async function downloadFile() {
  const url = attachSrc.value
  if (!url) return
  try {
    const res = await fetch(url)
    const blob = await res.blob()
    const objUrl = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = objUrl
    a.download = fileName.value
    a.click()
    URL.revokeObjectURL(objUrl)
  } catch {
    // 下载失败静默（消息内容仍在，可重试）
  }
}
</script>

<template>
  <div class="msg" :class="{ 'is-mine': mine }">
    <Avatar v-if="!mine && (convType === 2 || message.senderKind === 'agent')" :name="senderName" :size="28" />
    <div class="msg__stack">
      <span v-if="!mine && (convType === 2 || message.senderKind === 'agent')" class="msg__sender">{{ senderName }}</span>
      <div
        class="msg__bubble"
        :class="{
          'is-pending': message.pending,
          'is-failed': message.failed,
          'is-mention': mentionsMe && !mine,
          'is-media': isMedia || isAudio || isVideo,
        }"
        @click="menuOpen = !menuOpen"
      >
        <!-- 引用块 -->
        <span v-if="message.replyTo && !isRecalled" class="msg__quote">
          {{ message.replyTo.senderNickname }}：{{ replyPreview }}
        </span>
        <!-- 转发标记 -->
        <span v-if="message.forwarded && !isRecalled" class="msg__flag">转发</span>

        <!-- 撤回态 -->
        <span v-if="isRecalled" class="msg__recalled">消息已撤回</span>

        <!-- E2EE 密文解密中 / 解密失败：不把密文当文本或媒体地址 -->
        <span v-else-if="message.decryptFailed" class="msg__text">[无法解密的加密消息]</span>
        <span v-else-if="message.decrypting" class="msg__text msg__decrypting">正在解密…</span>

        <!-- 插件自定义渲染（描述式 UI 白名单卡片） -->
        <span v-else-if="customPanel" class="msg__custom">
          <DeclarativeNode
            v-for="(node, i) in customPanel.body"
            :key="i"
            :node="node"
          />
        </span>
        <!-- 图片 / 表情 -->
        <img
          v-else-if="isMedia && attachSrc"
          class="msg__img"
          :class="{ 'is-sticker': message.msgType === 'sticker' }"
          :src="attachSrc"
          alt="图片"
          @click.stop="message.msgType === 'image' && emit('preview')"
        />
        <!-- 语音 -->
        <audio v-else-if="isAudio && attachSrc" :src="attachSrc" controls preload="metadata" @click.stop />
        <!-- 视频 -->
        <video
          v-else-if="isVideo && attachSrc"
          :src="attachSrc"
          controls
          preload="metadata"
          @click.stop
        />
        <!-- 文件 -->
        <button v-else-if="isFile" type="button" class="msg__file" @click.stop="downloadFile">
          <span class="msg__file-name">{{ fileName }}</span>
          <span class="msg__file-hint">点击下载</span>
        </button>
        <!-- 文本 -->
        <span v-else class="msg__text">{{ message.content || (message.streaming ? '正在生成…' : '') }}</span>

        <span v-if="message.editedAt && !isRecalled" class="msg__edited">已编辑</span>
        <span v-if="message.streaming" class="msg__state">生成中…</span>
        <span v-else-if="message.pending" class="msg__state">发送中…</span>
        <button v-else-if="message.failed" type="button" class="msg__state is-failed" @click.stop="emit('resend')">
          发送失败，点击重发
        </button>
        <span v-else-if="mine && convType === 1 && message.deliveredAt" class="msg__state">已送达</span>
      </div>

      <!-- 表情回应行 -->
      <div v-if="message.reactions?.length" class="msg__reactions">
        <button
          v-for="r in message.reactions"
          :key="r.emoji"
          type="button"
          class="msg__reaction"
          :class="{ 'is-mine': r.mine }"
          @click.stop="emit('react', r.emoji)"
        >
          {{ r.emoji }} <span class="num">{{ r.count }}</span>
        </button>
      </div>

      <!-- 操作菜单 -->
      <div v-if="menuOpen && !isRecalled && !message.streaming" class="msg__menu" @mouseleave="menuOpen = false">
        <button type="button" @click="onMenu('quote')">引用</button>
        <button
          v-if="message.msgType === 'text' && !isUploadPath(message.content)"
          type="button"
          @click="copyText()"
        >
          复制
        </button>
        <button type="button" @click="onMenu('favorite')">{{ favorited ? '取消收藏' : '收藏' }}</button>
        <button type="button" @click="onMenu('forward')">转发</button>
        <button type="button" @click.stop="emojiOpen = !emojiOpen">回应</button>
        <template v-if="mine">
          <button v-if="message.msgType === 'text'" type="button" @click="onMenu('edit')">编辑</button>
          <button type="button" @click="onMenu('recall')">撤回</button>
        </template>
      </div>
      <div v-if="emojiOpen" class="msg__menu msg__emojis" @mouseleave="emojiOpen = false">
        <button v-for="e in QUICK_EMOJIS" :key="e" type="button" @click.stop="emit('react', e); emojiOpen = false">
          {{ e }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.msg {
  display: flex;
  gap: 8px;
  max-width: 72%;
  align-self: flex-start;
}

.msg.is-mine {
  align-self: flex-end;
  flex-direction: row-reverse;
}

.msg__stack {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 2px;
  min-width: 0;
}

.msg.is-mine .msg__stack {
  align-items: flex-end;
}

.msg__sender {
  font-size: var(--mc-fs-caption);
  color: var(--mc-text-faint);
}

.msg__bubble {
  padding: 8px 12px;
  border-radius: var(--mc-radius-md);
  background: var(--mc-bg-raised);
  font-size: var(--mc-fs-body);
  cursor: pointer;
  word-break: break-word;
}

.msg.is-mine .msg__bubble {
  background: var(--mc-brand);
  color: #fff;
}

.msg__bubble.is-pending {
  opacity: 0.6;
}

.msg__bubble.is-failed {
  outline: 1px solid var(--mc-danger);
}

.msg__bubble.is-mention {
  outline: 1px solid var(--mc-danger);
}

.msg__quote {
  display: block;
  margin-bottom: 4px;
  padding: 2px 6px;
  border-left: 2px solid currentColor;
  background: rgb(0 0 0 / 8%);
  border-radius: 2px;
  font-size: var(--mc-fs-sm);
  opacity: 0.8;
}

.msg__flag {
  display: inline-block;
  margin-bottom: 2px;
  padding: 0 4px;
  border-radius: var(--mc-radius-sm);
  background: rgb(0 0 0 / 12%);
  font-size: var(--mc-fs-caption);
}

.msg__custom {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 140px;
  max-width: 260px;
}

.msg__text {
  white-space: pre-wrap;
}

.msg__decrypting {
  opacity: 0.7;
  font-style: italic;
}

.msg__img {
  display: block;
  max-width: min(320px, 100%);
  max-height: 220px;
  border-radius: var(--mc-radius-sm);
  cursor: zoom-in;
}

.msg__img.is-sticker {
  max-width: 96px;
  cursor: default;
}

.msg__file {
  display: flex;
  flex-direction: column;
  gap: 2px;
  border: none;
  background: none;
  color: inherit;
  cursor: pointer;
  padding: 0;
  font: inherit;
  text-align: left;
}

.msg__file-name {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.msg__file-hint {
  font-size: var(--mc-fs-caption);
  opacity: 0.75;
}

.msg__edited,
.msg__state {
  display: inline-block;
  margin-left: 6px;
  font-size: var(--mc-fs-caption);
  opacity: 0.75;
}

.msg__state.is-failed {
  border: none;
  background: none;
  color: inherit;
  opacity: 1;
  text-decoration: underline;
  cursor: pointer;
  padding: 0;
  font: inherit;
}

.msg__recalled {
  font-style: italic;
  opacity: 0.7;
}

.msg__reactions {
  display: flex;
  gap: 4px;
}

.msg__reaction {
  padding: 1px 6px;
  border: none;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-bg-raised);
  color: var(--mc-text);
  font-size: var(--mc-fs-sm);
  cursor: pointer;
}

.msg__reaction.is-mine {
  outline: 1px solid var(--mc-brand);
}

.msg__menu {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding: 4px 6px;
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-raised);
  box-shadow: 0 4px 16px rgb(0 0 0 / 20%);
}

.msg__menu button {
  border: none;
  background: none;
  color: var(--mc-text);
  cursor: pointer;
  font-size: var(--mc-fs-sm);
  padding: 2px 4px;
}

.msg__menu button:hover {
  color: var(--mc-brand);
}

.msg__emojis button {
  font-size: var(--mc-fs-title);
}

audio,
video {
  max-width: min(320px, 100%);
  border-radius: var(--mc-radius-sm);
}
</style>
