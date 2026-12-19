# 更新日志

## [未发布-三端同步]

- feat(e2ee)：对齐核心 #181–#184 的瞬时解密重试与 pending 口径——`decryptInto` 先显示「正在解密…」，再对取钥+解密整体做短退避重试（`E2EE_DECRYPT_BACKOFF_MS=[100,250,450,650]`，即最多 5 次），全部失败才落「无法解密」占位；`core/crypto/e2ee.ts` 新增可复用的 `decryptWithRetry` 并补 3 个单测。
- ci：补齐与核心一致的工程治理（`AI PR Review` Gatekeeper / sensenova-6.9-flash、`Merge Authorization`、`Delete Merged Branch` 工作流，`.gatekeeper.yml` 与代码审查规则），README 记录需管理员配置的 `DEVELOPERS` 变量与 `SENSENOVA_API_KEY` 密钥。
- ci：Gatekeeper 从 `0.9.2` 升到 `0.9.3`。0.9.3 移除了本地 access key 软锁（`gatekeeper/auth.py` 已删除，源码不再校验 `GATEKEEPER_ACCESS_KEY`，退出码 `3` 随之取消），工作流删除「检查访问 Key」步骤与对应 secret，门禁凭据只剩模型 key 与 `GITHUB_TOKEN`；`--ci --fail-closed --json` 的阻断口径不变。审查 job 超时从 20 分钟放宽到 45 分钟、模型单次请求超时从 300s 放宽到 600s（0.9.3 双遍 + 3 票校验在大 PR 上实测 17 分钟以上，上游变慢时单次调用就会打满 300s，被取消或 ReadTimeout 都等于 fail-closed 误伤无 critical 的 PR）。
- fix(e2ee)：修复「取钥失败静默降级明文」——`ensureE2eeKey` 改为三态（`true` 就绪 / `false` 服务端确认未开启 / `null` 取钥失败或开启但无密钥），失败不再写 `e2eeKnown`；`wireContent` 只在 `e2eeKnown === false` 时放行明文，其余未知态一律走「加密失败」不发送并保留草稿。补 1 个取钥网络失败的回归用例。
- fix(web)：转发时拒绝仍在解密 / 解密失败的密文消息（原 `isEncrypted` 快捷路径会把源会话 `enc1.` 信封原样发往目标会话，目标端因 AAD 不符必然「无法解密」）。
- fix(web)：会话列表未读徽章恢复「被 @ 未读」与普通未读的视觉区分（迁移后三元两侧同为 `destructive`，@ 高亮丢失）。

## [未发布-React + shadcn/ui 迁移]

- refactor(web)：桌面端前端由 Vue 3 全面迁移为 **React 19 + Tailwind CSS 4 + shadcn/ui（Radix UI 原语）**，移除 `vue`、`@vitejs/plugin-vue`、`vue-tsc`、`eslint-plugin-vue` 等依赖；新增 `react` / `react-dom`、`@vitejs/plugin-react`、Tailwind v4、Radix 组件、`lucide-react`、`class-variance-authority` / `clsx` / `tailwind-merge`，并配置 `components.json` 与 `@/` 别名
- refactor(web)：`useChat` / `useQrLogin` 改写为框架无关的可订阅 store + React hook（`hooks/`），聊天状态机完整保留会话、历史翻页、乐观发送、E2EE（`enc1.` 收发、托管密钥、失败不降级）、Agent 流式气泡与审批、表情回应、收藏、搜索、草稿、已读去抖、断线 resync 与通话帧旁路；`usePluginHost` 改为轻量订阅（不再依赖 Vue `reactive`）；`useAttachment` 改为 React hook；`core/network`、`core/crypto`、`core/plugin`、`callLogic` 与 Rust 侧保持不变
- feat(ui)：应用外壳、扫码登录（含 2FA 第二步与邮箱发码）、会话列表、消息气泡、输入区（@ 提及 / 图片压缩 / 语音录制 / 输入法防误发）、会话/收藏/转发/搜索/新建对话、图片灯箱、插件管理抽屉、声明式 UI 渲染器与音视频通话浮层全部用 React + shadcn/ui + Tailwind 重写；消息气泡操作菜单、右键会话菜单、审批卡片、插件面板与通话 UI 保持原功能与视觉语义，亮暗主题沿用 `--mc-*` 令牌并映射为 shadcn/ui 语义色
- test：两份 Vue 组合式单测改写为 store 单测（`hooks/useQrLogin.test.ts`、`hooks/useChat.test.ts`），Vitest 6 个测试文件 62 个用例全部通过；`tsc --noEmit`、`oxlint`、`eslint` 与 `npm run build` 通过；Vite dev 页面实测登录页渲染正常、无控制台运行时错误
- docs：README 更新技术栈、目录、视觉/架构约定；CHANGELOG 记录迁移范围
- feat(config)：生产构建默认 API 指向官方站点 `https://newchat.modern-chat.top`（开发仍 `http://localhost:8080`，可用 `VITE_API_BASE` / `VITE_QR_BASE` 覆盖，新增 `.env.example`）；修正 Tauri 2 Windows 默认生产 Origin 为 `http://tauri.localhost`（仅 `useHttpsScheme: true` 时是 `https://tauri.localhost`），并同步 README 的 `FRONTEND_URL` 白名单说明
## [未发布-Agent 流式与审批]

