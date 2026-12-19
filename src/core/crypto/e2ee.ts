// E2EE 会话消息加解密：与主仓库 web/src/core/crypto/message.ts 同口径。
// 信封 = 'enc1.' + base64url([ver=1][nonce12][ciphertext+tag])；
// AES-256-GCM，AAD = 'mc-e2ee|<convId>|<purpose>'（purpose=msg/edit）。
// 会话密钥（32 字节）由服务端托管，经 GET /api/e2ee/conversations/:id/key 下发（base64url）。
export const ENC_PREFIX = 'enc1.'
export type E2eePurpose = 'msg' | 'edit'

const B64URL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'
const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()

/** TS 6 的 Uint8Array 底层是 ArrayBufferLike，Web Cryptography 的 BufferSource 要求 ArrayBuffer。 */
export function buf(v: Uint8Array): ArrayBuffer {
  return v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength) as ArrayBuffer
}

export function utf8Encode(s: string): Uint8Array {
  return textEncoder.encode(s)
}

export function utf8Decode(b: Uint8Array): string {
  return textDecoder.decode(buf(b))
}

export function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((n, p) => n + p.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const p of parts) {
    out.set(p, offset)
    offset += p.length
  }
  return out
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0
    const b = bytes[i + 1] ?? 0
    const c = bytes[i + 2] ?? 0
    out += B64URL[a >> 2] ?? ''
    out += B64URL[((a & 3) << 4) | (b >> 4)] ?? ''
    if (i + 1 < bytes.length) out += B64URL[((b & 15) << 2) | (c >> 6)] ?? ''
    if (i + 2 < bytes.length) out += B64URL[c & 63] ?? ''
  }
  return out
}

export function base64UrlToBytes(s: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('invalid base64url')
  const out: number[] = []
  for (let i = 0; i < s.length; i += 4) {
    const c0 = B64URL.indexOf(s[i] ?? '')
    const c1 = B64URL.indexOf(s[i + 1] ?? '')
    const c2 = B64URL.indexOf(s[i + 2] ?? '')
    const c3 = B64URL.indexOf(s[i + 3] ?? '')
    if (c0 < 0 || (i + 1 < s.length && c1 < 0) || (i + 2 < s.length && c2 < 0) || (i + 3 < s.length && c3 < 0)) {
      throw new Error('invalid base64url')
    }
    out.push((c0 << 2) | (c1 >> 4))
    if (i + 2 < s.length) out.push(((c1 & 15) << 4) | (c2 >> 2))
    if (i + 3 < s.length) out.push(((c2 & 3) << 6) | c3)
  }
  return new Uint8Array(out)
}

/** 解析服务端托管的会话密钥（base64url 32 字节）。 */
export function parseConversationKey(key: string): Uint8Array {
  const raw = base64UrlToBytes(key.trim())
  if (raw.length !== 32) throw new Error('会话密钥长度无效')
  return raw
}

export function isEncrypted(content: unknown): content is string {
  return typeof content === 'string' && content.startsWith(ENC_PREFIX)
}

function webcrypto(): Crypto {
  const c = globalThis.crypto
  if (!c?.subtle) throw new Error('当前环境不支持 Web Crypto')
  return c
}

async function importCk(ck: Uint8Array, usages: KeyUsage[]): Promise<CryptoKey> {
  return webcrypto().subtle.importKey('raw', buf(ck), { name: 'AES-GCM' }, false, usages)
}

function aadFor(convId: number, purpose: E2eePurpose): Uint8Array {
  return utf8Encode('mc-e2ee|' + convId + '|' + purpose)
}

export async function encryptContent(
  plain: string,
  ck: Uint8Array,
  convId: number,
  purpose: E2eePurpose,
): Promise<string> {
  const key = await importCk(ck, ['encrypt'])
  const c = webcrypto()
  const nonce = c.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(
    await c.subtle.encrypt(
      { name: 'AES-GCM', iv: buf(nonce), additionalData: buf(aadFor(convId, purpose)) },
      key,
      buf(utf8Encode(plain)),
    ),
  )
  return ENC_PREFIX + bytesToBase64Url(concatBytes(new Uint8Array([1]), nonce, ct))
}

export async function decryptContent(
  envelope: string,
  ck: Uint8Array,
  convId: number,
  purpose: E2eePurpose,
): Promise<string> {
  if (!isEncrypted(envelope)) throw new Error('消息不是加密信封')
  const raw = base64UrlToBytes(envelope.slice(ENC_PREFIX.length))
  if (raw.length < 1 + 12 + 16 || raw[0] !== 1) throw new Error('加密信封格式无效')
  const nonce = raw.subarray(1, 13)
  const ct = raw.subarray(13)
  const key = await importCk(ck, ['decrypt'])
  const plain = await webcrypto().subtle.decrypt(
    { name: 'AES-GCM', iv: buf(nonce), additionalData: buf(aadFor(convId, purpose)) },
    key,
    buf(ct),
  )
  return utf8Decode(new Uint8Array(plain))
}

/**
 * 瞬时解密失败重试（与主仓库 web/src/stores/e2ee.ts #181-#184 同口径）。
 *
 * 会话密钥拉取 / 账号解锁可能比消息到达晚几毫秒，首次失败不代表真失败。
 * 最多 5 次尝试，间隔 100/250/450/650ms（与主仓库当前 DECRYPT_RETRY_DELAYS 一致）；
 * 全部失败才返回 null，由调用方显示「无法解密的加密消息」占位
 * （绝不把密文当明文/媒体地址）。
 */
export const E2EE_DECRYPT_BACKOFF_MS = [100, 250, 450, 650] as const

export async function decryptWithRetry<T>(
  attempt: () => Promise<T | null>,
  backoffMs: readonly number[] = E2EE_DECRYPT_BACKOFF_MS,
): Promise<T | null> {
  for (let i = 0; i <= backoffMs.length; i++) {
    try {
      const result = await attempt()
      if (result != null) return result
    } catch {
      // 瞬时取钥 / 解密失败：退避后重试。
    }
    if (i < backoffMs.length) {
      await new Promise<void>((resolve) => setTimeout(resolve, backoffMs[i]))
    }
  }
  return null
}

/** 端侧 Agent 信封：E2EE 会话里客户端本地解密后得到 `{v:1,kind:"agent",agent,text}`。 */
export interface AgentEnvelope {
  v: 1
  kind: 'agent'
  agent: { id: number; name: string; color: string }
  text: string
}

export function decodeAgentEnvelope(plain: string): AgentEnvelope | null {
  if (!plain.startsWith('{')) return null
  try {
    const raw = JSON.parse(plain) as Partial<AgentEnvelope>
    if (raw?.v !== 1 || raw.kind !== 'agent' || typeof raw.text !== 'string') return null
    if (!raw.agent || typeof raw.agent.name !== 'string') return null
    return {
      v: 1,
      kind: 'agent',
      agent: {
        id: typeof raw.agent.id === 'number' ? raw.agent.id : 0,
        name: raw.agent.name,
        color: typeof raw.agent.color === 'string' ? raw.agent.color : '#0052D9',
      },
      text: raw.text,
    }
  } catch {
    return null
  }
}
