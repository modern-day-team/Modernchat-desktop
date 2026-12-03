import { ref, watch, type Ref } from 'vue'

import { isUploadPath, resolveAttachment } from '../core/network'

/**
 * 附件地址 → 可渲染 URL 的异步解析（浏览器 dev 需要 blob 往返）。
 * Tauri 下 resolveAttachment 同步返回 mcattach 地址，立即就绪。
 * path 为响应式 getter：消息内容变化（乐观替换）自动重解析。
 */
export function useAttachment(path: () => string): { src: Ref<string> } {
  const src = ref('')
  let seq = 0
  watch(
    path,
    (p) => {
      if (!p || !isUploadPath(p)) {
        src.value = p
        return
      }
      const mySeq = ++seq
      void resolveAttachment(p).then((url) => {
        // 只接受最新一次请求的结果，防止旧消息的慢响应覆盖新地址
        if (mySeq === seq) src.value = url
      })
    },
    { immediate: true },
  )
  return { src }
}
