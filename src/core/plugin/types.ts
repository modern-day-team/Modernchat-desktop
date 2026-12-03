/**
 * 插件契约类型（与主仓库 proto.ts 的插件相关子集对齐）。
 */

export interface Plugin {
  id: number
  name: string
  version: string
  description: string
  permissions: string[]
  allowedHosts: string[]
  /** 宿主能力要求（当前只有 sdk），安装时服务端已校验兼容性 */
  engines: Record<string, string>
  /** 依赖的同名插件及版本范围，启用时服务端检查、抽屉提前提示 */
  dependencies: string[]
  enabled: boolean
  globalDisabled: boolean
  installedBy: number
  createdAt: string
}

/** 描述式 UI 单节点：component + 原始值 props（白名单见 uiDesc.ts）。 */
export interface UIDescNode {
  component: string
  props: Record<string, unknown>
  /** button/input 触发时回传给插件的动作名 */
  action?: string
  /** card/list 的子节点 */
  children?: UIDescNode[]
}

export interface PanelDesc {
  kind: 'panel'
  title: string
  body: UIDescNode[]
}

/** 插件注册的消息动作（右键菜单项）。 */
export interface PluginMessageAction {
  pluginId: number
  pluginName: string
  id: string
  label: string
}
