# ModernChat Desktop

ModernChat 项目组的桌面端，基于 **Tauri 2 + React 19 + TypeScript + Vite + Tailwind CSS 4 + shadcn/ui**。可独立运行，作为核心项目 `Modernchat-new` 的桌面组件。

## 环境要求

- Node.js 20.19+ / 22.12+（当前 Vite 8 要求）
- Rust 1.77+（Tauri 2）
- Windows 需安装 WebView2 Runtime 与 MSVC C++ 构建工具

## 常用命令

```powershell
npm install                  # 安装前端依赖与 Tauri CLI
npm run dev                  # 仅前端开发，Vite :1420
npm run build                # 类型检查 + 前端构建
npm run type-check           # 仅运行 TypeScript 类型检查
npm run lint                 # oxlint + eslint
npm test                     # Vitest 单测
npm run tauri dev            # 启动桌面应用开发模式（自动拉起 Vite）
npm run tauri build          # 构建安装包（生成到 src-tauri/target/release/bundle）
cd src-tauri; cargo check    # 仅检查 Rust 侧
```

## 结构

```
src/                 React 19 前端（扫码登录与聊天业务）
  core/network/      config / http / api / ws / attachment（mcattach 地址解析）/ uuid
  core/plugin/       插件内核：permissions（权限映射）/ uiDesc（白名单校验）/ sandbox（沙箱引导）/ types
  core/crypto/       E2EE（enc1. 信封、AES-256-GCM、端侧 Agent 解码）
  hooks/             useQrLogin（扫码 store）、useChat（聊天状态机 store）、usePluginHost（插件宿主）、
                     useAttachment（附件地址解析）
  lib/               media（图片压缩+录音）、utils（cn 类名合并）
  components/ui/     shadcn/ui 基础组件（button / input / textarea / dialog / dropdown-menu /
                     scroll-area / tabs / tooltip / checkbox / switch / label / separator /
                     badge / card）
  components/        QrLogin、ChatView；chat/（ConvList / MessageBubble / ChatComposer /
                     ChatAvatar / ImageLightbox / ForwardDialog / SearchPanel /
                     FavoritesDrawer / NewChatDialog / CallOverlay + callLogic）；
                     plugin/（PluginDrawer / PluginPanel / DeclarativeNode）
  index.css          设计令牌（--mc-*）+ Tailwind v4 主题与 shadcn/ui 语义变量
src-tauri/           Rust 侧（Tauri 2）
  tauri.conf.json    应用配置：productName / identifier / 窗口 / 打包图标 / CSP
  src/main.rs        Windows 下隐藏控制台，调用 lib::run()
  src/lib.rs         Tauri Builder 装配 + mcattach 协议注册
  src/attach.rs      mcattach:// 附件代理（Rust 代取 /uploads，带钥匙串 Bearer）
  src/token_store.rs keyring 钥匙串存取 token
  icons/             应用图标
```

`identifier` 为 `com.modernchat.desktop`，与主仓库移动端 `com.modernchat` 前缀一致。

## 已实现功能

扫码登录（账号开启两步验证时补输验证器/邮箱验证码）后进入完整聊天界面：会话列表（置顶/免打扰/归档/筛选/未读红点）→ 选会话看历史（游标分页 + 向上翻页）→ 发文本/图片/语音/视频/文件消息 → WS 实时收发。发送用 optimistic 入列 + `clientMsgId` 去重替换；WS 25s 心跳 + 8s pong 超时 + 指数退避重连（重连后自动补齐会话列表与增量消息）。`kicked` 帧清本地 token 并回登录页。

