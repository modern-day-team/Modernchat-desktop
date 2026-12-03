<script setup lang="ts">
import { computed, ref } from 'vue'

import { convTitle, previewOf } from '../../composables/useChat'
import type { Conversation } from '../../core/network'
import Avatar from './ChatAvatar.vue'

const props = defineProps<{
  conversations: Conversation[]
  activeId: number | null
}>()

const emit = defineEmits<{
  (e: 'select', id: number): void
  (e: 'toggle-pin', c: Conversation): void
  (e: 'toggle-mute', c: Conversation): void
  (e: 'toggle-archive', c: Conversation): void
  (e: 'remove', c: Conversation): void
  (e: 'new-chat'): void
  (e: 'open-search'): void
  (e: 'open-favorites'): void
  (e: 'open-plugins'): void
}>()

type FilterKey = 'all' | 'unread' | 'single' | 'group' | 'archived'
const FILTERS: { key: FilterKey; label: string }[] = [
  { key: 'all', label: '全部' },
  { key: 'unread', label: '未读' },
  { key: 'single', label: '单聊' },
  { key: 'group', label: '群聊' },
  { key: 'archived', label: '归档' },
]

const kw = ref('')
const filter = ref<FilterKey>('all')
const menuFor = ref<number | null>(null)

const filtered = computed(() => {
  const list = props.conversations.filter((c) => {
    if (filter.value === 'archived') return c.archived === true
    if (c.archived) return false
    if (filter.value === 'unread' && !c.unreadCount) return false
    if (filter.value === 'single' && c.type !== 1) return false
    if (filter.value === 'group' && c.type !== 2) return false
    if (kw.value) {
      const t = convTitle(c) + (c.lastMessagePreview ?? '')
      if (!t.toLowerCase().includes(kw.value.toLowerCase())) return false
    }
    return true
  })
  // 置顶在前；同级按最后消息时间倒序（服务端已按时间排序，这里只做置顶分区）
  return [...list].sort((a, b) => Number(b.pinned ?? false) - Number(a.pinned ?? false))
})

const totalUnread = computed(() =>
  props.conversations.reduce((sum, c) => sum + (c.unreadCount ?? 0), 0),
)

function timeOf(c: Conversation): string {
  if (!c.lastMessageAt) return ''
  const d = new Date(c.lastMessageAt)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  const sameDay = d.toDateString() === now.toDateString()
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
  if (sameDay) return hm
  // 非当天：昨天显示「昨天」，更早显示 月/日
  const yesterday = new Date(now)
  yesterday.setDate(now.getDate() - 1)
  if (d.toDateString() === yesterday.toDateString()) return '昨天'
  return `${d.getMonth() + 1}/${d.getDate()}`
}

function onAction(c: Conversation, action: string) {
  menuFor.value = null
  if (action === 'pin') emit('toggle-pin', c)
  else if (action === 'mute') emit('toggle-mute', c)
  else if (action === 'archive') emit('toggle-archive', c)
  else if (action === 'remove') emit('remove', c)
}
</script>

<template>
  <aside class="conv">
    <header class="conv__brand">
      <strong>ModernChat</strong>
      <div class="conv__tools">
        <button type="button" title="搜索消息" class="conv__tool" @click="emit('open-search')">🔍</button>
        <button type="button" title="收藏夹" class="conv__tool" @click="emit('open-favorites')">★</button>
        <button type="button" title="插件" class="conv__tool" @click="emit('open-plugins')">🔌</button>
        <button type="button" title="新建会话" class="conv__tool" @click="emit('new-chat')">＋</button>
      </div>
    </header>

    <input v-model="kw" class="conv__search" placeholder="搜索会话" />

    <div class="conv__filters">
      <button
        v-for="f in FILTERS"
        :key="f.key"
        type="button"
        class="conv__filter"
        :class="{ 'is-active': filter === f.key }"
        @click="filter = f.key"
      >
        {{ f.label }}
        <span v-if="f.key === 'unread' && totalUnread" class="num">{{ totalUnread }}</span>
      </button>
    </div>

    <div class="conv__list">
      <div
        v-for="c in filtered"
        :key="c.id"
        class="conv__item"
        :class="{ 'is-active': c.id === activeId }"
        @click="emit('select', c.id)"
        @contextmenu.prevent="menuFor = menuFor === c.id ? null : c.id"
      >
        <div class="conv__avatar-wrap">
          <Avatar :name="convTitle(c)" :color="c.peer?.avatarColor" :group="c.type === 2" :size="36" />
          <span v-if="c.pinned" class="conv__pin" title="已置顶">📌</span>
        </div>
        <div class="conv__body">
          <div class="conv__row">
            <span class="conv__name">{{ convTitle(c) || `会话 ${c.id}` }}</span>
            <span v-if="c.muted" class="conv__mute" title="免打扰">🔔</span>
            <span class="conv__time num">{{ timeOf(c) }}</span>
          </div>
          <div class="conv__row">
            <span class="conv__preview">{{ previewOf(c.lastMessageType, c.lastMessagePreview) || '暂无消息' }}</span>
            <span
              v-if="c.unreadCount"
              class="conv__unread num"
              :class="{ 'is-dot': c.muted, 'is-mention': c.mentionUnread }"
            >{{ c.muted ? '' : (c.unreadCount ?? 0) > 99 ? '99+' : c.unreadCount }}</span>
          </div>
        </div>
        <!-- 右键菜单 -->
        <div v-if="menuFor === c.id" class="conv__menu" @mouseleave="menuFor = null" @click.stop>
          <button type="button" @click="onAction(c, 'pin')">{{ c.pinned ? '取消置顶' : '置顶' }}</button>
          <button type="button" @click="onAction(c, 'mute')">{{ c.muted ? '取消免打扰' : '免打扰' }}</button>
          <button type="button" @click="onAction(c, 'archive')">{{ c.archived ? '取消归档' : '归档' }}</button>
          <button type="button" class="is-danger" @click="onAction(c, 'remove')">从列表移除</button>
        </div>
      </div>
      <p v-if="!filtered.length" class="conv__empty">暂无会话</p>
    </div>
  </aside>
