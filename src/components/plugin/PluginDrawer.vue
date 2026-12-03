<script setup lang="ts">
/**
 * 插件管理抽屉：列表 / 上传安装 / URL 安装 / 权限确认 / 启停 / 卸载。
 * 安装响应带 X-Plugin-Perms-Changed 时必须重新确认权限后才启用。
 */
import { onMounted, ref } from 'vue'

import {
  installPluginFromFile,
  installPluginFromUrl,
  listPlugins,
  setPluginEnabled,
  uninstallPlugin,
  type PluginInstallResult,
} from '../../core/network'
import type { Plugin } from '../../core/plugin/types'
import type { PluginHost } from '../../composables/usePluginHost'

const props = defineProps<{ host: PluginHost }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const plugins = ref<Plugin[]>([])
const loading = ref(false)
const installing = ref(false)
const error = ref('')
const urlInput = ref('')
const fileInput = ref<HTMLInputElement | null>(null)
/** 待确认的安装结果（展示权限清单） */
const pendingInstall = ref<PluginInstallResult | null>(null)

async function load() {
  loading.value = true
  try {
    plugins.value = (await listPlugins()) ?? []
  } catch {
    // 保留旧列表
  } finally {
    loading.value = false
  }
}

onMounted(load)

async function onPickFile(ev: Event) {
  const input = ev.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  installing.value = true
  error.value = ''
  try {
    const r = await installPluginFromFile(file)
    pendingInstall.value = r
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '安装失败'
  } finally {
    installing.value = false
  }
}

async function onInstallUrl() {
  const url = urlInput.value.trim()
  if (!url) return
  installing.value = true
  error.value = ''
  try {
    const r = await installPluginFromUrl(url)
    pendingInstall.value = r
    urlInput.value = ''
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '安装失败'
  } finally {
    installing.value = false
  }
}

async function confirmInstall() {
  const r = pendingInstall.value
  if (!r) return
  try {
    const updated = await setPluginEnabled(r.plugin.id, true)
    await props.host.reloadPlugin(updated)
    pendingInstall.value = null
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '启用失败'
  }
}

async function toggle(p: Plugin) {
  try {
    const updated = await setPluginEnabled(p.id, !p.enabled)
    await props.host.reloadPlugin(updated)
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '操作失败'
  }
}

async function remove(p: Plugin) {
  try {
    await uninstallPlugin(p.id)
    await props.host.reloadPlugin({ ...p, enabled: false })
    await load()
  } catch (e) {
    error.value = e instanceof Error ? e.message : '卸载失败'
  }
}
</script>

<template>
  <Teleport to="body">
    <div class="pdrawer" @click.self="emit('close')">
      <div class="pdrawer__panel">
        <header class="pdrawer__head">
          <strong>插件管理</strong>
          <button type="button" class="pdrawer__link" @click="emit('close')">关闭</button>
        </header>

        <div class="pdrawer__install">
          <button type="button" class="pdrawer__btn" :disabled="installing" @click="fileInput?.click()">
            {{ installing ? '安装中…' : '上传安装' }}
          </button>
          <input ref="fileInput" type="file" accept=".js,.ts,.mjs,.mts" hidden @change="onPickFile" />
          <input v-model="urlInput" class="pdrawer__url" placeholder="或粘贴插件 URL（https）" @keyup.enter="onInstallUrl" />
          <button type="button" class="pdrawer__btn" :disabled="installing || !urlInput.trim()" @click="onInstallUrl">
            URL 安装
          </button>
        </div>
        <p v-if="error" class="pdrawer__error">{{ error }}</p>

        <!-- 权限确认 -->
        <div v-if="pendingInstall" class="pdrawer__confirm">
          <strong>确认启用「{{ pendingInstall.plugin.name }}」{{ pendingInstall.plugin.version }}</strong>
          <p v-if="pendingInstall.permsChanged" class="pdrawer__warn">
            {{ pendingInstall.updated ? `升级自 ${pendingInstall.oldVersion ?? '旧版本'}，` : '' }}权限或域名白名单有变化，请重新确认
          </p>
          <div class="pdrawer__perms">
            <span class="pdrawer__perm-label">权限</span>
            <span v-for="p in pendingInstall.plugin.permissions" :key="p" class="pdrawer__perm">{{ p }}</span>
            <template v-if="pendingInstall.plugin.allowedHosts.length">
              <span class="pdrawer__perm-label">网络白名单</span>
              <span v-for="h in pendingInstall.plugin.allowedHosts" :key="h" class="pdrawer__perm is-host">{{ h }}</span>
            </template>
          </div>
          <p class="pdrawer__hint">插件运行在隔离沙箱中，拿不到登录凭证；声明权限后可访问对应宿主能力</p>
          <div class="pdrawer__confirm-actions">
            <button type="button" class="pdrawer__btn is-primary" @click="confirmInstall">确认启用</button>
            <button type="button" class="pdrawer__link" @click="pendingInstall = null">稍后</button>
          </div>
        </div>

        <div class="pdrawer__list">
          <p v-if="loading" class="pdrawer__empty">加载中…</p>
          <p v-else-if="!plugins.length" class="pdrawer__empty">还没有安装插件。可从官网插件市场下载示例安装。</p>
          <div v-for="p in plugins" :key="p.id" class="pdrawer__item">
            <div class="pdrawer__item-body">
              <div class="pdrawer__item-name">
                {{ p.name }} <span class="pdrawer__ver num">{{ p.version }}</span>
                <span v-if="p.globalDisabled" class="pdrawer__off">已被站长下架</span>
              </div>
              <p class="pdrawer__desc">{{ p.description }}</p>
              <p class="pdrawer__perms-mini">{{ p.permissions.join(' · ') }}</p>
            </div>
            <div class="pdrawer__item-actions">
              <button type="button" class="pdrawer__link" :disabled="p.globalDisabled" @click="toggle(p)">
                {{ p.enabled ? '停用' : '启用' }}
              </button>
              <button type="button" class="pdrawer__link is-danger" @click="remove(p)">卸载</button>
            </div>
          </div>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.pdrawer {
  position: fixed;
  inset: 0;
  z-index: 90;
  display: flex;
  align-items: flex-start;
  justify-content: center;
  padding-top: 8vh;
  background: rgb(0 0 0 / 45%);
}