- feat(agent)：`useChat` 消费全部 Agent 下行帧——`agent_start` 创建流式临时气泡（`clientMsgId=ar-<runId>` 与服务端最终消息对齐），`agent_delta` 按 `(runId, seq)` 去重拼接，`agent_end` 收尾（最终 `message` 帧到达时替换临时气泡并清理该 run 的审批态），`agent_error` 支持 run 级（移除无内容气泡或保留带 messageId 的部分回复）与 invoke 级（按 `clientMsgId` 标记乐观消息失败并提示）；`agent_tool_call`/`agent_approval` 维护审批卡片状态，`approveAgent` 发送 `{type:'agent.approve', decision}`；新增 `listConvAgents` 拉取会话 Agent 昵称/头像色（缺失时回退 `Agent`）
- feat(ui)：`ChatView` 渲染 Agent 审批卡片（工具、风险等级、参数摘要、批准/拒绝按钮与状态标签，终态只读展示）；`MessageBubble` 支持流式气泡「正在生成… / 生成中…」并在流式期间隐藏操作菜单
- test：新增 3 个单测覆盖流式去重拼接与最终替换、审批创建/提交/终态/运行结束自动取消、invoke 级失败标记

## [未发布-多端兼容与修复]

- feat(e2ee)：适配主仓库 E2EE 默认开启（`conversations.e2ee_enabled` 默认 1 + 服务端托管会话密钥）——新增 `src/core/crypto/e2ee.ts`（与主仓库 `web/src/core/crypto/message.ts` 同口径：`enc1.` + base64url、AES-256-GCM、AAD `mc-e2ee|<convId>|<purpose>`）与 11 项单测；`useChat` 通过 `GET /api/e2ee/conversations/:id/key` 取托管密钥并缓存，发送前加密（文本/编辑/转发/重发/媒体全走同一入口，加密失败显示「加密失败，消息未发送」且保留草稿，绝不降级明文），入站/历史/增量密文异步解密回填，解密中与失败均有占位（不把 `enc1.` 当文本或媒体地址）；加密会话媒体地址上报 `protected-urls` 防 GC；处理 `e2ee_state` 帧切换开关；会话列表 `lastMessageType=encrypted` 显示「[加密消息]」
- feat(agent)：适配主仓库 Agent 帧与消息——`message` 帧 `from.kind=agent` 保留 `senderAgentId/senderAgentName/senderAgentAvatarColor`，群聊/单聊按 Agent 身份展示昵称与头像；历史消息复用 `senderKind/senderAgent*` 字段；E2EE 端侧 Agent 信封（`{v:1,kind:"agent",agent,text}`）在解密后还原为 Agent 气泡；`agent_*` 流式帧当前安全忽略（不误当普通消息），`ws.test.ts` 对新增契约帧补断言
- fix(auth)：扫码登录适配主仓库 `mc_qr_bind` 发起方绑定——`qrStart` 保存响应体 `bind` 并在每次 `qrStatus` body 回传，`http` 请求附带 `credentials: 'include'` 兼容浏览器 Cookie 路径，解决 Tauri WebView 跨站拿不到 Cookie 导致确认后恒返回 `expired` 的问题；修复 2FA 提交期间点「返回二维码登录」的竞态（校验 runId/票据后再落 token 与回调）、邮箱发码在途重复点击与卸载后定时器泄漏（新增 `sendingEmail` 并在异步返回后校验 disposed/runId/票据）、票据失效（400「登录会话已失效」）自动回到过期态引导重新生成、`method` 空串兜底为 `app`
- fix(chat)：输入区 @ 候选的 Esc 不再冒泡到全局 Esc 误关上层弹层、候选打开时 Shift+Enter 正常换行、断线/加密失败保留草稿时一并保留已选 @ 成员；`ChatView` 全局 Esc 尊重 `defaultPrevented`；自定义消息渲染等解密完成后再向插件请求渲染
- chore(contracts)：同步主仓库 2026-12-15 版 `contracts/ws-frames.json`（新增 `message_agent` / `e2ee_state` / `agent.*` / `agent_*.` 帧，SHA-256 `726df610…`）与指纹；修正 `ws.test.ts` 对 `message_agent`（键名≠`frame.type`）的断言并补新帧字段校验
- docs：README 补充 E2EE/Agent 兼容、扫码 `bind` 与 2FA 流程、安全约定；`src/assets/main.css` 文档路径校准为 `docs/frontend/UI设计方案.md`

