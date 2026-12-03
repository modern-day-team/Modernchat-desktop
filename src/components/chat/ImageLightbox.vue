<script setup lang="ts">
import { computed } from 'vue'

import { useAttachment } from '../../composables/useAttachment'

const props = defineProps<{ srcPath: string | null }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const { src } = useAttachment(() => props.srcPath ?? '')

const visible = computed(() => !!props.srcPath)
</script>

<template>
  <Teleport to="body">
    <div v-if="visible" class="lightbox" @click.self="emit('close')">
      <img v-if="src" :src="src" alt="图片预览" />
      <button type="button" class="lightbox__close" @click="emit('close')">关闭</button>
    </div>
  </Teleport>
</template>

<style scoped>
.lightbox {
  position: fixed;
  inset: 0;
  z-index: 100;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgb(0 0 0 / 75%);
  cursor: zoom-out;
}

.lightbox img {
  max-width: 92vw;
  max-height: 92vh;
  border-radius: var(--mc-radius-md);
  cursor: default;
}

.lightbox__close {
  position: absolute;
  top: 16px;
  right: 16px;
  padding: 6px 14px;
  border: none;
  border-radius: var(--mc-radius-pill);
  background: rgb(255 255 255 / 12%);
  color: #fff;
  cursor: pointer;
  font-size: var(--mc-fs-sm);
}
</style>
