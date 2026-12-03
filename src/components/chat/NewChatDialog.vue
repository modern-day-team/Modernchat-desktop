<script setup lang="ts">
import { computed, ref } from 'vue'

import type { Conversation, UserBrief } from '../../core/network'
import Avatar from './ChatAvatar.vue'

const props = defineProps<{
  /** 可发起单聊的好友列表（外部先 listFriends 拉取） */
  friends: { id: number; friend: UserBrief }[]
  /** 可被邀请入群的候选（好友中未在该群的） */
  groupConv: Conversation | null
  members: { userId: number }[]
}>()

const emit = defineEmits<{
  (e: 'close'): void
  (e: 'start-single', user: UserBrief): void
  (e: 'create-group', name: string): void
  (e: 'invite', convId: number, userIds: number[]): void
}>()

type Mode = 'single' | 'group' | 'invite'
const mode = ref<Mode>(props.groupConv ? 'invite' : 'single')
const kw = ref('')
const groupName = ref('')
const picked = ref<number[]>([])

const filteredFriends = computed(() =>
  props.friends.filter((f) => {
    const u = f.friend
    const t = `${u.nickname} ${u.username}`
    return !kw.value || t.toLowerCase().includes(kw.value.toLowerCase())
  }),
)

const title = computed(() =>
  mode.value === 'single' ? '发起单聊' : mode.value === 'group' ? '创建群聊' : `邀请入群（${props.groupConv?.name ?? ''}）`,
)

function togglePick(userId: number) {
  const i = picked.value.indexOf(userId)
  if (i >= 0) picked.value.splice(i, 1)
  else picked.value.push(userId)
}

function confirmGroup() {
  const name = groupName.value.trim()
  if (name) emit('create-group', name)
}

function confirmInvite() {
  if (props.groupConv && picked.value.length) emit('invite', props.groupConv.id, [...picked.value])
}

/** 好友是否已在当前群（邀请模式下置灰）。 */
function inGroup(userId: number): boolean {
  return !!props.members.some((m) => m.userId === userId)
}
</script>

<template>
  <Teleport to="body">
    <div class="nc" @click.self="emit('close')">
      <div class="nc__panel">
        <header class="nc__head">
          <strong>{{ title }}</strong>
          <button type="button" class="nc__link" @click="emit('close')">关闭</button>
        </header>

        <div v-if="!groupConv" class="nc__tabs">
          <button type="button" :class="{ 'is-on': mode === 'single' }" @click="mode = 'single'">单聊</button>
          <button type="button" :class="{ 'is-on': mode === 'group' }" @click="mode = 'group'">群聊</button>
        </div>

        <!-- 群名输入 -->
        <div v-if="mode === 'group'" class="nc__group-form">
          <input v-model="groupName" class="nc__input" placeholder="群名称（1-30 字）" maxlength="30" @keyup.enter="confirmGroup" />
          <button type="button" class="nc__go" :disabled="!groupName.trim()" @click="confirmGroup">创建</button>
        </div>

        <!-- 邀请操作条 -->
        <div v-if="mode === 'invite'" class="nc__group-form">
          <span class="nc__hint">已选 {{ picked.length }} 人</span>
          <button type="button" class="nc__go" :disabled="!picked.length" @click="confirmInvite">邀请</button>
        </div>

        <input v-model="kw" class="nc__search" placeholder="搜索好友" />
        <div class="nc__list">
          <button
            v-for="f in filteredFriends"
            :key="f.id"
            type="button"
            class="nc__item"
            :class="{ 'is-picked': picked.includes(f.friend.id), 'is-disabled': mode === 'invite' && inGroup(f.friend.id) }"
            :disabled="mode === 'invite' && inGroup(f.friend.id)"
            @click="mode === 'single' ? emit('start-single', f.friend) : togglePick(f.friend.id)"
          >
            <Avatar :name="f.friend.nickname" :color="f.friend.avatarColor" :size="32" />
            <span class="nc__name">{{ f.friend.nickname }}</span>
            <span class="nc__username">@{{ f.friend.username }}</span>
            <span v-if="mode === 'invite' && inGroup(f.friend.id)" class="nc__hint">已在群</span>
          </button>
          <p v-if="!filteredFriends.length" class="nc__empty">没有好友，先去 Web 端添加好友吧</p>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.nc {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(0 0 0 / 45%);
}

.nc__panel {
  width: 400px;
  max-height: 72vh;
  display: flex;
  flex-direction: column;
  border-radius: var(--mc-radius-lg);
  background: var(--mc-bg-container);
  box-shadow: 0 12px 40px rgb(0 0 0 / 30%);
  overflow: hidden;
}

.nc__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  font-size: var(--mc-fs-emphasis);
}

.nc__tabs {
  display: flex;
  gap: 6px;
  padding: 0 16px 10px;
}

.nc__tabs button {
  padding: 4px 14px;
  border: none;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-bg-raised);
  color: var(--mc-text-muted);
  font-size: var(--mc-fs-sm);
  cursor: pointer;
}

.nc__tabs button.is-on {
  background: var(--mc-brand);
  color: #fff;
}

.nc__group-form {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 0 16px 10px;
}

.nc__input {
  flex: 1;
  padding: 7px 10px;
  border: 1px solid var(--mc-hairline);
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-page);
  color: var(--mc-text);
  font: inherit;
  font-size: var(--mc-fs-body);
}

.nc__go {
  padding: 6px 14px;
  border: none;
  border-radius: var(--mc-radius-sm);
  background: var(--mc-brand);
  color: #fff;
  cursor: pointer;
  font-size: var(--mc-fs-body);
}

.nc__go:disabled {
  opacity: 0.5;
  cursor: default;
}

.nc__hint {
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.nc__search {
  margin: 0 16px 10px;
  padding: 7px 10px;
  border: 1px solid var(--mc-hairline);
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-page);
  color: var(--mc-text);
  font: inherit;
  font-size: var(--mc-fs-sm);
}

.nc__list {
  flex: 1;
  overflow-y: auto;
}

.nc__item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  padding: 9px 16px;
  border: none;
  background: none;
  color: inherit;
  cursor: pointer;
  text-align: left;
}

.nc__item:hover:not(:disabled) {
  background: var(--mc-bg-raised);
}

.nc__item.is-picked {
  background: var(--mc-bg-raised);
  outline: 1px solid var(--mc-brand);
}

.nc__item.is-disabled {
  opacity: 0.45;
  cursor: default;
}

.nc__name {
  font-size: var(--mc-fs-body);
}

.nc__username {
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.nc__empty {
  padding: 28px 16px;
  text-align: center;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.nc__link {
  border: none;
  background: none;
  color: var(--mc-link);
  cursor: pointer;
  font-size: var(--mc-fs-sm);
}
</style>