## [未发布-UX 打磨]

- feat(ux)：启动态——钥匙串令牌恢复完成前显示恢复占位，不再先闪一屏登录二维码、也不再提前发起 `qr/start`；版本升级提示改为布局内条幅，不再 fixed 遮挡会话头（`ChatView` 高度随父级 flex 自适应）
- feat(ux)：输入区——中文输入法组合中的 Enter 不再误发送（`isComposing` 判定）；发送后保持输入焦点；输入框随内容自动增高（≤120px）；群聊 `@` 候选支持 ↑/↓ 选择、Enter 确认、Esc 关闭，并高亮当前项；录音期间显示实时计时条，上传期间显示「正在上传」
- fix(chat)：发送成功后才清空当前会话草稿——此前输入框文字发送后仍残留（断线失败时保留原文可直接重试）
- feat(ux)：消息编辑条打开即聚焦并全选，Enter 提交同样规避输入法组合；Esc 按「图片预览 → 转发 → 新建 → 搜索 → 收藏 → 插件抽屉 → 编辑条」顺序逐层关闭；空会话占位新增「新建会话」入口
- feat(ux)：2FA 验证码输入自动聚焦、验证失败清空重试（避免重复消耗 5 次尝试）、二维码「重新生成」生成中禁用

## [未发布-同步主仓库]