- **媒体消息**：图片发送前 canvas 压缩（最大边 1600 / webp，与主仓库同口径）、语音录制（60s 上限）、视频/文件经 `POST /upload` 上传后发 `chat` 帧；气泡按 `msgType` 渲染（图片灯箱预览、语音/视频原生控件、文件下载）。附件加载走 `mcattach://` 自定义协议——Rust 侧持钥匙串 token 代取 `/uploads`（WebView 标签带不了 Bearer），只放行站内附件路径
- **E2EE（主仓库默认开启）**：会话密钥由主仓库托管（`GET /api/e2ee/conversations/:id/key` 返回 `key`），文本/媒体消息按 AES-256-GCM + AAD `mc-e2ee|<convId>|<purpose>` 加密为 `enc1.` 信封发送，入站/历史密文异步解密；解密中/失败显示占位，绝不把密文当明文或媒体地址；加密失败不降级明文；加密媒体地址上报 `protected-urls` 防 GC；`e2ee_state` 帧同步开关；`lastMessageType=encrypted` 预览为「[加密消息]」
- **Agent 消息与流式气泡**：`message` 帧 `from.kind=agent` 与历史 `senderKind=agent` 按 Agent 身份展示；E2EE 端侧 Agent 信封本地解码后还原为 Agent 气泡；`agent_start/delta/end/error` 按 `(runId, seq)` 去重拼接流式气泡（最终 `message` 帧 `ar-<runId>` 替换临时气泡），`agent_tool_call/agent_approval` 渲染审批卡片并支持批准/拒绝（发送 `agent.approve`）；invoke 级失败按 `clientMsgId` 标记失败并提示
- **消息操作**：引用回复、编辑（5 分钟内）、撤回、复制、收藏/取消（收藏夹抽屉）、转发到任意会话、表情回应（reaction 帧聚合）、群聊 @ 提及（输入 @ 弹成员候选，被 @ 高亮）、失败重发
- **会话管理**：置顶/免打扰/归档（右键菜单，prefs 接口）、五档筛选（全部/未读/单聊/群聊/归档）、会话内搜索（本地过滤）与消息搜索（FULLTEXT，会话内/全局）、从列表移除
- **一对一音视频通话**（WebRTC，站点开关控制）：主叫/被叫全流程（来电弹窗、接听、SDP/ICE 交换、挂断、超时/忙线/多端接听处理），媒体端到端、服务端只中继信令（契约 §3.3.1）
- **插件宿主 v1**：与主仓库 §8 方案 A 同模型——沙箱 iframe（opaque origin + CSP 收敛 allowed_hosts + token 身份校验）、权限映射、描述式 UI 白名单渲染、侧栏面板列、自定义消息类型渲染、插件管理抽屉（上传/URL 安装/权限确认/启停/卸载）；SDK 覆盖 v1–v5 主线（全站页面 API 需路由支持，桌面端明确返回 unsupported）
- **状态类**：typing（2s 节流 + 3s 过期）、在线状态（presence）、单聊送达回执、多端已读同步、每会话草稿保留、群成员昵称缓存、`message_admin_deleted` 就地移除

**尚未接入**：收藏跳转定位到具体消息、群公告/群文件面板、插件注册的右键消息动作（宿主 API 已就绪，菜单入口待接）、Agent 管理与触发入口（当前仅消费 Web/API 侧发起的 `agent_*` 帧，提供流式气泡、取消提示与审批卡片）。

## 技术栈与 UI

- **框架**：React 19 + TypeScript + Vite 8；不使用 Vue。
- **组件库**：**shadcn/ui**（Radix UI 原语 + Tailwind CSS 4 + `class-variance-authority` / `clsx` / `tailwind-merge`），基础组件位于 `src/components/ui/`，图标使用 `lucide-react`。`components.json` 提供 shadcn CLI 配置。
- **状态与逻辑**：`hooks/useChat.ts`、`hooks/useQrLogin.ts` 为框架无关的可订阅 store + `useSyncExternalStore` hook；纯逻辑（E2EE、网络、插件内核、通话逻辑）在 `core/` 与 `callLogic.ts` 中可直接复用与单测。
- **主题与令牌**：`src/index.css` 保留与主仓库 `docs/frontend/UI设计方案.md` §3.0 一致的 `--mc-*` 语义令牌，并通过 Tailwind `@theme inline` 映射为 shadcn/ui 语义色（`background` / `foreground` / `primary` / `muted` / `border` 等），亮暗主题跟随系统偏好。插件 `api.theme.apply` 写入 `--mc-*` / `--td-*` 变量仍可联动生效；组件不硬编码色值/圆角/字号。

## 架构约定

`core/network/http.ts` 只做传输（token + REST），业务 API 在 `core/network/api.ts`，扫码流程编排在 `hooks/useQrLogin.ts`，聊天状态机在 `hooks/useChat.ts`，组件只消费状态与事件。服务地址只在 `core/network/config.ts` 一处定义：开发默认 `http://localhost:8080`，生产构建默认官方站点 `https://newchat.modern-chat.top`；自部署 / 联调用 `VITE_API_BASE`、`VITE_QR_BASE` 覆盖（见 `.env.example`）。本仓库可脱离主仓库独立运行，联合时只走 REST / WS / JWT 契约。

## 安全约定

- **访问令牌只存系统钥匙串**：`save_token` / `load_token` / `clear_token` 三个 Tauri 命令走 Rust `keyring`（Windows 凭据管理器 / macOS Keychain / Linux Secret Service）；**不写 localStorage、不写日志文件**。纯浏览器 `npm run dev` 无 Tauri runtime 时只留内存态，刷新即失效。
- 扫码登录票据经 POST body 轮询，不进 URL；二维码载荷里的票据 5 分钟一次性，服务端首轮询即消费。**发起方绑定**：`qr/start` 响应体的 `bind`（与浏览器 HttpOnly Cookie 二选一校验）随每次 `qr/status` 请求 body 回传，桌面端跨站拿不到 Cookie 时仍能完成确认，缺失/不匹配会被服务端作废为 `expired`。
- **E2EE**：会话密钥只存在内存（来自服务端托管的 `key`），不落本地存储；加密失败绝不降级明文发送；解密失败只显示占位。

