<script setup lang="ts">
/**
 * 描述式 UI 白名单渲染器（递归）。
 * 输入必经 uiDesc.validateUIDesc / validatePanel 校验（宿主侧唯一闸门），
 * 本组件只做白名单组件 → 原生控件的映射；props 只含原始值，无注入面。
 */
import { computed, ref, type PropType } from 'vue'

import { attachmentSrc } from '../../core/network'
import type { UIDescNode } from '../../core/plugin/types'

const props = defineProps({
  node: { type: Object as PropType<UIDescNode>, required: true },
  /** 附件地址是否为本站 uploads（图片渲染要过 mcattach 代理） */
})

const emit = defineEmits<{
  (e: 'action', action: string, value?: unknown): void
}>()

const inputValue = ref(String(props.node.props.value ?? ''))
const checked = ref(props.node.props.checked === true)
const switched = ref(props.node.props.on === true)

const imgSrc = computed(() => {
  const src = String(props.node.props.src ?? '')
  if (!src) return ''
  // 站内 uploads 走 mcattach 代理，外链（校验层已限 http/https）直接渲染
  if (src.startsWith('/uploads/')) return attachmentSrc(src)
  return src
})

function fire() {
  if (props.node.action) emit('action', props.node.action, props.node.component === 'input' || props.node.component === 'textarea' ? inputValue.value : undefined)
}

function onCheck() {
  checked.value = !checked.value
  if (props.node.action) emit('action', props.node.action, checked.value)
}

function onSwitch() {
  switched.value = !switched.value
  if (props.node.action) emit('action', props.node.action, switched.value)
}

function onSelect(ev: Event) {
  const v = (ev.target as HTMLSelectElement).value
  if (props.node.action) emit('action', props.node.action, v)
}
</script>

<template>
  <!-- 结构类 -->
  <div v-if="node.component === 'card'" class="dn-card">
    <div v-if="node.props.title" class="dn-card__title">{{ node.props.title }}</div>
    <DeclarativeNode
      v-for="(c, i) in node.children ?? []"
      :key="i"
      :node="c"
      @action="(a, v) => emit('action', a, v)"
    />
  </div>

  <div v-else-if="node.component === 'list'" class="dn-list">
    <div v-for="(c, i) in node.children ?? []" :key="i" class="dn-list__item">
      <DeclarativeNode :node="c" @action="(a, v) => emit('action', a, v)" />
    </div>
  </div>

  <hr v-else-if="node.component === 'divider'" class="dn-divider" />

  <!-- 文本类 -->
  <span v-else-if="node.component === 'text'" class="dn-text">{{ node.props.content }}</span>

  <span v-else-if="node.component === 'badge'" class="dn-badge" :class="{ 'is-danger': node.props.tone === 'danger' }">{{ node.props.text }}</span>

  <a
    v-else-if="node.component === 'link'"
    class="dn-link"
    :href="String(node.props.href ?? '')"
    target="_blank"
    rel="noopener noreferrer"
  >{{ node.props.text || node.props.href }}</a>

  <img v-else-if="node.component === 'image'" class="dn-img" :src="imgSrc" :alt="String(node.props.alt ?? '')" />

  <div v-else-if="node.component === 'progress'" class="dn-progress">
    <div class="dn-progress__bar" :style="{ width: `${Math.max(0, Math.min(100, Number(node.props.value ?? 0)))}%` }" />
  </div>

  <!-- 交互类 -->
  <button v-else-if="node.component === 'button'" type="button" class="dn-btn" @click="fire">
    {{ node.props.text }}
  </button>

  <input
    v-else-if="node.component === 'input'"
    v-model="inputValue"
    class="dn-input"
    :placeholder="String(node.props.placeholder ?? '')"
    @keyup.enter="fire"
  />

  <textarea
    v-else-if="node.component === 'textarea'"
    v-model="inputValue"
    class="dn-textarea"
    rows="3"
    :placeholder="String(node.props.placeholder ?? '')"
  />

  <label v-else-if="node.component === 'checkbox'" class="dn-check">
    <input type="checkbox" :checked="checked" @change="onCheck" />
    <span>{{ node.props.text }}</span>
  </label>

  <button v-else-if="node.component === 'switch'" type="button" class="dn-switch" :class="{ 'is-on': switched }" @click="onSwitch">
    <span class="dn-switch__knob" />
  </button>

  <select v-else-if="node.component === 'select'" class="dn-select" @change="onSelect">
    <option v-for="(o, i) in String(node.props.options ?? '').split(',')" :key="i" :value="o">{{ o }}</option>
  </select>

  <!-- 状态类 -->
  <div v-else-if="node.component === 'empty'" class="dn-center">
    <span class="dn-empty-icon">📭</span>
    <span class="dn-text">{{ node.props.text || '暂无内容' }}</span>
  </div>

  <div v-else-if="node.component === 'loading'" class="dn-center">
    <span class="dn-spinner" />
    <span class="dn-text">{{ node.props.text || '加载中…' }}</span>
  </div>

  <!-- 暂未支持的组件：降级为文本占位（校验层已放行，渲染层兜底） -->
  <span v-else class="dn-text dn-unsupported">[{{ node.component }}]</span>