- fix(auth)：扫码登录补齐两步验证第二因子——主仓库登录链路已强制 2FA，账号开启后 `qr/status` 的 `confirmed` 不再下发 token 而是 `{twofa:true, ticket, method}`（二维码票据同时作废），原实现只认 `token` 会一轮空转到过期；`useQrLogin` 新增 `twofa` 状态（停轮询、保存票据与方式）、`submitCode`（`POST /auth/2fa/verify`，服务端中文错误直显）与 `requestEmailCode`（`POST /auth/2fa/email-code`，60s 冷却倒计时），`QrLogin.vue` 增加验证码输入（6 位验证码 / 8 位恢复码）与邮箱发码按钮；`api.ts` 的 `QrStatus` 扩展 `twofa/ticket/method` 并新增 `twofaVerify`、`twofaEmailCode`
- docs：同步主仓库项目树治理 Phase 1 的文档分域路径——`docs/UI设计方案.md` → `docs/frontend/`、`docs/客户端接入指南.md` → `docs/ops/`、`docs/后端需求规格.md` → `docs/backend/`、`docs/项目组架构与集成.md` → `docs/architecture/`；`AGENTS.md` 的 `proto.ts` 行号校准为 `241-434`
- chore(契约)：核对 `contracts/ws-frames.json` 与主仓库副本一致（SHA-256 相同，无需变更）；主仓库新增的 `rest-samples.json` 目前无桌面端消费方，按主仓库 `contracts/README.md` 约定仅同步 WS 金样本
- note(接口)：主仓库 `refactor/restful-members-ops`（群成员/运维/更新 RESTful 端点）尚未合并进 main，桌面端继续使用旧动作端点（deprecated 别名）；待主仓库合并后再跟进 `POST/PUT/DELETE/PATCH /conversations/:id/members[/:userId]`、`PUT .../owner`、`POST .../invite-links`

## [未发布-通话与插件]

- feat(call)：一对一音视频通话（WebRTC，契约 §3.3.1）——`callLogic.ts` 纯逻辑（帧过滤 callId+角色+状态规则、ended 呈现决策、时长格式化，12 个单测与主仓库 logic.test.ts 同口径）+ `CallOverlay.vue` 自包含 Teleport 组件（来电弹窗/通话悬浮窗/本地预览/静音/摄像头开关/结束面板）；ICE 配置经 `/api/call/config`（带 Bearer）获取；`useChat` 增加 call.* 帧旁路与 `WsClient.onDisconnect` 钩子（断连立即清理通话态）；入口按钮按 `site.callEnabled` 显隐；`WsClient.send` 帧旁路新增 `addFrameListener` 多监听
- feat(plugins)：插件宿主 v1（与主仓库 §8 方案 A 同模型）——`core/plugin/` 三内核模块移植（permissions 权限映射 / uiDesc 白名单校验+12 单测 / sandbox 沙箱引导 CSP+token 身份校验防自导航顶包）；`usePluginHost.ts` 桌面适配（注入 useChat 上下文快照，无 Pinia）；SDK 覆盖 v1–v5 主线能力（send/渲染器/侧栏面板/storage/request 白名单代理/theme.apply 兼容 --td-* 与 --mc-*/conv 全家/message 写操作/file.upload/AI 代理/data.*），全站页面 API 明确返回 unsupported；描述式 UI 渲染器 `DeclarativeNode.vue`（17 个白名单组件）+ 插件管理抽屉（上传/URL 安装/权限确认含 Perms-Changed 重确认/启停/卸载）+ 会话区插件面板列 + 自定义消息类型渲染（1.5s 超时回退默认）
- feat(apis)：REST 扩容——群管理全家（rename/join/leave/clear/files/addFile/removeFile/announcement/kick/setAdmin/mute/transfer/invite-link）、账号关系（block/unblock）、消息治理（仅自己删除/举报）、插件管理（list/active/code/upload/from-url/enable/uninstall）、插件服务端数据、AI 代理；`http` 新增 requestText / uploadRaw（插件代码下载与安装响应头）

## [未发布]

