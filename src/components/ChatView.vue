<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

import { createPluginHost } from '../composables/usePluginHost'
import { useChat } from '../composables/useChat'
import {
  initAttachmentProxy,
  inviteConversation,
  listFriends,
  setPrefs,
  setToken,
  siteInfo,
  type Conversation,
  type Message,
  type UserBrief,
} from '../core/network'
import { uploadMedia } from '../core/network'
import type { PanelDesc } from '../core/plugin/types'
import Avatar from './chat/ChatAvatar.vue'
import CallOverlay from './chat/CallOverlay.vue'
import Composer from './chat/ChatComposer.vue'
import ConvList from './chat/ConvList.vue'
import FavoritesDrawer from './chat/FavoritesDrawer.vue'
import ForwardDialog from './chat/ForwardDialog.vue'
import ImageLightbox from './chat/ImageLightbox.vue'
import MessageBubble from './chat/MessageBubble.vue'
import NewChatDialog from './chat/NewChatDialog.vue'
import SearchPanel from './chat/SearchPanel.vue'
import PluginDrawer from './plugin/PluginDrawer.vue'
import PluginPanel from './plugin/PluginPanel.vue'

const emit = defineEmits<{ (e: 'logged-out'): void }>()

/** 主动退出与被踢下线共用的清理流程：清钥匙串令牌并回登录页。 */
function leave() {
  void setToken(null)
  emit('logged-out')
}

const chat = useChat(leave, (frame) => {
  // call.* 信令帧直通 CallOverlay；wsdisconnect 是合成帧（WS 断开）触发清理
  if (frame.type === 'call.wsdisconnect') callOverlay.value?.onWsDisconnect()
  else callOverlay.value?.handleFrame(frame)
})
const {
  conversations,
  myId,
  activeId,
  activeConv,
  messages,
  loading,
  loadingMore,
  hasMore,
  replyTarget,
  typingUntil,
  members,
  favorites,
  searchHits,
  searching,
  lastError,
  uploadCount,
  activeApprovals,
  start,
  openConversation,
  loadMore,
  sendText,
  sendWithMentions,
  sendMedia,
  resend,
  recallMessage,
  editMessage,
  toggleReaction,
  forwardMessage,
  approveAgent,
  toggleFavorite,
  isFavorited,
  runSearch,
  togglePinned,
  toggleMuted,
  removeConv,
  startSingle,
  startGroup,
  draftOf,
  saveDraft,
  memberNickname,
  notifyTyping,
} = chat

// ---- 插件宿主 ----
const host = createPluginHost({
  send: (frame) => chat.sendFrame(frame),
  myId: () => myId.value,
  nickname: () => '我',
  activeConv: () => activeConv.value,
  conversations: () => conversations.value,
  activeMembers: () => members.value,
  activeMessages: () => messages.value,
  draftOf: (convId) => draftOf(convId),
  saveDraft: (convId, text) => saveDraft(convId, text),
  openConversation: (convId) => void openConversation(convId),
  recallMessage: (messageId) => recallMessage(messageId),
  editMessage: (messageId, content) => {
    editMessage(messageId, content)
    return true
  },
  toggleReaction: (messageId, emoji) => toggleReaction(messageId, emoji),
  toast: (text) => showCallError(text),
})

/** 插件侧栏面板条目（按 pluginId 排序稳定渲染）。 */
const pluginPanels = computed(() =>
  Object.entries(host.state.panels)
    .map(([id, panel]) => ({ pluginId: Number(id), panel: panel as unknown as PanelDesc }))
    .sort((a, b) => a.pluginId - b.pluginId),
)

/** 内置消息类型（不走插件渲染）。 */
const BUILTIN_MSG_TYPES = new Set(['text', 'image', 'audio', 'video', 'sticker', 'file', 'chatcard'])

