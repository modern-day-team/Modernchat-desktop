/**
 * 插件声明式 UI 的形状校验（内核安全边界之一，与主仓库 uiDesc.ts 同源）。
 *
 * 插件沙箱只能产出"描述"（component + 原始值 props），渲染在宿主侧进行；
 * 这里是宿主渲染前唯一的闸门：白名单外组件、javascript: 链接、非原始值
 * props 一律拒绝，杜绝插件把任意 DOM/脚本带进宿主文档。
 */
import type { PanelDesc, UIDescNode } from './types'

/** 面板 / 渲染结果的预算：侧栏与消息卡片也在宿主主线程渲染 */
const PANEL_MAX_NODES = 200
const DESC_MAX_BYTES = 64 * 1024
const PANEL_TITLE_MAX = 100

const ALLOWED_COMPONENTS = new Set([
  'text',
  'image',
  'button',
  'input',
  'select',
  'card',
  'list',
  'divider',
  'link',
  // 数据展示类：表格 / 进度条 / 徽标
  'table',
  'progress',
  'badge',
  // 表单交互控件
  'textarea',
  'checkbox',
  'switch',
  'segmented',
  // SDK v5 UI 面：结构 / 状态 / 宿主文件选择（props 仍只放行原始值）
  'tabs',
  'steps',
  'empty',
  'loading',
  'upload',
])

/** 校验 UI 描述：白名单外组件、javascript: 链接、非 plain props 一律拒绝 */
export function validateUIDesc(node: unknown, depth = 0): UIDescNode | null {
  if (depth > 8 || !node || typeof node !== 'object') return null
  const n = node as Record<string, unknown>
  if (typeof n.component !== 'string' || !ALLOWED_COMPONENTS.has(n.component)) return null
  // props 是可选的：list / divider 这类纯结构节点在业务上不需要 props
  const rawProps = n.props
  if (rawProps !== undefined && rawProps !== null && typeof rawProps !== 'object') return null
  const props: Record<string, unknown> = {}
  for (const [k, v] of Object.entries((rawProps ?? {}) as Record<string, unknown>)) {
    // 仅放行原始值，杜绝对象/函数注入面
    if (['string', 'number', 'boolean'].includes(typeof v) || v === null) props[k] = v
  }
  if (n.component === 'link' && typeof props.href === 'string') {
    if (!/^https?:\/\//i.test(props.href)) return null
  }
  if (n.component === 'image' && typeof props.src === 'string') {
    if (!/^https?:\/\//i.test(props.src)) return null
  }
  const children = Array.isArray(n.children)
    ? n.children.map((c) => validateUIDesc(c, depth + 1)).filter((c): c is UIDescNode => !!c)
    : undefined
  return {
    component: n.component,
    props,
    action: typeof n.action === 'string' ? n.action : undefined,
    children,
  }
}

/**
 * 校验面板描述：{ title?, body: UIDescNode[] }。
 * 侧栏面板 / 自定义消息同样在宿主主线程同步渲染，节点数与序列化体积必须设上限。
 */
export function validatePanel(desc: unknown): PanelDesc | null {
  if (!desc || typeof desc !== 'object') return null
  const d = desc as Record<string, unknown>
  if (d.title !== undefined && (typeof d.title !== 'string' || d.title.length > PANEL_TITLE_MAX)) return null
  if (!Array.isArray(d.body)) return null
  // 先按原始输入估算节点数，避免对海量节点逐个跑白名单校验才拒绝
  if (countRawNodes(d.body, PANEL_MAX_NODES) > PANEL_MAX_NODES) return null
  const body: UIDescNode[] = []
  for (const node of d.body) {
    const v = validateUIDesc(node)
    if (!v) return null
    body.push(v)
  }
  if (!serializedWithinLimit(body)) return null
  return { kind: 'panel', title: typeof d.title === 'string' ? d.title : '', body }
}

/** 渲染结果：面板形状（有 body 数组）走 validatePanel，单节点则包成面板 */
export function validateRenderDesc(desc: unknown): PanelDesc | null {
  if (!desc || typeof desc !== 'object') return null
  if (Array.isArray((desc as Record<string, unknown>).body)) return validatePanel(desc)
  if (countRawNodes([desc], PANEL_MAX_NODES) > PANEL_MAX_NODES) return null
  const node = validateUIDesc(desc)
  if (!node) return null
  const body = [node]
  return serializedWithinLimit(body) ? { kind: 'panel', title: '', body } : null
}

/** 递归统计描述树节点数（含自身），超过上限即提前返回 */
function countNodes(nodes: readonly UIDescNode[], limit: number): number {
  let total = 0
  for (const node of nodes) {
    total += 1 + countNodes(node.children ?? [], limit)
    if (total > limit) return total
  }
  return total
}

/** 同 countNodes，但遍历的是未校验的原始输入；深度沿用 8 层上限 */
function countRawNodes(nodes: readonly unknown[], limit: number, depth = 0): number {
  if (depth > 8) return limit + 1
  let total = 0
  for (const node of nodes) {
    total += 1
    if (total > limit) return total
    if (node && typeof node === 'object') {
      const children = (node as Record<string, unknown>).children
      if (Array.isArray(children)) {
        total += countRawNodes(children, limit, depth + 1)
        if (total > limit) return total
      }
    }
  }
  return total
}

/** 序列化体积上限：UTF-8 字节数可能大于 UTF-16 字符数，先按字符数快速拦截 */
function serializedWithinLimit(body: readonly UIDescNode[]): boolean {
  const json = JSON.stringify(body)
  if (json.length > DESC_MAX_BYTES) return false
  return new TextEncoder().encode(json).length <= DESC_MAX_BYTES
}

/** 校验用节点计数导出（测试用）。 */
export const _countNodes = countNodes