</template>

<style scoped>
.dn-card {
  padding: 10px 12px;
  border: 1px solid var(--mc-hairline);
  border-radius: var(--mc-radius-md);
  background: var(--mc-bg-page);
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.dn-card__title {
  font-size: var(--mc-fs-emphasis);
  font-weight: 600;
}

.dn-list {
  display: flex;
  flex-direction: column;
}

.dn-list__item {
  padding: 6px 2px;
  border-bottom: 1px solid var(--mc-hairline);
}

.dn-list__item:last-child {
  border-bottom: none;
}

.dn-divider {
  border: none;
  border-top: 1px solid var(--mc-hairline);
  margin: 4px 0;
}

.dn-text {
  font-size: var(--mc-fs-body);
  color: var(--mc-text);
  word-break: break-word;
  line-height: 1.5;
}

.dn-badge {
  display: inline-block;
  padding: 1px 8px;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-brand);
  color: #fff;
  font-size: var(--mc-fs-caption);
}

.dn-badge.is-danger {
  background: var(--mc-danger);
}

.dn-link {
  color: var(--mc-link);
  font-size: var(--mc-fs-body);
  text-decoration: underline;
  text-underline-offset: 2px;
  word-break: break-all;
}

.dn-img {
  max-width: 100%;
  max-height: 180px;
  border-radius: var(--mc-radius-sm);
}

.dn-progress {
  height: 6px;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-bg-raised);
  overflow: hidden;
}

.dn-progress__bar {
  height: 100%;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-brand);
  transition: width var(--mc-dur-base) var(--mc-ease-out);
}

.dn-btn {
  padding: 6px 14px;
  border: none;
  border-radius: var(--mc-radius-sm);
  background: var(--mc-brand);
  color: #fff;
  font-size: var(--mc-fs-body);
  cursor: pointer;
}

.dn-btn:hover {
  filter: brightness(1.08);
}

.dn-input,
.dn-textarea,
.dn-select {
  width: 100%;
  padding: 7px 10px;
  border: 1px solid var(--mc-hairline);
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-container);
  color: var(--mc-text);
  font: inherit;
  font-size: var(--mc-fs-body);
  box-sizing: border-box;
}

.dn-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: var(--mc-fs-body);
  cursor: pointer;
}

.dn-switch {
  width: 36px;
  height: 20px;
  border: none;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-bg-raised);
  position: relative;
  cursor: pointer;
  transition: background var(--mc-dur-instant) var(--mc-ease-in-out);
}

.dn-switch.is-on {
  background: var(--mc-brand);
}

.dn-switch__knob {
  position: absolute;
  top: 2px;
  left: 2px;
  width: 16px;
  height: 16px;
  border-radius: var(--mc-radius-pill);
  background: #fff;
  transition: transform var(--mc-dur-instant) var(--mc-ease-in-out);
}

.dn-switch.is-on .dn-switch__knob {
  transform: translateX(16px);
}

.dn-center {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 6px;
  padding: 12px 0;
}

.dn-empty-icon {
  font-size: 26px;
}

.dn-spinner {
  width: 18px;
  height: 18px;
  border: 2px solid var(--mc-hairline);
  border-top-color: var(--mc-brand);
  border-radius: var(--mc-radius-pill);
  animation: dn-spin 0.8s linear infinite;
}

@keyframes dn-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .dn-spinner,
  .dn-switch,
  .dn-switch__knob,
  .dn-progress__bar {
    animation: none;
    transition: none;
  }
}

.dn-unsupported {
  color: var(--mc-text-faint);
  font-size: var(--mc-fs-sm);
}
</style>