// 消息流里出现插件自定义类型时，向插件请求渲染描述并缓存（加密消息等解密完成后再请求）
watch(
  () =>
    messages.value
      .map((m) => `${m.id}:${m.msgType}:${m.decrypting ? 'p' : m.decryptFailed ? 'f' : m.content.length}`)
      .join('|'),
  () => {
    for (const m of messages.value) {
      if (m.id <= 0 || m.isRecalled || customRenders.value[m.id] !== undefined) continue
      if (m.decrypting || m.decryptFailed) continue
      if (BUILTIN_MSG_TYPES.has(m.msgType) || !host.hasRenderer(m.msgType)) continue
      customRenders.value = { ...customRenders.value, [m.id]: null }
      void host.requestRender(m.msgType, m.content).then((desc) => {
        customRenders.value = { ...customRenders.value, [m.id]: desc }
      })
    }
  },
)

// ---- 弹层状态 ----
const showNewChat = ref(false)
const showSearch = ref(false)
const showFavorites = ref(false)
const forwardTarget = ref<Message | null>(null)
const previewSrc = ref<string | null>(null)
const friends = ref<{ id: number; friend: UserBrief }[]>([])
const editingId = ref<number | null>(null)
const editingText = ref('')
const scroller = ref<HTMLElement | null>(null)
// 通话：入口显隐由 site.callEnabled 控制
const callOverlay = ref<InstanceType<typeof CallOverlay> | null>(null)
const callEnabled = ref(false)
// 插件
const showPluginDrawer = ref(false)
/** 自定义消息类型渲染缓存：messageId → 插件返回的描述（null = 默认渲染） */
const customRenders = ref<Record<number, PanelDesc | null>>({})

/** Esc 关闭最上层弹层：预览 → 转发 → 新建 → 搜索 → 收藏 → 插件 → 编辑条。 */
function closeTopLayer() {
  if (previewSrc.value) previewSrc.value = null
  else if (forwardTarget.value) forwardTarget.value = null
  else if (showNewChat.value) showNewChat.value = false
  else if (showSearch.value) showSearch.value = false
  else if (showFavorites.value) showFavorites.value = false
  else if (showPluginDrawer.value) showPluginDrawer.value = false
  else if (editingId.value !== null) editingId.value = null
}

function onWindowKeydown(e: KeyboardEvent) {
  // 子组件（如输入区 @ 候选）已消费的 Esc 不再关闭上层弹层
  if (e.key === 'Escape' && !e.defaultPrevented) closeTopLayer()
}

onMounted(() => {
  window.addEventListener('keydown', onWindowKeydown)
  void initAttachmentProxy()
  start()
  void listFriends().then((list) => {
    friends.value = list ?? []
  }).catch(() => undefined)
  // 站点配置：通话入口显隐（call.enabled 由站长控制）
  void siteInfo().then((site) => {
    callEnabled.value = site.call?.enabled === true
  }).catch(() => undefined)
  // 插件宿主：拉起已启用插件 + 订阅广播帧
  void host.start()
  chat.addFrameListener((frame) => host.handleBroadcastFrame(frame))
})

onBeforeUnmount(() => window.removeEventListener('keydown', onWindowKeydown))

/** 消息区滚动： stayedBottom 时常驻底部；向上翻页时保持视觉位置。 */
async function scrollBottom() {
  await nextTick()
  const el = scroller.value
  if (el) el.scrollTop = el.scrollHeight
}

watch(
  () => [activeId.value, messages.value.length],
  ([newId], [oldId]) => {
    // 切会话：滚到底；同会话新消息：若本来看着底部就跟随
    if (newId !== oldId) void scrollBottom()
    else {
      const el = scroller.value
      if (!el) return
      const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 120
      if (nearBottom) void scrollBottom()
    }
  },
)

const typingNames = computed(() =>
  Object.entries(typingUntil.value)
    .filter(([, until]) => until > Date.now())
    .map(([uid]) => memberNickname(Number(uid)) || `用户 ${uid}`),
)

const activeTitle = computed(() => {
  const c = activeConv.value
  if (!c) return ''
  return c.type === 1 ? (c.peer?.nickname ?? c.name ?? `会话 ${c.id}`) : (c.name ?? `会话 ${c.id}`)
})