</template>

<style scoped>
.conv {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--mc-bg-container);
  border-right: 1px solid var(--mc-hairline);
}

.conv__brand {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  font-size: var(--mc-fs-title);
}

.conv__tools {
  display: flex;
  gap: 6px;
}

.conv__tool {
  width: 26px;
  height: 26px;
  border: none;
  border-radius: var(--mc-radius-sm);
  background: none;
  color: var(--mc-text-muted);
  cursor: pointer;
  font-size: var(--mc-fs-body);
  line-height: 1;
}

.conv__tool:hover {
  background: var(--mc-bg-raised);
  color: var(--mc-brand);
}

.conv__search {
  margin: 0 12px 8px;
  padding: 7px 10px;
  border: 1px solid var(--mc-hairline);
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-page);
  color: var(--mc-text);
  font: inherit;
  font-size: var(--mc-fs-sm);
}

.conv__filters {
  display: flex;
  gap: 4px;
  padding: 0 12px 8px;
  overflow-x: auto;
}

.conv__filter {
  padding: 3px 10px;
  border: none;
  border-radius: var(--mc-radius-pill);
  background: none;
  color: var(--mc-text-muted);
  font-size: var(--mc-fs-sm);
  cursor: pointer;
  white-space: nowrap;
}

.conv__filter.is-active {
  background: var(--mc-brand);
  color: #fff;
}

.conv__list {
  flex: 1;
  overflow-y: auto;
}

.conv__item {
  position: relative;
  display: flex;
  gap: 10px;
  padding: 10px 12px;
  cursor: pointer;
}

.conv__item:hover,
.conv__item.is-active {
  background: var(--mc-bg-raised);
}

.conv__avatar-wrap {
  position: relative;
  flex: none;
}

.conv__pin {
  position: absolute;
  right: -6px;
  bottom: -4px;
  font-size: 10px;
}

.conv__body {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 3px;
}

.conv__row {
  display: flex;
  align-items: center;
  gap: 6px;
}

.conv__name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--mc-fs-emphasis);
}

.conv__mute {
  font-size: 10px;
  opacity: 0.5;
}

.conv__time {
  flex: none;
  font-size: var(--mc-fs-caption);
  color: var(--mc-text-faint);
}

.conv__preview {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.conv__unread {
  flex: none;
  min-width: 18px;
  padding: 0 6px;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-danger);
  color: #fff;
  font-size: var(--mc-fs-caption);
  text-align: center;
}

.conv__unread.is-dot {
  width: 8px;
  min-width: 8px;
  height: 8px;
  padding: 0;
}

.conv__unread.is-mention {
  outline: 1px solid rgb(255 255 255 / 60%);
}

.conv__menu {
  position: absolute;
  right: 10px;
  top: 34px;
  z-index: 20;
  display: flex;
  flex-direction: column;
  min-width: 110px;
  padding: 4px;
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-raised);
  box-shadow: 0 6px 20px rgb(0 0 0 / 25%);
}

.conv__menu button {
  padding: 5px 10px;
  border: none;
  background: none;
  color: var(--mc-text);
  font-size: var(--mc-fs-sm);
  text-align: left;
  cursor: pointer;
}

.conv__menu button:hover {
  background: var(--mc-bg-page);
  color: var(--mc-brand);
}

.conv__menu .is-danger {
  color: var(--mc-danger);
}

.conv__empty {
  padding: 24px 16px;
  text-align: center;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}
</style>