- feat(media)：补齐图片 / 语音 / 视频消息全链路——`POST /upload?kind=` 上传（`http.upload` multipart）、图片发送前 canvas 压缩（最大边 1600 / webp，与主仓库同口径）、`MediaRecorder` 语音录制（60s 上限、过短拒绝）、气泡按 msgType 分支渲染（图片点击灯箱预览、语音原生控件、视频内联播放、文件点击下载）、乐观消息与 `clientMsgId` 重发
- feat(attach)：新增 `mcattach://` 自定义协议（Rust `attach.rs`）——WebView 里 `<img>/<audio>` 无法带 Bearer 且与主站不同源拿不到 cookie，由 Rust 侧取钥匙串 token 代取 `/uploads/**` 回给页面；只放行站内附件路径、拒绝 `..` 穿越；CSP 放行 `mcattach:` 与 `http://mcattach.localhost`；纯浏览器 dev 回退 fetch(Bearer)→blob 缓存
- feat(chat)：会话列表全面升级——置顶/未读/单聊/群聊/归档五档筛选、右键菜单（置顶/免打扰/归档/从列表移除）、头像+最后时间+媒体占位预览、未读红点（免打扰灰点、@我高亮）；消息操作补齐复制/收藏/转发/表情回应（服务端 reaction 帧聚合计数）、群聊 @ 提及（输入 @ 弹成员候选）、群成员昵称缓存、单聊送达状态、在线状态（presence 帧）、`message_admin_deleted` 移除、重连增量补齐（`afterId` 游标）、向上翻页（保持视觉位置）、每会话草稿保留
- feat(ui)：组件层重构——`ConvList` / `MessageBubble` / `ChatComposer` / `ChatAvatar` / `ImageLightbox` / `ForwardDialog` / `SearchPanel` / `FavoritesDrawer` / `NewChatDialog`（单聊/建群入口）；消息搜索面板（会话内/全局，点击结果跳会话）；收藏夹抽屉；样式全部走 `--mc-*` 令牌，动效尊重 `prefers-reduced-motion`
- test：`useChat` 新增 message 去重、reaction 聚合两用例（15/15）；`WsClient.send` 返回是否发出（乐观失败标记依赖）
- chore(rust)：依赖新增 `reqwest`（blocking + rustls）；`lib.rs` 注册 mcattach 协议与 `set_attach_root` 命令（主站地址单一配置源在前端 `config.ts`，启动时注入）

## [未发布-契约]

- feat(契约)：接入主仓库跨端契约金样本——`contracts/ws-frames.json` 为 Modernchat-new `contracts/` 的同步副本，`ws.test.ts` 新增金样本驱动的回归测试（服务端全帧解析口径、message/recall/update/read/typing 字段逐一核对、上行帧键集合不超契约）；CI 新增 `scripts/check-contracts.mjs` 指纹校验（LF 归一化 SHA-256，跨平台确定），副本被手改而指纹未更新会挂 CI。同步流程见 `contracts/README.md`，契约总览见主仓库 `docs/项目组架构与集成.md`
- docs：修正 README 中“脚手架示例页/仅完成骨架”的过时描述，使其与已实现的聊天闭环一致
- feat(release)：新增签名发布工作流（`v*` tag / 手动触发）——Android 由 GitHub Secrets 生成正式 key.properties 并验签；iOS 导入分发证书与 provisioning profile 生成签名 IPA；Windows 用 PFX 签 MSI/NSIS，macOS 用 Developer ID 签名并公证 DMG；缺任一签名 Secret 即失败，不回退 unsigned 包
- fix(lint)：补齐 `oxlint` / `eslint` 配置与依赖（与主仓库 web 同体系，新增 `npm run lint`），CI web job 增加 lint 门禁；移除 `vite-env.d.ts` 里过时的 `.vue` 模块声明（`{}` + `any` 触发 3 条 lint 错误），保留 Vite 客户端类型引用
- test(审计整改)：新增 Vitest 测试框架与 WS 下行帧解析单测（合法帧 / pong / kicked 中文原因 / 非法 JSON / 缺 type / 未知类型）；`parseFrame` 从 `onmessage` 提取为纯函数，行为不变
- ci：新增 GitHub Actions——web 任务跑 `npm test` + `npm run build`，rust 任务在 Windows 跑 `cargo fmt --check` + `cargo clippy -D warnings` + `cargo test`

## 0.1.0

- 最小聊天闭环：扫码登录（票据存系统钥匙串）、会话列表、历史 30 条、WS 实时收发与重连 resync
- 已读回执 / 撤回编辑 / 引用回复 / 输入状态接入
- 设计令牌层与分层架构（传输层 / 业务 API / 流程编排）
