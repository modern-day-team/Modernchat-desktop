<script setup lang="ts">
/**
 * 插件侧栏面板容器：标题 + 描述式 UI 节点 + 动作回传。
 * 面板内容来自宿主 state.panels[pluginId]（已过 validatePanel 校验）。
 */
import type { PropType } from 'vue'

import type { PanelDesc } from '../../core/plugin/types'
import DeclarativeNode from './DeclarativeNode.vue'

defineProps({
  pluginId: { type: Number, required: true },
  panel: { type: Object as PropType<PanelDesc>, required: true },
})

const emit = defineEmits<{
  (e: 'action', pluginId: number, action: string, value?: unknown): void
  (e: 'remove', pluginId: number): void
}>()
</script>

<template>
  <div class="pp">
    <header class="pp__head">
      <strong class="pp__title">{{ panel.title || '插件面板' }}</strong>
      <button type="button" class="pp__close" title="收起面板" @click="emit('remove', pluginId)">✕</button>
    </header>
    <div class="pp__body">
      <DeclarativeNode
        v-for="(node, i) in panel.body"
        :key="i"
        :node="node"
        @action="(a, v) => emit('action', pluginId, a, v)"
      />
    </div>
  </div>
</template>

<style scoped>
.pp {
  display: flex;
  flex-direction: column;
  min-height: 0;
}

.pp__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  border-bottom: 1px solid var(--mc-hairline);
}

.pp__title {
  font-size: var(--mc-fs-emphasis);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pp__close {
  border: none;
  background: none;
  color: var(--mc-text-faint);
  cursor: pointer;
  font-size: var(--mc-fs-sm);
  padding: 2px 6px;
}

.pp__close:hover {
  color: var(--mc-danger);
}

.pp__body {
  flex: 1;
  overflow-y: auto;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
</style>
