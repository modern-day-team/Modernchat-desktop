<script setup lang="ts">
import { computed } from 'vue'

import { previewOf } from '../../composables/useChat'
import type { FavoriteItem } from '../../core/network'

const props = defineProps<{ favorites: FavoriteItem[] }>()
const emit = defineEmits<{
  (e: 'close'): void
  (e: 'open-conv', convId: number): void
}>()

function timeOf(f: FavoriteItem): string {
  const d = new Date(f.favoritedAt)
  return Number.isNaN(d.getTime())
    ? ''
    : `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const sorted = computed(() => [...props.favorites].reverse())
</script>

<template>
  <Teleport to="body">
    <div class="fav" @click.self="emit('close')">
      <div class="fav__panel">
        <header class="fav__head">
          <strong>收藏夹</strong>
          <button type="button" class="fav__link" @click="emit('close')">关闭</button>
        </header>
        <p v-if="!sorted.length" class="fav__empty">还没有收藏。右键消息即可收藏。</p>
        <div class="fav__list">
          <button v-for="f in sorted" :key="f.messageId" type="button" class="fav__item" @click="emit('open-conv', f.conversationId)">
            <span class="fav__item-head">
              <strong>{{ f.senderNickname }}</strong>
              <span class="fav__conv">{{ f.convName }}</span>
              <span class="num fav__time">{{ timeOf(f) }}</span>
            </span>
            <span class="fav__body">{{ f.isRecalled ? '原消息已撤回' : (f.content.startsWith('enc1.') ? '[加密消息]' : previewOf(f.msgType, f.content)) }}</span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.fav {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 10vh;
  background: rgb(0 0 0 / 45%);
}

.fav__panel {
  width: 440px;
  max-height: 70vh;
  display: flex;
  flex-direction: column;
  border-radius: var(--mc-radius-lg);
  background: var(--mc-bg-container);
  box-shadow: 0 12px 40px rgb(0 0 0 / 30%);
  overflow: hidden;
}

.fav__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  font-size: var(--mc-fs-emphasis);
}

.fav__list {
  flex: 1;
  overflow-y: auto;
}

.fav__item {
  display: flex;
  flex-direction: column;
  gap: 3px;
  width: 100%;
  padding: 10px 16px;
  border: none;
  background: none;
  color: inherit;
  text-align: left;
  cursor: pointer;
}

.fav__item:hover {
  background: var(--mc-bg-raised);
}

.fav__item-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--mc-fs-sm);
}

.fav__conv {
  color: var(--mc-text-faint);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fav__time {
  margin-left: auto;
  color: var(--mc-text-faint);
  font-size: var(--mc-fs-caption);
}

.fav__body {
  font-size: var(--mc-fs-body);
  color: var(--mc-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.fav__empty {
  padding: 32px 16px;
  text-align: center;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.fav__link {
  border: none;
  background: none;
  color: var(--mc-link);
  cursor: pointer;
  font-size: var(--mc-fs-sm);
}
</style>