/** 群聊里 @ 提及是否包含我。 */
function mentionsMe(m: Message): boolean {
  const c = activeConv.value
  if (!c || c.type !== 2) return false
  return (m.mentions ?? []).includes(myId.value)
}

// ---- 输入与发送 ----
function onSend(text: string, mentionIds: number[]) {
  if (activeId.value === null) return
  if (editingId.value !== null) {
    editMessage(editingId.value, text)
    editingId.value = null
    return
  }
  // 群聊里选了 @ 成员走提及发送；正文被删的 @ 已在 Composer 过滤
  if (mentionIds.length) sendWithMentions(text, mentionIds)
  else sendText(text)
}

function onMedia(msgType: 'image' | 'audio', blob: Blob, filename: string) {
  if (activeId.value === null) return
  uploadCount.value += 1
  const kind = msgType
  uploadMedia(kind, blob, filename)
    .then((r) => {
      sendMedia(activeId.value!, msgType, r.url)
    })
    .catch((err: unknown) => {
      lastError.value = err instanceof Error ? err.message : '上传失败'
      window.setTimeout(() => {
        lastError.value = ''
      }, 4000)
    })
    .finally(() => {
      uploadCount.value -= 1
    })
}

// ---- 消息菜单动作 ----
const editInput = ref<HTMLInputElement | null>(null)
function beginEdit(m: Message) {
  editingId.value = m.id
  editingText.value = m.content
}
// 编辑条出现即聚焦并全选，直接改写不用再点一次
watch(editingId, (id) => {
  if (id === null) return
  void nextTick(() => {
    editInput.value?.focus()
    editInput.value?.select()
  })
})

function commitEdit() {
  if (editingId.value === null) return
  editMessage(editingId.value, editingText.value)
  editingId.value = null
}

/** 编辑条 Enter 保存：输入法组合中的 Enter 是选词，不提交 */
function onEditEnter(e: KeyboardEvent) {
  if (e.isComposing) return
  commitEdit()
}

function openPreview(m: Message) {
  previewSrc.value = m.content
}

/** 通话组件的错误提示走全局 lastError 通道（4s 自动清除）。 */
function showCallError(message: string) {
  lastError.value = message
  window.setTimeout(() => {
    lastError.value = ''
  }, 4000)
}

// ---- 会话列表动作 ----
async function onToggleArchive(c: Conversation) {
  // 归档与置顶/免打扰同一 prefs 接口，只影响自己的收件箱
  try {
    await setPrefs(c.id, { archived: !c.archived })
    conversations.value = conversations.value.map((x) =>
      x.id === c.id ? { ...x, archived: !c.archived } : x,
    )
  } catch (err) {
    lastError.value = err instanceof Error ? err.message : '操作失败'
    window.setTimeout(() => {
      lastError.value = ''
    }, 4000)
  }
}

async function onInvite(convId: number, userIds: number[]) {
  try {
    await inviteConversation(convId, userIds)
    showNewChat.value = false
    void openConversation(convId)
  } catch (err) {
    lastError.value = err instanceof Error ? err.message : '邀请失败'
    window.setTimeout(() => {
      lastError.value = ''
    }, 4000)
  }
}

function onOpenConv(convId: number) {
  showSearch.value = false
  showFavorites.value = false
  void openConversation(convId)
}

/** 打开会话并通知插件（conv:open 事件）。 */
function onSelectConv(convId: number) {
  void openConversation(convId)
  host.notifyConvOpen(convId)
}

function onGlobalSearch(kw: string) {
  void runSearch(kw)
}

function jumpToHit(convId: number) {
  onOpenConv(convId)
}

// ---- 向上翻页：保持视觉位置 ----
async function onScrollTop() {
  const el = scroller.value
  if (!el || el.scrollTop > 60 || !hasMore.value) return
  const prevHeight = el.scrollHeight
  const inserted = await loadMore()
  if (inserted > 0) {
    await nextTick()
    el.scrollTop = el.scrollHeight - prevHeight + el.scrollTop
  }
}
function approvalRiskLabel(risk: string): string {
  switch (risk) {
    case 'read':
      return '读取'
    case 'write':
      return '写入'
    case 'external':
      return '外部调用'
    default:
      return risk || '未知'
  }
}

