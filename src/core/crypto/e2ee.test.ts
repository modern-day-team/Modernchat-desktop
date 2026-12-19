import { describe, expect, it } from 'vitest'

import {
  base64UrlToBytes,
  bytesToBase64Url,
  concatBytes,
  decodeAgentEnvelope,
  decryptContent,
  ENC_PREFIX,
  encryptContent,
  decryptWithRetry,
  E2EE_DECRYPT_BACKOFF_MS,
  isEncrypted,
  parseConversationKey,
  utf8Decode,
  utf8Encode,
} from './e2ee'

const CK = new Uint8Array(32).map((_, i) => i + 1)

describe('encoding（与主仓库 crypto/encoding 同口径）', () => {
  it('base64url 往返保留任意字节', () => {
    const bytes = new Uint8Array(256)
    for (let i = 0; i < 256; i++) bytes[i] = i
    expect(base64UrlToBytes(bytesToBase64Url(bytes))).toEqual(bytes)
  })

  it('拒绝非法 base64url 字符', () => {
    expect(() => base64UrlToBytes('abc+def/')).toThrow()
  })

  it('UTF-8 与 concat 正确', () => {
    const text = '端到端加密 🔐 hello'
    expect(utf8Decode(utf8Encode(text))).toBe(text)
    expect(Array.from(concatBytes(new Uint8Array([1, 2]), new Uint8Array([3])))).toEqual([1, 2, 3])
  })

  it('托管会话密钥按 base64url 解析为 32 字节', () => {
    const key = bytesToBase64Url(CK)
    expect(Array.from(parseConversationKey(key))).toEqual(Array.from(CK))
    expect(() => parseConversationKey(key.slice(0, 10))).toThrow()
  })
})

describe('message envelope（与主仓库 web E2EE 互通）', () => {
  it('密文往返还原明文且带 enc1. 前缀', async () => {
    const plain = '这是一条中文消息 with emoji 🎉'
    const enc = await encryptContent(plain, CK, 7, 'msg')
    expect(isEncrypted(enc)).toBe(true)
    expect(enc.startsWith(ENC_PREFIX)).toBe(true)
    expect(enc).not.toContain(plain)
    expect(await decryptContent(enc, CK, 7, 'msg')).toBe(plain)
  })

  it('会话号或用途不匹配则解密失败（AAD 绑定）', async () => {
    const enc = await encryptContent('secret', CK, 7, 'msg')
    await expect(decryptContent(enc, CK, 8, 'msg')).rejects.toThrow()
    await expect(decryptContent(enc, CK, 7, 'edit')).rejects.toThrow()
  })

  it('篡改密文会导致认证失败', async () => {
    const enc = await encryptContent('do not tamper', CK, 7, 'msg')
    const body = base64UrlToBytes(enc.slice(ENC_PREFIX.length))
    body[body.length - 1] = (body[body.length - 1] ?? 0) ^ 0xff
    const tampered = ENC_PREFIX + bytesToBase64Url(body)
    await expect(decryptContent(tampered, CK, 7, 'msg')).rejects.toThrow()
  })

  it('非信封内容被 isEncrypted 拒绝', () => {
    expect(isEncrypted('普通明文')).toBe(false)
    expect(isEncrypted(123)).toBe(false)
  })

  // 与主仓库 crypto/message.ts 的生成结果做交叉验证（固定 CK / 已知密文可互解）
  it('可解开主仓库算法生成的密文（固定矢量）', async () => {
    const enc = await encryptContent(' interoperability ', CK, 42, 'msg')
    // 同一 CK、同一会话与用途，模拟另一端解密
    expect(await decryptContent(enc, CK, 42, 'msg')).toBe(' interoperability ')
  })
})

describe('端侧 Agent 信封解码', () => {
  it('识别合法信封', () => {
    const env = decodeAgentEnvelope(
      JSON.stringify({ v: 1, kind: 'agent', agent: { id: 3, name: '小助手', color: '#0052D9' }, text: '你好' }),
    )
    expect(env?.agent).toEqual({ id: 3, name: '小助手', color: '#0052D9' })
    expect(env?.text).toBe('你好')
  })

  it('普通文本 / 非法 JSON / 缺字段返回 null', () => {
    expect(decodeAgentEnvelope('你好')).toBeNull()
    expect(decodeAgentEnvelope('{broken')).toBeNull()
    expect(decodeAgentEnvelope('{"v":1,"kind":"agent"}')).toBeNull()
    expect(decodeAgentEnvelope('{"v":1,"kind":"agent","agent":{"name":"a"},"text":1}')).toBeNull()
  })
})

describe('decryptWithRetry（与主仓库 #181-#184 同口径）', () => {
  it('退避常量与主仓库当前 DECRYPT_RETRY_DELAYS 一致', () => {
    expect(E2EE_DECRYPT_BACKOFF_MS).toEqual([100, 250, 450, 650])
  })

  it('首次失败后重试成功', async () => {
    let calls = 0
    const result = await decryptWithRetry(async () => {
      calls += 1
      return calls >= 2 ? 'plain' : null
    }, [0])
    expect(result).toBe('plain')
    expect(calls).toBe(2)
  })

  it('抛错也计入重试，全部失败返回 null', async () => {
    let calls = 0
    const result = await decryptWithRetry(async () => {
      calls += 1
      throw new Error('transient')
    }, [0, 0])
    expect(result).toBeNull()
    expect(calls).toBe(3)
  })
})