.pdrawer__panel {
  width: 480px;
  max-height: 76vh;
  display: flex;
  flex-direction: column;
  border-radius: var(--mc-radius-lg);
  background: var(--mc-bg-container);
  box-shadow: 0 12px 40px rgb(0 0 0 / 30%);
  overflow: hidden;
}

.pdrawer__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 14px 16px;
  font-size: var(--mc-fs-emphasis);
}

.pdrawer__install {
  display: flex;
  gap: 8px;
  padding: 0 16px 8px;
}

.pdrawer__url {
  flex: 1;
  min-width: 0;
  padding: 7px 10px;
  border: 1px solid var(--mc-hairline);
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-page);
  color: var(--mc-text);
  font: inherit;
  font-size: var(--mc-fs-sm);
}

.pdrawer__btn {
  padding: 7px 14px;
  border: none;
  border-radius: var(--mc-radius-sm);
  background: var(--mc-bg-raised);
  color: var(--mc-text);
  font-size: var(--mc-fs-sm);
  cursor: pointer;
  white-space: nowrap;
}

.pdrawer__btn.is-primary {
  background: var(--mc-brand);
  color: #fff;
}

.pdrawer__btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.pdrawer__error {
  margin: 0;
  padding: 0 16px 8px;
  font-size: var(--mc-fs-sm);
  color: var(--mc-danger);
}

.pdrawer__confirm {
  margin: 0 16px 10px;
  padding: 12px;
  border: 1px solid var(--mc-brand);
  border-radius: var(--mc-radius-md);
  background: var(--mc-bg-page);
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.pdrawer__confirm strong {
  font-size: var(--mc-fs-body);
}

.pdrawer__warn {
  margin: 0;
  font-size: var(--mc-fs-sm);
  color: var(--mc-danger);
}

.pdrawer__perms {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
}

.pdrawer__perm-label {
  font-size: var(--mc-fs-caption);
  color: var(--mc-text-faint);
  margin-right: 2px;
}

.pdrawer__perm {
  padding: 1px 8px;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-bg-raised);
  font-size: var(--mc-fs-caption);
  color: var(--mc-text-muted);
}

.pdrawer__perm.is-host {
  outline: 1px solid var(--mc-danger);
}

.pdrawer__hint {
  margin: 0;
  font-size: var(--mc-fs-caption);
  color: var(--mc-text-faint);
}

.pdrawer__confirm-actions {
  display: flex;
  gap: 10px;
  align-items: center;
}

.pdrawer__list {
  flex: 1;
  overflow-y: auto;
  border-top: 1px solid var(--mc-hairline);
}

.pdrawer__item {
  display: flex;
  gap: 10px;
  padding: 12px 16px;
  border-bottom: 1px solid var(--mc-hairline);
}

.pdrawer__item-body {
  flex: 1;
  min-width: 0;
}

.pdrawer__item-name {
  font-size: var(--mc-fs-body);
}

.pdrawer__ver {
  color: var(--mc-text-faint);
  font-size: var(--mc-fs-caption);
  margin-left: 4px;
}

.pdrawer__off {
  margin-left: 6px;
  padding: 0 6px;
  border-radius: var(--mc-radius-pill);
  background: var(--mc-danger);
  color: #fff;
  font-size: var(--mc-fs-caption);
}

.pdrawer__desc {
  margin: 2px 0;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.pdrawer__perms-mini {
  margin: 0;
  font-size: var(--mc-fs-caption);
  color: var(--mc-text-faint);
}

.pdrawer__item-actions {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: flex-end;
}

.pdrawer__empty {
  padding: 28px 16px;
  text-align: center;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.pdrawer__link {
  border: none;
  background: none;
  color: var(--mc-link);
  cursor: pointer;
  font-size: var(--mc-fs-sm);
  padding: 0;
}

.pdrawer__link.is-danger {
  color: var(--mc-danger);
}

.pdrawer__link:disabled {
  opacity: 0.4;
  cursor: default;
}
</style>