function approvalStatusLabel(status: string): string {
  switch (status) {
    case 'approved':
      return '已批准'
    case 'rejected':
      return '已拒绝'
    case 'timeout':
      return '已超时'
    case 'canceled':
      return '已取消'
    default:
      return status
  }
}
</script>

<template>
  <div class="chat">
    <ConvList
      :conversations="conversations"
      :active-id="activeId"
      @select="onSelectConv"
      @toggle-pin="togglePinned"
      @toggle-mute="toggleMuted"
      @toggle-archive="onToggleArchive"
      @remove="removeConv"
      @new-chat="showNewChat = true"
      @open-search="showSearch = true"
      @open-favorites="showFavorites = true"
      @open-plugins="showPluginDrawer = true"
    />

    <main class="chat__main" :class="{ 'is-with-plugins': pluginPanels.length }">
      <template v-if="activeId !== null">
        <header class="chat__head">
          <Avatar
            :name="activeTitle"
            :color="activeConv?.peer?.avatarColor"
            :group="activeConv?.type === 2"
            :size="28"
          />
          <div class="chat__head-body">
            <strong class="chat__title">{{ activeTitle }}</strong>
            <span v-if="activeConv?.type === 2" class="chat__sub num">{{ activeConv.memberCount }} 人</span>
            <span
              v-else-if="activeConv?.peer && chat.isOnline(activeConv.peer.id)"
              class="chat__sub is-online"
            >在线</span>
          </div>
          <!-- 单聊通话入口（站点开关控制显隐） -->
          <div v-if="callEnabled && activeConv?.type === 1 && activeConv.peer" class="chat__call">
            <button
              type="button"
              class="chat__call-btn"
              title="语音通话"
              @click="callOverlay?.startCall(activeConv.peer.id, 'audio', activeConv.id)"
            >📞</button>
            <button
              type="button"
              class="chat__call-btn"
              title="视频通话"
              @click="callOverlay?.startCall(activeConv.peer.id, 'video', activeConv.id)"
            >📹</button>
          </div>
        </header>

        <div ref="scroller" class="chat__messages" @scroll.passive="onScrollTop">
          <p v-if="loadingMore" class="chat__hint">加载更早的消息…</p>
          <button v-else-if="hasMore" type="button" class="chat__more" @click="onScrollTop">查看更早的消息</button>
          <p v-if="loading" class="chat__empty">加载中…</p>
          <p v-else-if="!messages.length" class="chat__empty">暂无消息，发送第一条吧</p>
          <MessageBubble
            v-for="m in messages"
            :key="m.clientMsgId || m.id"
            :message="m"
            :mine="m.senderKind !== 'agent' && m.senderId === myId"
            :conv-type="activeConv?.type ?? 1"
            :sender-name="m.senderId === myId ? '我' : (m.senderAgentName || memberNickname(m.senderId) || `用户 ${m.senderId}`)"
            :mentions-me="mentionsMe(m)"
            :favorited="m.id > 0 && isFavorited(m.id)"
            :custom-panel="customRenders[m.id] ?? null"
            @quote="replyTarget = m"
            @edit="beginEdit(m)"
            @recall="recallMessage(m.id)"
            @favorite="toggleFavorite(m)"
            @forward="forwardTarget = m"
            @react="toggleReaction(m.id, $event)"
            @resend="resend(m)"
            @preview="openPreview(m)"
          />

          <!-- Agent 工具审批卡片（agent_tool_call / agent_approval 驱动） -->
          <div v-if="activeApprovals.length" class="chat__approvals">
            <div
              v-for="a in activeApprovals"
              :key="a.approvalId"
              class="approval"
              :class="{ 'is-done': a.status !== 'pending' }"
            >
              <div class="approval__head">
                <strong>Agent 工具审批</strong>
                <span class="approval__risk" :class="`risk-${a.risk}`">{{ approvalRiskLabel(a.risk) }}</span>
              </div>
              <div class="approval__tool"><code>{{ a.tool }}</code></div>
              <pre class="approval__args">{{ a.argsSummary || '—' }}</pre>
              <div v-if="a.status === 'pending'" class="approval__actions">
                <button
                  type="button"
                  class="approval__btn is-primary"
                  @click="approveAgent(a.convId, a.approvalId, 'approve')"
                >
                  批准
                </button>
                <button
                  type="button"
                  class="approval__btn is-danger"
                  @click="approveAgent(a.convId, a.approvalId, 'reject')"
                >
                  拒绝
                </button>
              </div>
              <span v-else class="approval__status">{{ approvalStatusLabel(a.status) }}</span>
            </div>
          </div>
        </div>

        <!-- 编辑条：编辑中文本消息 -->
        <div v-if="editingId !== null" class="chat__editbar">
          <input
            ref="editInput"
            v-model="editingText"
            class="chat__edit-input"
            @keydown.enter="onEditEnter"
          />
          <button type="button" class="chat__link" @click="commitEdit">保存</button>
          <button type="button" class="chat__link" @click="editingId = null">取消</button>
        </div>

        <p v-if="typingNames.length" class="chat__typing">{{ typingNames.join('、') }} 正在输入…</p>
        <Composer
          :conv="activeConv"
          :members="members"
          :reply-target="replyTarget"
          :my-id="myId"
          :draft="draftOf(activeId)"
          :uploading="uploadCount > 0"
          :error="lastError"
          @send="onSend"
          @media="onMedia"
          @typing="notifyTyping"
          @update:draft="saveDraft(activeId, $event)"
          @clear-reply="replyTarget = null"
        />
      </template>
      <div v-else class="chat__placeholder">
        <p>选择一个会话开始聊天</p>
        <p class="chat__placeholder-sub">支持文本、图片、语音、视频消息；右键会话可置顶/免打扰/归档</p>
        <button type="button" class="chat__placeholder-btn" @click="showNewChat = true">新建会话</button>
      </div>
    </main>

    <!-- 插件侧栏面板列（有面板时出现） -->
    <aside v-if="pluginPanels.length" class="chat__plugins">
      <PluginPanel
        v-for="entry in pluginPanels"
        :key="entry.pluginId"
        :plugin-id="entry.pluginId"
        :panel="entry.panel"
        @action="(pid, action, value) => host.panelAction(pid, action, value)"
        @remove="host.panelAction($event, 'removePanel')"
      />
    </aside>

    <!-- 弹层 -->
    <NewChatDialog
      v-if="showNewChat"
      :friends="friends"
      :group-conv="null"
      :members="[]"
      @close="showNewChat = false"
      @start-single="startSingle($event).then(() => (showNewChat = false))"
      @create-group="startGroup($event).then(() => (showNewChat = false))"
      @invite="onInvite"
    />
    <SearchPanel
      v-if="showSearch"
      :hits="searchHits"
      :searching="searching"
      :active-title="activeTitle"
      :has-active="activeId !== null"
      @close="showSearch = false"
      @search="onGlobalSearch"
      @open-conv="jumpToHit"
    />
    <FavoritesDrawer
      v-if="showFavorites"
      :favorites="favorites"
      @close="showFavorites = false"
      @open-conv="onOpenConv"
    />
    <ForwardDialog
      :target="forwardTarget"
      :conversations="conversations"
      :active-id="activeId"
      @close="forwardTarget = null"
      @forward="forwardMessage($event, forwardTarget!); forwardTarget = null"
    />
    <ImageLightbox :src-path="previewSrc" @close="previewSrc = null" />
    <CallOverlay ref="callOverlay" :send="chat.sendFrame" :self-id="myId" @error="showCallError" />
    <PluginDrawer v-if="showPluginDrawer" :host="host" @close="showPluginDrawer = false" />
  </div>
