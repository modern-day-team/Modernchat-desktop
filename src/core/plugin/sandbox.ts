/**
 * 插件沙箱引导文档（内核模块，与主仓库 sandbox.ts 同源）。
 *
 * 每个启用的插件一个 sandbox iframe（allow-scripts，无 same-origin），srcdoc
 * 内注入引导脚本 + 插件代码。这里只负责"沙箱长什么样"：CSP 收敛、SDK 注入、
 * 插件代码的执行作用域；消息协议与运行时编排在 usePluginHost。
 */

/**
 * 拒绝本机 / 私网 / IP 字面量主机名。
 * 与 server/internal/plugin.ValidHost 保持同一口径：任一侧放行都等于把插件的
 * 出站请求引到用户内网。IP 字面量整体拒绝（含公网 IP）。
 */
export function isForbiddenHost(host: string): boolean {
  const h = host.trim().toLowerCase().replace(/\.$/, '')
  if (!h) return true
  if (h === 'localhost' || h === 'local' || h.endsWith('.localhost') || h.endsWith('.local')) return true
  // IPv4 字面量；IPv6 字面量在主机名里一定带冒号（入参是 hostname，不含端口）
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':')) return true
  return false
}

/**
 * 构造沙箱 CSP：把插件自身网络出口收敛到 manifest 的 allowed_hosts。
 * 不能加 allow-same-origin：插件拿不到父页面 localStorage/JWT 是硬约束。
 */
function buildSandboxCsp(allowedHosts: string[]): string {
  const hosts = allowedHosts
    .map((h) => h.trim().toLowerCase())
    // 只接受主机名或 *.子域形式，避免把端口/路径/引号拼进 CSP 指令
    .filter((h) => /^(\*\.)?[a-z0-9][a-z0-9.-]*$/.test(h))
    .filter((h) => !isForbiddenHost(h.replace(/^\*\./, '')))
  const connect = hosts.length ? hosts.join(' ') : "'none'"
  const media = hosts.length ? `${connect} blob:` : "'none'"
  return [
    "default-src 'none'",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    'img-src data:',
    `connect-src ${connect}`,
    `media-src ${media}`,
    "base-uri 'none'",
    "form-action 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "worker-src 'none'",
  ].join('; ')
}

