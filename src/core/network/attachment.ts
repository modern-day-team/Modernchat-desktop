import { convertFileSrc, invoke } from '@tauri-apps/api/core'

import { API_BASE, CLIENT_HEADERS } from './config'
import { currentToken } from './http'

/**
 * 附件地址解析：消息里的媒体 content 是站内相对地址（/uploads/...）。
 *
 * - Tauri 运行时：转成 mcattach:// 协议，由 Rust 侧带 Bearer 代取（<img> 无法自定义
 *   请求头，而页面 Origin 与主站不同源也拿不到 mc_auth cookie）。
 * - 纯浏览器 dev：用 fetch(Bearer) 拉成 blob，再生成 object URL；按路径缓存，
 *   同一附件只拉一次。
 */
export function inTauri(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window
}

/** 消息 content 是否为站内附件地址（/uploads/ 开头）。 */
export function isUploadPath(content: string): boolean {
  return content.startsWith('/uploads/')
}

const blobCache = new Map<string, string>()
const blobPending = new Map<string, Promise<string>>()

async function blobUrl(path: string): Promise<string> {
  const cached = blobCache.get(path)
  if (cached) return cached
  const pending = blobPending.get(path)
  if (pending) return pending

  const task = (async () => {
    const headers: Record<string, string> = { ...CLIENT_HEADERS }
    const token = currentToken()
    if (token) headers.Authorization = `Bearer ${token}`
    const res = await fetch(`${API_BASE}${path}`, { headers })
    if (!res.ok) throw new Error(`附件加载失败（${res.status}）`)
    const blob = await res.blob()
    const url = URL.createObjectURL(blob)
    blobCache.set(path, url)
    return url
  })()
  blobPending.set(path, task)
  try {
    return await task
  } finally {
    blobPending.delete(path)
  }
}

/** 应用启动时调用：把主站根地址同步给 Rust 附件代理（单一配置源在前端）。 */
export async function initAttachmentProxy(): Promise<void> {
  if (!inTauri()) return
  try {
    await invoke('set_attach_root', { base: API_BASE })
  } catch {
    // 纯浏览器 dev 无 Tauri runtime：忽略
  }
}

/** 站内附件地址 → 可直接放进 <img src>/<audio src> 的 URL。 */
export function attachmentSrc(path: string): string {
  if (!isUploadPath(path)) return path
  if (inTauri()) return convertFileSrc(path, 'mcattach')
  // 浏览器 dev：blob URL 需要异步生成（见 resolveAttachment）
  return ''
}

/** 异步解析：Tauri 下同步可得；浏览器 dev 下拉 blob 生成 object URL（带缓存）。 */
export async function resolveAttachment(path: string): Promise<string> {
  if (!isUploadPath(path)) return path
  if (inTauri()) return attachmentSrc(path)
  try {
    return await blobUrl(path)
  } catch {
    return ''
  }
}