</template>

<style scoped>
.chat {
  display: grid;
  grid-template-columns: 280px 1fr;
  height: 100%;
  color: var(--mc-text);
  background: var(--mc-bg-page);
}

/* 有插件面板时扩展第三列 */
.chat:has(.chat__plugins) {
  grid-template-columns: 280px 1fr 300px;
}

.chat__plugins {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  border-left: 1px solid var(--mc-hairline);
  background: var(--mc-bg-container);
  overflow-y: auto;
  padding: 8px 0;
}

.chat__plugins > * {
  min-height: 0;
}

.chat__main {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.chat__head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--mc-hairline);
  background: var(--mc-bg-container);
}

.chat__title {
  font-size: var(--mc-fs-title);
}

.chat__sub {
  font-size: var(--mc-fs-caption);
  color: var(--mc-text-faint);
}

.chat__sub.is-online {
  color: var(--mc-success);
}

.chat__call {
  margin-left: auto;
  display: flex;
  gap: 6px;
}

.chat__call-btn {
  width: 30px;
  height: 30px;
  border: none;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-bg-raised);
  color: var(--mc-brand);
  font-size: var(--mc-fs-body);
  cursor: pointer;
}

.chat__call-btn:hover {
  background: var(--mc-brand);
  color: #fff;
}