export function bootHtml(pluginCode: string, allowedHosts: string[], token: string, hostOrigin: string): string {
  // `</script>` 与 `<script` 都必须转义：否则插件代码里的字符串可在 HTML 解析阶段
  // 提前闭合引导脚本，或进入 script-data double-escaped 状态
  const safeCode = pluginCode
    .replace(/<\/script/gi, '<\\/script')
    .replace(/<script/gi, '<\\script')
  const csp = buildSandboxCsp(allowedHosts)
  // 沙箱 → 宿主的 postMessage 目标 origin 收紧为宿主真实 origin；
  // 宿主 → 沙箱方向仍必须用 "*"——沙箱是 opaque origin（null），指定具体 origin 会发送失败。
  const targetOrigin = /^https?:\/\//.test(hostOrigin) ? hostOrigin : '*'
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"></head><body><script>
"use strict";
(function () {
  var handlers = {}, callSeq = 0, pending = new Map(), renderers = new Map();
  // 文档身份令牌：只有本引导文档知道（跨文档不可读）。沙箱每条出站消息都带回 tk，
  // 宿主据此拒收「自导航后的陌生文档」发的消息
  var TK = "${token}";
  var HOST = "${targetOrigin}";
  function post(m) { m.tk = TK; parent.postMessage(m, HOST); }
  window.addEventListener("message", function (ev) {
    var m = ev.data;
    if (!m || typeof m !== "object" || !m.__mc) return;
    if (m.__mc === "ping") { post({ __mc: "pong" }); return; }
    if (m.__mc === "event") {
      (handlers[m.event] || []).forEach(function (fn) {
        try { fn(m.payload); } catch (e) { console.error("[plugin] handler error", e); }
      });
    } else if (m.__mc === "render") {
      var r = renderers.get(m.msgType);
      if (!r) { post({ __mc: "renderResult", callId: m.callId, error: "no renderer for " + m.msgType }); return; }
      Promise.resolve().then(function () { return r(m.payload); }).then(
        function (desc) { post({ __mc: "renderResult", callId: m.callId, desc: desc }); },
        function (e) { post({ __mc: "renderResult", callId: m.callId, error: String((e && e.message) || e) }) }
      );
    } else if (m.__mc === "result") {
      var p = pending.get(m.callId);
      if (p) { pending.delete(m.callId); if (m.ok) p.resolve(m.data); else p.reject(new Error(m.error || "plugin api error")); }
    }
  });
  function call(name, args) {
    return new Promise(function (resolve, reject) {
      var callId = ++callSeq;
      pending.set(callId, { resolve: resolve, reject: reject });
      post({ __mc: "call", callId: callId, api: name, args: args });
    });
  }
  var sdk = {
    version: "5",
    on: function (ev, fn) { (handlers[ev] || (handlers[ev] = [])).push(fn); },
    send: function (convId, payload, msgType) { return call("send", [convId, payload, msgType]); },
    registerMessageRenderer: function (type, fn) { renderers.set(type, fn); return call("registerMessageRenderer", [type]); },
    addSidePanel: function (desc) { return call("addSidePanel", [desc]); },
    removeSidePanel: function () { return call("removeSidePanel", []); },
    registerMessageAction: function (desc) { return call("registerMessageAction", [desc]); },
    // SDK v3：全站页面需要路由支持，桌面端暂未开放（调用会得到 unsupported 错误）
    addPage: function (desc) { return call("addPage", [desc]); },
    removePage: function (id) { return call("removePage", [id]); },
    setPage: function (desc) { return call("setPage", [desc]); },
    // SDK v3：服务端按「用户 + 插件」隔离的 KV 数据（需 data）
    data: {
      get: function (key) { return call("data.get", [key]); },
      set: function (key, value) { return call("data.set", [key, value]); },
      remove: function (key) { return call("data.remove", [key]); },
      keys: function () { return call("data.keys", []); }
    },
    // SDK v4：服务端统一 AI 代理；密钥只在后端，插件只收发消息
    ai: {
      status: function () { return call("ai.status", []); },
      chat: function (messages) { return call("ai.chat", [messages || []]); }
    },
    // 当前用户身份（需 conv:read）：只含 id / 昵称
    me: function () { return call("me", []); },
    conv: {
      current: function () { return call("conv.current", []); },
      members: function () { return call("conv.members", []); },
      list: function () { return call("conv.list", []); },
      createSingle: function (userId) { return call("conv.createSingle", [userId]); },
      createGroup: function (name) { return call("conv.createGroup", [name]); },
      rename: function (id, name) { return call("conv.rename", [id, name]); },
      invite: function (id, userIds) { return call("conv.invite", [id, userIds]); },
      leave: function (id) { return call("conv.leave", [id]); },
      join: function (id) { return call("conv.join", [id]); },
      setPrefs: function (id, prefs) { return call("conv.setPrefs", [id, prefs || {}]); },
      remove: function (id) { return call("conv.remove", [id]); },
      clear: function (id, upToId) { return call("conv.clear", [id, upToId]); },
      files: function (id) { return call("conv.files", [id]); },
      addFile: function (id, file) { return call("conv.addFile", [id, file]); },
      removeFile: function (fileId) { return call("conv.removeFile", [fileId]); },
      setAnnouncement: function (id, content) { return call("conv.setAnnouncement", [id, content]); },
      kick: function (id, userId) { return call("conv.kick", [id, userId]); },
      setAdmin: function (id, userId, admin) { return call("conv.setAdmin", [id, userId, admin === true]); },
      mute: function (id, userId, minutes) { return call("conv.mute", [id, userId, minutes]); },
      transfer: function (id, userId) { return call("conv.transfer", [id, userId]); },
      createInviteLink: function (id, expiresDays) { return call("conv.createInviteLink", [id, expiresDays]); }
    },
    messages: {
      recent: function (n) { return call("messages.recent", [n]); },
      search: function (kw, opts) { return call("messages.search", [kw, opts || {}]); }
    },
    message: {
      history: function (convId, opts) { return call("message.history", [convId, opts || {}]); },
      delete: function (convId, messageId) { return call("message.delete", [convId, messageId]); },
      recall: function (messageId) { return call("message.recall", [messageId]); },
      edit: function (messageId, content) { return call("message.edit", [messageId, content]); },
      react: function (messageId, emoji, remove) { return call("message.react", [messageId, emoji, remove === true]); },
      favorite: function (messageId, favorite) { return call("message.favorite", [messageId, favorite !== false]); },
      report: function (messageId, reason) { return call("message.report", [messageId, reason]); }
    },
    // 输入框草稿：桌面端输入区不支持外部写入，调用得到 unsupported
    draft: {
      get: function () { return call("draft.get", []); },
      set: function (text) { return call("draft.set", [text]); }
    },
    clipboard: {
      writeText: function (text) { return call("clipboard.writeText", [text]); }
    },
    nav: {
      openConversation: function (id) { return call("nav.openConversation", [id]); }
    },
    toast: function (text, kind) { return call("toast", [text, kind]); },
    storage: {
      get: function (k) { return call("storage.get", [k]); },
      set: function (k, v) { return call("storage.set", [k, v]); },
      remove: function (k) { return call("storage.remove", [k]); },
      keys: function () { return call("storage.keys", []); }
    },
    request: function (url, opts) { return call("request", [url, opts || {}]); },
    theme: { apply: function (vars) { return call("theme.apply", [vars]); } },
    users: {
      search: function (kw) { return call("users.search", [kw]); },
      blockStatus: function (userId) { return call("users.blockStatus", [userId]); },
      block: function (userId) { return call("users.block", [userId]); },
      unblock: function (userId) { return call("users.unblock", [userId]); }
    },
    // SDK v5：宿主侧文件上传（需 file:upload），dataUrl 由宿主解码
    file: {
      upload: function (kind, dataUrl, filename) { return call("file.upload", [kind, dataUrl, filename]); }
    }
  };
  window.__mcActivate = null;
  // 插件代码放进独立函数作用域执行（与引导器隔离变量作用域）；
  // 不能用 new Function：沙箱 CSP 只开 script-src 'unsafe-inline'，没有 'unsafe-eval'。
  (function () {
${safeCode}
    var entry = typeof __mcActivate === "function" ? __mcActivate : null;
    if (!entry && typeof window.__mcActivate === "function") entry = window.__mcActivate;
    if (!entry) { post({ __mc: "ready", error: "missing __mcActivate" }); return; }
    try { entry(sdk); post({ __mc: "ready" }); }
    catch (e) { console.error("[plugin] activate error", e); post({ __mc: "ready", error: String((e && e.message) || e) }); }
  })();
})();
</script></body></html>`
}
