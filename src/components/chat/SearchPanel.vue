<script setup lang="ts">
import { ref } from 'vue'

import { previewOf } from '../../composables/useChat'
import type { SearchHit } from '../../core/network'

defineProps<{
  hits: SearchHit[]
  searching: boolean
  /** 当前会话名（会话内搜索标题用） */
  activeTitle: string
  hasActive: boolean
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'search', kw: string, convId?: number): void
  (e: 'open-conv', convId: number): void
}>()

const kw = ref('')
const scope = ref<'conv' | 'all'>('conv')

function run() {
  const key = kw.value.trim()
  if (!key) return
  emit('search', key, scope.value === 'conv' ? undefined : undefined)
}

/** 全局搜索时 convId 由父层用 activeId 区分：scope=conv 时父层自动带当前会话。 */
function runAll() {
  scope.value = 'all'
  run()
}

function runConv() {
  scope.value = 'conv'
  run()
}

function placeholderOf(h: SearchHit): string {
  return previewOf(h.msgType, h.content)
}

function timeOf(h: SearchHit): string {
  const d = new Date(h.createdAt)
  return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

defineExpose({ runAll, runConv })
</script>

<template>
  <Teleport to="body">
    <div class="search" @click.self="emit('close')">
      <div class="search__panel">
        <header class="search__head">
          <strong>搜索消息</strong>
          <button type="button" class="search__link" @click="emit('close')">关闭</button>
        </header>
        <div class="search__bar">
          <input
            v-model="kw"
            class="search__input"
            placeholder="输入关键词（≥2 字效果最佳）"
            autofocus
            @keyup.enter="run()"
          />
          <button type="button" class="search__go" :disabled="!kw.trim()" @click="run()">搜索</button>
        </div>
        <div class="search__scopes">
          <button type="button" :disabled="!hasActive" :class="{ 'is-on': scope === 'conv' }" @click="hasActive && runConv()">
            当前会话
          </button>
          <button type="button" :class="{ 'is-on': scope === 'all' }" @click="runAll()">全部会话</button>
        </div>
        <p v-if="searching" class="search__empty">搜索中…</p>
        <p v-else-if="!hits.length && kw" class="search__empty">没有找到匹配的消息</p>
        <div class="search__list">
          <button v-for="h in hits" :key="h.messageId" type="button" class="search__hit" @click="emit('open-conv', h.conversationId)">
            <span class="search__hit-head">
              <strong>{{ h.convName }}</strong>
              <span>{{ h.senderNickname }}</span>
              <span class="num search__hit-time">{{ timeOf(h) }}</span>
            </span>
            <span class="search__hit-body">{{ placeholderOf(h) }}</span>
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.search {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 10vh;
  background: rgb(0 0 0 / 45%);
}

.search__panel {
  width: 460px;
  max-height: 70vh;
  display: flex;
  flex-direction: column;
  border-radius: var(--mc-radius-lg);
  background: var(--mc-bg-container);
  box-shadow: 0 12px 40px rgb(0 0 0 / 30%);
  overflow: hidden;
}

.search__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  font-size: var(--mc-fs-emphasis);
}

.search__bar {
  display: flex;
  gap: 8px;
  padding: 0 16px 8px;
}

.search__input {
  flex: 1;
  padding: 7px 10px;
  border: 1px solid var(--mc-hairline);
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-page);
  color: var(--mc-text);
  font: inherit;
  font-size: var(--mc-fs-body);
}

.search__go {
  padding: 6px 14px;
  border: none;
  border-radius: var(--mc-radius-sm);
  background: var(--mc-brand);
  color: #fff;
  cursor: pointer;
  font-size: var(--mc-fs-body);
}

.search__go:disabled {
  opacity: 0.5;
  cursor: default;
}

.search__scopes {
  display: flex;
  gap: 6px;
  padding: 0 16px 8px;
}

.search__scopes button {
  padding: 3px 10px;
  border: none;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-bg-raised);
  color: var(--mc-text-muted);
  font-size: var(--mc-fs-sm);
  cursor: pointer;
}

.search__scopes button:disabled {
  opacity: 0.4;
  cursor: default;
}

.search__scopes button.is-on {
  background: var(--mc-brand);
  color: #fff;
}

.search__list {
  flex: 1;
  overflow-y: auto;
}

.search__hit {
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

.search__hit:hover {
  background: var(--mc-bg-raised);
}

.search__hit-head {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--mc-fs-sm);
}

.search__hit-time {
  margin-left: auto;
  color: var(--mc-text-faint);
  font-size: var(--mc-fs-caption);
}

.search__hit-body {
  font-size: var(--mc-fs-body);
  color: var(--mc-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.search__empty {
  padding: 24px 16px;
  text-align: center;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.search__link {
  border: none;
  background: none;
  color: var(--mc-link);
  cursor: pointer;
  font-size: var(--mc-fs-sm);
}
</style>