.chat__messages {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.chat__hint,
.chat__empty {
  margin: 0;
  text-align: center;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.chat__more {
  margin: 0 auto;
  padding: 4px 14px;
  border: none;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-bg-raised);
  color: var(--mc-text-muted);
  font-size: var(--mc-fs-sm);
  cursor: pointer;
}

.chat__placeholder {
  margin: auto;
  text-align: center;
  color: var(--mc-text-faint);
}

.chat__placeholder-sub {
  font-size: var(--mc-fs-sm);
}

.chat__placeholder-btn {
  margin-top: 14px;
  padding: 8px 20px;
  border: none;
  border-radius: var(--mc-radius-sm);
  background: var(--mc-brand);
  color: #fff;
  font-size: var(--mc-fs-body);
  cursor: pointer;
}

.chat__placeholder-btn:hover {
  background: var(--mc-brand-hover);
}

.chat__typing {
  margin: 0;
  padding: 0 16px 4px;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.chat__editbar {
  display: flex;
  gap: 6px;
  padding: 6px 16px;
  border-top: 1px solid var(--mc-hairline);
  background: var(--mc-bg-container);
}

.chat__edit-input {
  flex: 1;
  padding: 7px 10px;
  border: 1px solid var(--mc-hairline);
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-page);
  color: var(--mc-text);
  font: inherit;
  font-size: var(--mc-fs-body);
}

.chat__link {
  border: none;
  background: none;
  color: var(--mc-link);
  cursor: pointer;
  font-size: var(--mc-fs-sm);
}
</style>

<style scoped>
.chat__approvals {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 4px 0 8px;
  max-width: 520px;
}

.approval {
  padding: 10px 12px;
  border: 1px solid var(--mc-brand);
  border-radius: var(--mc-radius-md);
  background: var(--mc-bg-container);
  font-size: var(--mc-fs-sm);
}

.approval.is-done {
  border-color: var(--mc-hairline);
  opacity: 0.85;
}

.approval__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 6px;
}

.approval__risk {
  padding: 1px 6px;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-bg-raised);
  color: var(--mc-text-muted);
  font-size: 11px;
}

.approval__risk.risk-write,
.approval__risk.risk-external {
  color: var(--mc-danger);
}

.approval__args {
  margin: 6px 0;
  padding: 6px 8px;
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-raised);
  white-space: pre-wrap;
  word-break: break-word;
  font-size: 12px;
  max-height: 140px;
  overflow: auto;
}

.approval__actions {
  display: flex;
  gap: 8px;
  margin-top: 6px;
}

.approval__btn {
  padding: 6px 14px;
  border: none;
  border-radius: var(--mc-radius-sm);
  cursor: pointer;
  font-size: var(--mc-fs-sm);
}

.approval__btn.is-primary {
  background: var(--mc-brand);
  color: #fff;
}

.approval__btn.is-danger {
  background: var(--mc-bg-raised);
  color: var(--mc-danger);
}

.approval__status {
  color: var(--mc-text-muted);
  font-size: 12px;
}
</style>
