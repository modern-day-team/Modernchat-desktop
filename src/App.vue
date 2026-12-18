<script setup lang="ts">
import { onMounted, ref } from 'vue'
import ChatView from './components/ChatView.vue'
import QrLogin from './components/QrLogin.vue'
import { checkVersion, restoreToken } from './core/network'

const loggedIn = ref(false)
/** 钥匙串令牌恢复完成前不渲染任何页面，避免登录页闪一下再跳进聊天 */
const booting = ref(true)
const version = ref<{ minVersion: string; upgradeRequired: boolean; message?: string } | null>(null)
const status = ref('')

onMounted(async () => {
  try {
    loggedIn.value = !!(await restoreToken())
  } catch {
    loggedIn.value = false
  } finally {
    booting.value = false
  }
  // 版本协商不阻塞进入应用：失败只影响提示条，不影响聊天
  try {
    const r = await checkVersion()
    version.value = r
    status.value = r.upgradeRequired ? (r.message ?? '有新版本可用，请升级后使用') : ''
  } catch {
    status.value = ''
  }
})
</script>

<template>
  <div class="app">
    <p v-if="version?.upgradeRequired" class="app__warn" role="status">
      最低版本 {{ version.minVersion }} · {{ status }}
    </p>
    <div v-if="booting" class="app__boot">
      <span class="app__spinner" aria-hidden="true" />
      <p>正在恢复登录状态…</p>
    </div>
    <QrLogin v-else-if="!loggedIn" class="app__login" @logged-in="loggedIn = true" />
    <ChatView v-else class="app__view" @logged-out="loggedIn = false" />
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  height: 100vh;
  overflow: hidden;
}

.app__warn {
  flex: none;
  margin: 0;
  padding: 6px 12px;
  text-align: center;
  font-size: var(--mc-fs-sm);
  color: var(--mc-danger);
  background: var(--mc-bg-container);
  border-bottom: 1px solid var(--mc-hairline);
}

.app__boot {
  flex: 1;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  color: var(--mc-text-muted);
  font-size: var(--mc-fs-body);
}

.app__boot p {
  margin: 0;
}

.app__spinner {
  width: 26px;
  height: 26px;
  border: 2px solid var(--mc-hairline);
  border-top-color: var(--mc-brand);
  border-radius: 50%;
  animation: app-spin 0.8s linear infinite;
}

@keyframes app-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .app__spinner {
    animation-duration: 2s;
  }
}

.app__login {
  margin: auto;
}

.app__view {
  flex: 1;
  min-height: 0;
}
</style>
