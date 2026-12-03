<script setup lang="ts">
import { computed } from 'vue'

const props = withDefaults(
  defineProps<{
    name: string
    color?: string
    size?: number
    /** 群聊样式：圆角方形底色块 */
    group?: boolean
  }>(),
  { color: '#7b8290', size: 32, group: false },
)

/** 名字首字（英文取大写首字母，中文取第一个字）。 */
const initial = computed(() => {
  const n = props.name?.trim() ?? ''
  if (!n) return '?'
  const ch = [...n][0]
  return /[a-z]/i.test(ch) ? ch.toUpperCase() : ch
})
</script>

<template>
  <span
    class="avatar"
    :class="{ 'is-group': group }"
    :style="{
      width: `${size}px`,
      height: `${size}px`,
      background: color,
      fontSize: `${Math.round(size * 0.45)}px`,
    }"
  >{{ initial }}</span>
</template>

<style scoped>
.avatar {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: var(--mc-radius-pill);
  color: #fff;
  user-select: none;
}

.avatar.is-group {
  border-radius: var(--mc-radius-md);
}
</style>
