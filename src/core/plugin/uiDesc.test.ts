import { describe, expect, it } from 'vitest'

import { validatePanel, validateRenderDesc, validateUIDesc } from './uiDesc'

// 描述式 UI 白名单校验：插件沙箱产出只经这里放行，杜绝任意 DOM/脚本进宿主文档。

describe('validateUIDesc', () => {
  it('白名单组件 + 原始值 props 放行', () => {
    const node = validateUIDesc({ component: 'text', props: { content: '你好' } })
    expect(node).toEqual({ component: 'text', props: { content: '你好' }, action: undefined, children: undefined })
  })

  it('白名单外组件拒绝', () => {
    expect(validateUIDesc({ component: 'iframe', props: { src: 'https://evil.example' } })).toBeNull()
    expect(validateUIDesc({ component: 'script', props: {} })).toBeNull()
  })

  it('非原始值 props 被过滤（对象注入面）；字符串保留', () => {
    const node = validateUIDesc({
      component: 'button',
      props: { text: 'ok', nested: { a: 1 }, handler: () => 'x' },
    })
    expect(node?.props).toEqual({ text: 'ok' })
  })

  it('link / image 仅放行 http(s)', () => {
    expect(validateUIDesc({ component: 'link', props: { href: 'javascript:alert(1)' } })).toBeNull()
    expect(validateUIDesc({ component: 'link', props: { href: 'https://ok.example' } })).not.toBeNull()
    expect(validateUIDesc({ component: 'image', props: { src: 'data:text/html,x' } })).toBeNull()
  })

  it('深度超 8 层的子树被裁剪（最内层拒绝，上层结构保留）', () => {
    let node: Record<string, unknown> = { component: 'text', props: { content: 'x' } }
    for (let i = 0; i < 12; i++) node = { component: 'card', children: [node] }
    const result = validateUIDesc(node)
    // 逐层下探：最深不超过 9 层，最内层的 text 已被裁掉
    let depth = 0
    let cur = result
    while (cur?.children?.length) {
      cur = cur.children[0]
      depth += 1
    }
    expect(depth).toBeLessThanOrEqual(9)
    expect(cur?.component).not.toBe('text')
  })

  it('children 逐节点校验，非法子节点被剔除', () => {
    const node = validateUIDesc({
      component: 'card',
      children: [
        { component: 'text', props: { content: 'ok' } },
        { component: 'iframe', props: {} },
      ],
    })
    expect(node?.children).toHaveLength(1)
  })
})

describe('validatePanel', () => {
  it('合法面板放行并带 kind:panel', () => {
    const p = validatePanel({ title: '天气', body: [{ component: 'text', props: { content: '晴' } }] })
    expect(p?.kind).toBe('panel')
    expect(p?.title).toBe('天气')
    expect(p?.body).toHaveLength(1)
  })

  it('body 非数组或含非法节点整体拒绝', () => {
    expect(validatePanel({ body: 'x' })).toBeNull()
    expect(validatePanel({ body: [{ component: 'nope' }] })).toBeNull()
    expect(validatePanel({ title: 'x'.repeat(101), body: [] })).toBeNull()
  })

  it('节点数超 200 拒绝（防海量节点卡死宿主）', () => {
    const body = Array.from({ length: 201 }, (_, i) => ({ component: 'text', props: { content: String(i) } }))
    expect(validatePanel({ title: 't', body })).toBeNull()
  })
})

describe('validateRenderDesc', () => {
  it('单节点包装成面板', () => {
    const p = validateRenderDesc({ component: 'text', props: { content: 'hi' } })
    expect(p?.body).toHaveLength(1)
  })

  it('面板形状走 validatePanel', () => {
    const p = validateRenderDesc({ title: '', body: [{ component: 'divider' }] })
    expect(p?.kind).toBe('panel')
  })

  it('非法输入返回 null', () => {
    expect(validateRenderDesc('x')).toBeNull()
    expect(validateRenderDesc({ component: 'nope' })).toBeNull()
  })
})
