<script setup lang="ts">
import { nextTick, ref, watch } from 'vue'

import { useQrLogin } from '../composables/useQrLogin'

const emit = defineEmits<{ (e: 'logged-in'): void }>()
const {
  qrImage,
  state,
  message,
  secondsLeft,
  start,
  code,
  twofaMethod,
  submitting,
  sendingEmail,
  submitError,
  emailCooldown,
  submitCode,
  requestEmailCode,
} = useQrLogin(() => emit('logged-in'))

/** 进入第二因子步骤自动聚焦输入框，键盘用户无需再点一次 */
const codeInput = ref<HTMLInputElement | null>(null)
watch(state, (s) => {
  if (s === 'twofa') void nextTick(() => codeInput.value?.focus())
})

/** 输入法组合中的 Enter 是选词，不当作提交 */
function onCodeEnter(e: KeyboardEvent) {
  if (e.isComposing) return
  e.preventDefault()
  void submitCode()
}
</script>

<template>
  <section class="qr">
    <h2>扫码登录</h2>

    <template v-if="state === 'twofa'">
      <p class="qr__message">{{ message }}</p>
      <form class="qr__twofa" @submit.prevent="submitCode">
        <input
          ref="codeInput"
          v-model="code"
          class="qr__input"
          type="text"
          inputmode="text"
          autocomplete="one-time-code"
          maxlength="9"
          placeholder="6 位验证码或 8 位恢复码"
          :disabled="submitting"
          @keydown.enter="onCodeEnter"
        />
        <button class="qr__submit" type="submit" :disabled="submitting || !code.trim()">
          {{ submitting ? '验证中…' : '验证' }}
        </button>
      </form>
      <button
        v-if="twofaMethod === 'email'"
        class="qr__retry"
        type="button"
        :disabled="sendingEmail || emailCooldown > 0"
        @click="requestEmailCode"
      >
        {{ sendingEmail ? '发送中…' : emailCooldown > 0 ? `重新发送（${emailCooldown}s）` : '发送邮箱验证码' }}
      </button>
      <p v-if="submitError" class="qr__error">{{ submitError }}</p>
      <button class="qr__retry" type="button" :disabled="submitting" @click="start">返回二维码登录</button>
    </template>

    <template v-else>
      <img v-if="qrImage" class="qr__image" :src="qrImage" alt="登录二维码" />
      <div v-else class="qr__placeholder">{{ state === 'loading' ? '生成中…' : '—' }}</div>
      <p class="qr__message">{{ message }}</p>
      <p v-if="state === 'ready'" class="qr__hint num">有效期 {{ secondsLeft }} 秒</p>
      <button class="qr__retry" type="button" :disabled="state === 'loading'" @click="start">
        {{ state === 'loading' ? '生成中…' : '重新生成' }}
      </button>
    </template>
  </section>
</template>

<style scoped>
.qr {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 24px;
  border-radius: var(--mc-radius-lg);
  background: var(--mc-bg-container);
}

.qr h2 {
  margin: 0;
  font-size: var(--mc-fs-title);
}

.qr__image,
.qr__placeholder {
  width: 220px;
  height: 220px;
  display: grid;
  place-items: center;
  border: 1px solid var(--mc-hairline);
  border-radius: var(--mc-radius-md);
}

.qr__message {
  margin: 0;
  font-size: var(--mc-fs-body);
  color: var(--mc-text-muted);
  text-align: center;
}

.qr__hint {
  margin: 0;
  font-size: var(--mc-fs-sm);
  color: var(--mc-text-faint);
}

.qr__twofa {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  max-width: 260px;
}

.qr__input {
  flex: 1;
  min-width: 0;
  padding: 8px 10px;
  font-size: var(--mc-fs-body);
  color: var(--mc-text);
  background: var(--mc-bg-container);
  border: 1px solid var(--mc-hairline);
  border-radius: var(--mc-radius-sm);
  outline: none;
}

.qr__input:focus {
  border-color: var(--mc-brand);
}

.qr__submit {
  border: none;
  padding: 8px 14px;
  font-size: var(--mc-fs-body);
  color: #fff;
  background: var(--mc-brand);
  border-radius: var(--mc-radius-sm);
  cursor: pointer;
}

.qr__submit:disabled {
  opacity: 0.5;
  cursor: default;
}

.qr__error {
  margin: 0;
  font-size: var(--mc-fs-sm);
  color: var(--mc-danger);
}

.qr__retry {
  border: none;
  background: none;
  color: var(--mc-link);
  cursor: pointer;
  font-size: var(--mc-fs-body);
  padding: 4px 8px;
}

.qr__retry:disabled {
  color: var(--mc-text-faint);
  cursor: default;
}
</style>
