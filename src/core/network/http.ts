import { invoke } from '@tauri-apps/api/core'

import { API_BASE, CLIENT_HEADERS } from './config'

let token: string | null = null

/** 令牌只存系统钥匙串（Windows 凭据管理器 / macOS Keychain / Linux Secret Service）；
 *  纯浏览器 dev（npm run dev）无 Tauri runtime 时回退内存态，不写 localStorage。 */
export async function setToken(t: string | null) {
  token = t
  try {
    await invoke(t ? 'save_token' : 'clear_token', t ? { token: t } : {})
  } catch {
    // 钥匙串不可用（如浏览器 dev）时不阻断登录流程，仅内存持有
  }
}

export async function restoreToken(): Promise<string | null> {
  try {
    token = await invoke<string | null>('load_token')
  } catch {
    token = null
  }
  return token
}

export function currentToken() {
  return token
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

/** 主仓库 REST：Bearer 认证（不认 cookie），统一携带 X-Client-*。401 清本地登录态。 */
export async function request<T = unknown>(
  path: string,
  init: RequestInit = {},
  query?: Record<string, string | undefined>,
  body?: unknown,
): Promise<T> {
  let url = `${API_BASE}/api${path}`
  if (query) {
    const q = new URLSearchParams()
    Object.entries(query).forEach(([k, v]) => {
      if (v !== undefined && v !== '') q.set(k, v)
    })
    const qs = q.toString()
    if (qs) url += `?${qs}`
  }
  const headers = new Headers(init.headers)
  const payload = body === undefined ? init.body : JSON.stringify(body)
  if (!payload || typeof payload === 'string') headers.set('Content-Type', 'application/json')
  Object.entries(CLIENT_HEADERS).forEach(([k, v]) => headers.set(k, v))
  if (token) headers.set('Authorization', `Bearer ${token}`)

  // 跨源请求带凭据：核心允许 FRONTEND_URL 白名单来源；扫码 Cookie 绑定在
  // 同站部署下依赖它，跨站部署由 /auth/qr/status 的 bind 令牌兜底。
  const res = await fetch(url, { ...init, body: payload, headers, credentials: 'include' })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    if (res.status === 401) setToken(null)
    const msg = typeof data.error === 'string' ? data.error : '请求失败'
    throw new ApiError(msg, res.status)
  }
  return data as T
}

/** 媒体上传：multipart 交给运行时补 boundary，不手动设 Content-Type。 */
export async function upload<T = unknown>(path: string, file: File | Blob, filename = 'file'): Promise<T> {
  const form = new FormData()
  form.append('file', file, filename)
  const headers = new Headers()
  Object.entries(CLIENT_HEADERS).forEach(([k, v]) => headers.set(k, v))
  if (token) headers.set('Authorization', `Bearer ${token}`)

  const res = await fetch(`${API_BASE}/api${path}`, { method: 'POST', body: form, headers, credentials: 'include' })
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>
  if (!res.ok) {
    if (res.status === 401) setToken(null)
    const msg = typeof data.error === 'string' ? data.error : '上传失败'
    throw new ApiError(msg, res.status)
  }
  return data as T
}

/** 文本响应下载（插件 JS 代码等）：带 Bearer，非 2xx 返回空串由调用方判失败。 */
export async function requestText(path: string): Promise<string> {
  const headers = new Headers()
  Object.entries(CLIENT_HEADERS).forEach(([k, v]) => headers.set(k, v))
  if (token) headers.set('Authorization', `Bearer ${token}`)
  const res = await fetch(`${API_BASE}/api${path}`, { headers })
  if (!res.ok) return ''
  return res.text()
}

/** 字节流上传并返回原始响应（插件安装需要读 X-Plugin-* 响应头）。 */
export async function uploadRaw(path: string, body: Blob | File): Promise<Response> {
  const headers = new Headers()
  headers.set('Content-Type', 'application/octet-stream')
  Object.entries(CLIENT_HEADERS).forEach(([k, v]) => headers.set(k, v))
  if (token) headers.set('Authorization', `Bearer ${token}`)
  return fetch(`${API_BASE}/api${path}`, { method: 'POST', body, headers })
}
