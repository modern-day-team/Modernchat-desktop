import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import QRCode from "qrcode";

import {
  ApiError,
  qrPayload,
  qrStart,
  qrStatus,
  setToken,
  twofaEmailCode,
  twofaVerify,
  type TwofaMethod,
} from "../core/network";

/**
 * 扫码登录流程状态机：生成票据 → 渲染二维码 → 2.5s 轮询 → 一次性消费 → 落 token。
 * 账号开启 2FA 时 confirmed 只下发第二因子票据（twofa:true + method），需再经
 * /auth/2fa/verify 换登录态；发起方 bind 随每次 status body 回传。
 */
export interface QrLoginSnapshot {
  qrImage: string;
  state: "loading" | "ready" | "twofa" | "expired" | "error";
  message: string;
  secondsLeft: number;
  code: string;
  twofaMethod: TwofaMethod | "";
  submitting: boolean;
  sendingEmail: boolean;
  submitError: string;
  emailCooldown: number;
}

export function createQrLoginStore(onLoggedIn: () => void) {
  let snap: QrLoginSnapshot = {
    qrImage: "",
    state: "loading",
    message: "正在生成登录二维码…",
    secondsLeft: 0,
    code: "",
    twofaMethod: "",
    submitting: false,
    sendingEmail: false,
    submitError: "",
    emailCooldown: 0,
  };
  const listeners = new Set<() => void>();
  function commit(patch: Partial<QrLoginSnapshot>) {
    snap = { ...snap, ...patch };
    listeners.forEach((l) => l());
  }

  let ticket = "";
  let bind = "";
  let twofaTicket = "";
  let pollTimer: number | null = null;
  let countdownTimer: number | null = null;
  let cooldownTimer: number | null = null;
  let disposed = false;
  let runId = 0;
  let pollingRun = 0;

  function stopTimers() {
    if (pollTimer) window.clearInterval(pollTimer);
    if (countdownTimer) window.clearInterval(countdownTimer);
    if (cooldownTimer) window.clearInterval(cooldownTimer);
    pollTimer = null;
    countdownTimer = null;
    cooldownTimer = null;
  }

  function clearCooldown() {
    if (cooldownTimer) window.clearInterval(cooldownTimer);
    cooldownTimer = null;
    commit({ emailCooldown: 0 });
  }

  function startCooldown(seconds: number) {
    clearCooldown();
    let left = Math.max(0, seconds);
    commit({ emailCooldown: left });
    if (!left) return;
    cooldownTimer = window.setInterval(() => {
      left = Math.max(0, left - 1);
      commit({ emailCooldown: left });
      if (left === 0 && cooldownTimer) {
        window.clearInterval(cooldownTimer);
        cooldownTimer = null;
      }
    }, 1000);
  }

  function resetTwofa() {
    twofaTicket = "";
    commit({
      twofaMethod: "",
      code: "",
      submitting: false,
      sendingEmail: false,
      submitError: "",
    });
    clearCooldown();
  }

  function enterTwofa(t: string, method: TwofaMethod) {
    stopTimers();
    resetTwofa();
    twofaTicket = t;
    commit({
      twofaMethod: method,
      state: "twofa",
      message:
        method === "email"
          ? "账号已开启两步验证，请输入邮箱验证码（可点下方发送）"
          : "账号已开启两步验证，请输入验证器 6 位验证码或恢复码",
    });
  }

  function expireTwofa() {
    twofaTicket = "";
    clearCooldown();
    commit({
      twofaMethod: "",
      code: "",
      submitError: "",
      state: "expired",
      message: "登录会话已失效，请重新生成二维码",
    });
  }

  function handleTwofaError(err: unknown, fallback: string) {
    if (err instanceof ApiError && err.status === 400 && err.message.includes("登录会话已失效")) {
      expireTwofa();
      return;
    }
    commit({ submitError: err instanceof ApiError ? err.message : fallback });
  }

  async function poll() {
    if (!ticket || disposed || pollingRun === runId) return;
    const id = runId;
    const current = ticket;
    const currentBind = bind;
    pollingRun = id;
    try {
      const r = await qrStatus(current, currentBind);
      if (disposed || id !== runId) return;
      if (r.status === "confirmed") {
        if (r.token) {
          stopTimers();
          await setToken(r.token);
          if (disposed || id !== runId) return;
          commit({ message: "登录成功" });
          onLoggedIn();
          return;
        }
        if (r.twofa && r.ticket) {
          ticket = "";
          bind = "";
          enterTwofa(r.ticket, r.method === "email" ? "email" : "app");
          return;
        }
        return;
      }
      if (r.status === "expired") {
        stopTimers();
        commit({ state: "expired", message: "二维码已过期，请重新生成" });
      }
    } catch {
      // 网络抖动不打断轮询，下一次自然重试
    } finally {
      if (pollingRun === id) pollingRun = 0;
    }
  }

  async function start() {
    disposed = false;
    stopTimers();
    resetTwofa();
    const id = ++runId;
    ticket = "";
    bind = "";
    commit({ state: "loading", message: "正在生成登录二维码…", qrImage: "" });
    try {
      const r = await qrStart();
      if (disposed || id !== runId) return;
      ticket = r.token;
      bind = r.bind ?? "";
      const image = await QRCode.toDataURL(qrPayload(ticket), {
        width: 220,
        margin: 1,
        color: { dark: "#1a1a1a", light: "#ffffff" },
      });
      if (disposed || id !== runId) return;
      const seconds = Math.max(0, Math.ceil((new Date(r.expiresAt).getTime() - Date.now()) / 1000));
      commit({
        qrImage: image,
        state: "ready",
        message: "请用手机端扫描二维码并确认登录",
        secondsLeft: seconds,
      });
      let left = seconds;
      countdownTimer = window.setInterval(() => {
        left = Math.max(0, left - 1);
        commit({ secondsLeft: left });
      }, 1000);
      pollTimer = window.setInterval(poll, 2500);
    } catch {
      if (disposed || id !== runId) return;
      commit({ state: "error", message: "无法连接主仓库，请检查服务地址" });
    }
  }

  function setCode(value: string) {
    commit({ code: value });
  }

  async function submitCode() {
    const value = snap.code.trim();
    const id = runId;
    const currentTicket = twofaTicket;
    if (!value || snap.submitting || !currentTicket) return;
    commit({ submitting: true, submitError: "" });
    try {
      const r = await twofaVerify(currentTicket, value);
      if (disposed || id !== runId || currentTicket !== twofaTicket) return;
      await setToken(r.token);
      if (disposed || id !== runId || currentTicket !== twofaTicket) return;
      commit({ message: "登录成功" });
      onLoggedIn();
    } catch (err) {
      if (disposed || id !== runId || currentTicket !== twofaTicket) return;
      handleTwofaError(err, "验证失败，请重试");
      commit({ code: "" });
    } finally {
      if (id === runId && currentTicket === twofaTicket) commit({ submitting: false });
    }
  }

  async function requestEmailCode() {
    const id = runId;
    const currentTicket = twofaTicket;
    if (!currentTicket || snap.sendingEmail || snap.emailCooldown > 0) return;
    commit({ sendingEmail: true, submitError: "" });
    try {
      const r = await twofaEmailCode(currentTicket);
      if (disposed || id !== runId || currentTicket !== twofaTicket) return;
      startCooldown(r.cooldownSeconds ?? 60);
    } catch (err) {
      if (disposed || id !== runId || currentTicket !== twofaTicket) return;
      handleTwofaError(err, "验证码发送失败，请重试");
    } finally {
      if (id === runId && currentTicket === twofaTicket) commit({ sendingEmail: false });
    }
  }

  function dispose() {
    disposed = true;
    stopTimers();
  }

  return {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snap,
    start,
    setCode,
    submitCode,
    requestEmailCode,
    dispose,
  };
}

export type QrLoginStore = ReturnType<typeof createQrLoginStore>;

export function useQrLogin(onLoggedIn: () => void) {
  const cbRef = useRef(onLoggedIn);
  useEffect(() => {
    cbRef.current = onLoggedIn;
  }, [onLoggedIn]);
  const [store] = useState<QrLoginStore>(() => createQrLoginStore(() => cbRef.current()));
  useEffect(() => {
    void store.start();
    return () => store.dispose();
  }, [store]);
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  return {
    ...snapshot,
    start: store.start,
    setCode: store.setCode,
    submitCode: store.submitCode,
    requestEmailCode: store.requestEmailCode,
  };
}