## 工程治理与自动合并

本仓库与核心项目 `Modernchat-new` 采用同一套门禁：`CI`（web + rust）、`AI PR Review`（Gatekeeper，仅 critical 阻断）、`Merge Authorization`（仅同仓库项目成员 PR）与审查通过后的 `Auto Merge`（Squash）。`main` 受保护，改动走短生命周期分支 + PR；AI 只做到推分支 + 开 PR + 贴自检结果，不手动 approve / merge。

开启自动合并前，仓库管理员需在 **Settings → Secrets and variables → Actions** 配置（值与核心仓库一致，密钥不进仓库文件）：

| 类型 | 名称 | 状态 / 用途 |
|---|---|---|
| Variable | `DEVELOPERS` | ✅ 已配置：`Sun-Si-Cheng,Philia093-Cyrene`（逗号分隔的项目成员 GitHub 用户名） |
| Secret | `GATEKEEPER_ACCESS_KEY` | ❌ 待配置：Gatekeeper CLI 访问 Key，缺失时 AI 审查直接失败（fail-closed） |
| Secret | `SENSENOVA_API_KEY` | ❌ 待配置：SenseNova 模型 Key，用于 PR 差异审查 |

审查规则文件在 `docs/collaboration/代码审查技能.md`，门禁策略在 `.gatekeeper.yml`（仅 `critical` 阻断，生成物与指纹副本不送审）。合并后分支清理由 `delete-merged-branch.yml` 处理。PR #4 的 `web` / `rust` / `Merge Authorization` 已全绿，只剩 `Gatekeeper` 因缺上述 secret 失败；补齐后重跑失败 job 即可。secret 值不能通过 GitHub API 读取，需由管理员从核心仓库的对应 secret 复制。

## 发布

`v*` tag 或手动触发 `.github/workflows/release.yml`，Windows/macOS 都要求签名 secret，缺失则失败，不会产出 unsigned 包：

- Windows：`WINDOWS_CERTIFICATE_BASE64`（PFX base64）、`WINDOWS_CERTIFICATE_PASSWORD`
- macOS：`MACOS_CERTIFICATE_P12_BASE64`、`MACOS_CERTIFICATE_PASSWORD`、`MACOS_SIGNING_IDENTITY`、`APPLE_ID`、`APPLE_APP_SPECIFIC_PASSWORD`、`APPLE_TEAM_ID`，可选 `MACOS_KEYCHAIN_PASSWORD`

产物为 Windows MSI/NSIS 与 macOS DMG；Release 工作流统一发布 GitHub Release 附件。

## 后续接入

当前已接入扫码登录与聊天闭环；后续按能力清单继续扩展。接入时需要决定：

- **接入契约**：先读主仓库 `docs/ops/客户端接入指南.md`（唯一真源）；`AGENTS.md` 是本地协作契约，不进远端。
- **认证**：REST 一律 `Authorization: Bearer`（主仓库已按 `FRONTEND_URL` 开启 CORS，REST 不认 cookie）；token 存 Tauri 安全存储。桌面端走二维码登录：`/auth/qr/start` → 取响应体 `bind` → `/auth/qr/status` 轮询（body 带 `token + bind`）→ `pending` / `confirmed` / `expired`；账号开启 2FA 时 `confirmed` 不带 token 而返回 `{twofa:true, ticket, method}`，需继续 `/auth/2fa/verify {ticket, code}`（邮箱方式先 `/auth/2fa/email-code` 发码）才能落登录态；手机端 `/auth/qr/confirm` 确认。
- **客户端标识**：REST 带 `X-Client-Platform: desktop` / `X-Client-Type: tauri` / `X-Client-Version`，WS 握手带同名 query；服务端据此在会话列表区分设备。
- **实时链路**：WS `/ws?token=&platform=desktop&clientType=tauri&appVersion=...`；Origin 白名单（`FRONTEND_URL`，CORS 与 WS 共用）需加入 `http://localhost:1420`（dev）、`http://tauri.localhost`（Windows 生产默认；若 `tauri.conf.json` 开启 `useHttpsScheme: true` 则为 `https://tauri.localhost`）、`tauri://localhost`（macOS），否则 REST 预检被拒、WS 握手失败。收到 `kicked` 帧立即清 token 断线。
- **会话与版本**：`GET/DELETE /api/me/sessions` 管理设备；启动请求 `/api/client/version` 提示升级（不阻断）。
- **静态资源**：主仓库 `web/` 构建 `base: '/app/'`，桌面端若复用其代码需处理 base 路径与 API 绝对地址。
