<script setup lang="ts">
import { computed, ref } from 'vue'

import { convTitle, previewOf } from '../../composables/useChat'
import type { Conversation, Message } from '../../core/network'
import Avatar from './ChatAvatar.vue'

const props = defineProps<{
  conversations: Conversation[]
  /** 要转发的消息 */
  target: Message | null
  /** 当前会话（排除转发到自己） */
  activeId: number | null
}>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'forward', convId: number): void
}>()

const kw = ref('')
const done = ref(false)

const filtered = computed(() =>
  props.conversations.filter((c) => {
    if (kw.value) {
      const t = convTitle(c) + (c.lastMessagePreview ?? '')
      if (!t.toLowerCase().includes(kw.value.toLowerCase())) return false
    }
    return true
  }),
)

function confirm(c: Conversation) {
  emit('forward', c.id)
  done.value = true
  window.setTimeout(() => emit('close'), 600)
}
</script>

<template>
  <Teleport to="body">
    <div v-if="target" class="fwd" @click.self="emit('close')">
      <div class="fwd__panel">
        <header class="fwd__head">
          <strong>转发到…</strong>
          <button type="button" class="fwd__link" @click="emit('close')">关闭</button>
        </header>
        <p class="fwd__hint">{{ done ? '已转发' : `「${target.msgType === 'text' ? target.content.slice(0, 24) : '消息'}」` }}</p>
        <input v-model="kw" class="fwd__input" placeholder="搜索会话" />
        <div class="fwd__list">
          <button
            v-for="c in filtered"
            :key="c.id"
            type="button"
            class="fwd__item"
            :disabled="c.id === activeId"
            @click="confirm(c)"
          >
            <Avatar :name="convTitle(c)" :group="c.type === 2" :size="30" />
            <span class="fwd__name">{{ convTitle(c) }}</span>
            <span class="fwd__preview">{{ previewOf(c.lastMessageType, c.lastMessagePreview) || '暂无消息' }}</span>
          </button>
          <p v-if="!filtered.length" class="fwd__empty">没有匹配的会话</p>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.fwd {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(0 0 0 / 45%);
}

.fwd__panel {
  width: 380px;
  max-height: 70vh;
  display: flex;
  flex-direction: column;
  border-radius: var(--mc-radius-lg);
  background: var(--mc-bg-container);
  box-shadow: 0 12px 40px rgb(0 0 0 / 30%);
  overflow: hidden;
}

.fwd__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  font-size: var(--mc-fs-emphasis);
}

.fwd__hint {
  margin: 0;
  padding: 0 16px 8px;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.fwd__input {
  margin: 0 16px 10px;
  padding: 7px 10px;
  border: 1px solid var(--mc-hairline);
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-page);
  color: var(--mc-text);
  font: inherit;
  font-size: var(--mc-fs-body);
}

.fwd__list {
  flex: 1;
  overflow-y: auto;
}

.fwd__item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 10px 16px;
  border: none;
  background: none;
  color: inherit;
  cursor: pointer;
  text-align: left;
}

.fwd__item:disabled {
  opacity: 0.4;
  cursor: default;
}

.fwd__item:not(:disabled):hover {
  background: var(--mc-bg-raised);
}

.fwd__name {
  font-size: var(--mc-fs-body);
}

.fwd__preview {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.fwd__empty {
  padding: 24px 16px;
  text-align: center;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.fwd__link {
  border: none;
  background: none;
  color: var(--mc-link);
  cursor: pointer;
  font-size: var(--mc-fs-sm);
}
</style>
