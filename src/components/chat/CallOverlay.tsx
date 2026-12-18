import { useCallback, useEffect, useRef, useState } from "react";
import { Mic, MicOff, Phone, PhoneOff, Video, VideoOff, X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { callConfig } from "@/core/network";
import { uuid } from "@/core/network/uuid";
import { ChatAvatar } from "./ChatAvatar";
import {
  endedPresentation,
  formatDuration,
  normalizeMediaType,
  safeParseJson,
  shouldHandleFrame,
  type CallState,
  type IceServer,
  type MediaType,
} from "./callLogic";

function useRefState<T>(initial: T) {
  const ref = useRef<T>(initial);
  const [state, setState] = useState<T>(initial);
  const set = (next: T) => {
    ref.current = next;
    setState(next);
  };
  return [state, ref, set] as const;
}

/**
 * 一对一音视频通话（WebRTC 信令逻辑）。
 * 媒体端到端（RTCPeerConnection），服务端只中继 call.* 帧（后端需求规格 §3.3.1）。
 */
export function useCall(
  selfId: number,
  send: (frame: Record<string, unknown>) => boolean,
  onError: (message: string) => void,
) {
  const [callState, callStateRef, setCallState] = useRefState<CallState>("idle");
  const [callId, callIdRef, setCallId] = useRefState("");
  const [peerId, , setPeerId] = useRefState(0);
  const [peerName, , setPeerName] = useRefState("");
  const [peerColor, , setPeerColor] = useRefState("");
  const [mediaType, mediaTypeRef, setMediaType] = useRefState<MediaType>("video");
  const [, isCallerRef, setIsCaller] = useRefState(false);
  const [micOn, micOnRef, setMicOn] = useRefState(true);
  const [camOn, camOnRef, setCamOn] = useRefState(true);
  const [elapsed, , setElapsed] = useRefState(0);
  const [localStream, localStreamRef, setLocalStream] = useRefState<MediaStream | null>(null);
  const [remoteStream, remoteStreamRef, setRemoteStream] = useRefState<MediaStream | null>(null);

  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);

  const sendRef = useRef(send);
  const onErrorRef = useRef(onError);
  const selfIdRef = useRef(selfId);
  sendRef.current = send;
  onErrorRef.current = onError;
  selfIdRef.current = selfId;

  const pcRef = useRef<RTCPeerConnection | null>(null);
  const iceServersRef = useRef<IceServer[]>([]);
  const elapsedTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const incomingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const endTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startingRef = useRef(false);
  const acceptingRef = useRef(false);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);

  function post(frame: Record<string, unknown>): boolean {
    const ok = sendRef.current(frame);
    if (!ok) onErrorRef.current("连接已断开，通话中止");
    return ok;
  }

  async function loadIceConfig() {
    if (iceServersRef.current.length) return;
    try {
      const data = await callConfig();
      iceServersRef.current = data.iceServers ?? [];
    } catch {
      // 失败时退回空配置：只有 host candidates，同网可用；跨网需部署 TURN，不阻断通话
    }
  }

  function armConnectingTimer() {
    if (connectingTimerRef.current) clearTimeout(connectingTimerRef.current);
    connectingTimerRef.current = setTimeout(() => {
      if (callStateRef.current === "connecting") finish("error");
    }, 30_000);
  }

  function cleanup() {
    if (elapsedTimerRef.current) {
      clearInterval(elapsedTimerRef.current);
      elapsedTimerRef.current = null;
    }
    if (incomingTimerRef.current) {
      clearTimeout(incomingTimerRef.current);
      incomingTimerRef.current = null;
    }
    if (connectingTimerRef.current) {
      clearTimeout(connectingTimerRef.current);
      connectingTimerRef.current = null;
    }
    if (disconnectTimerRef.current) {
      clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = null;
    }
    localStreamRef.current?.getTracks().forEach((track) => track.stop());
    setLocalStream(null);
    setRemoteStream(null);
    pcRef.current?.close();
    pcRef.current = null;
    pendingIceRef.current = [];
    setPeerId(0);
    setPeerName("");
    setPeerColor("");
    setIsCaller(false);
    setMicOn(true);
    setCamOn(true);
  }

  function finish(reason: string) {
    if (callIdRef.current) post({ type: "call.hangup", callId: callIdRef.current });
    cleanup();
    setCallState("ended");
    setCallId("");
    if (endTimerRef.current) clearTimeout(endTimerRef.current);
    endTimerRef.current = setTimeout(() => {
      if (callStateRef.current === "ended") setCallState("idle");
    }, 1800);
    if (reason && reason !== "hangup") {
      onErrorRef.current(reason === "timeout" ? "对方未应答" : "通话异常结束");
    }
  }

  function createPC(): boolean {
    if (pcRef.current) return true;
    if (typeof RTCPeerConnection === "undefined") {
      onErrorRef.current("当前环境不支持音视频通话");
      return false;
    }
    const pc = new RTCPeerConnection({ iceServers: iceServersRef.current });
    pcRef.current = pc;
    pc.onicecandidate = (e) => {
      if (e.candidate && callStateRef.current !== "idle" && callIdRef.current) {
        post({
          type: "call.ice",
          callId: callIdRef.current,
          candidate: JSON.stringify(e.candidate),
        });
      }
    };
    pc.ontrack = (e) => {
      const stream = e.streams[0] ?? new MediaStream([e.track]);
      setRemoteStream(stream);
    };
    pc.onconnectionstatechange = () => {
      const st = pc.connectionState;
      if (st === "failed") {
        finish("error");
        return;
      }
      if (st === "disconnected") {
        if (!disconnectTimerRef.current) {
          disconnectTimerRef.current = setTimeout(() => {
            disconnectTimerRef.current = null;
            if (pcRef.current?.connectionState === "disconnected") finish("error");
          }, 10_000);
        }
        return;
      }
      if (st === "connected" && callStateRef.current === "connecting") {
        if (disconnectTimerRef.current) {
          clearTimeout(disconnectTimerRef.current);
          disconnectTimerRef.current = null;
        }
        if (connectingTimerRef.current) {
          clearTimeout(connectingTimerRef.current);
          connectingTimerRef.current = null;
        }
        setCallState("active");
        setElapsed(0);
        // 用闭包变量累加，避免依赖 render 闭包
        let sec = 0;
        elapsedTimerRef.current = setInterval(() => {
          sec += 1;
          setElapsed(sec);
        }, 1000);
      } else if (st === "connected") {
        if (disconnectTimerRef.current) {
          clearTimeout(disconnectTimerRef.current);
          disconnectTimerRef.current = null;
        }
      }
    };
    return true;
  }

  async function getMedia(): Promise<boolean> {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: true,
        video: mediaTypeRef.current === "video",
      });
      setLocalStream(stream);
      for (const track of stream.getTracks()) pcRef.current?.addTrack(track, stream);
      return true;
    } catch {
      onErrorRef.current("麦克风/摄像头不可用或被拒绝");
      finish("error");
      return false;
    }
  }

  async function flushPendingIce() {
    const pc = pcRef.current;
    if (!pc || !pc.remoteDescription) return;
    while (pendingIceRef.current.length) {
      try {
        await pc.addIceCandidate(pendingIceRef.current.shift()!);
      } catch {
        /* 过期 candidate 忽略 */
      }
    }
  }

  // 媒体流绑定到 <video>/<audio> 元素
  useEffect(() => {
    if (localVideoRef.current) localVideoRef.current.srcObject = localStream;
  }, [localStream, callState, mediaType]);

  useEffect(() => {
    if (remoteVideoRef.current) remoteVideoRef.current.srcObject = remoteStream;
  }, [remoteStream, callState, mediaType]);

  useEffect(() => {
    if (remoteAudioRef.current) remoteAudioRef.current.srcObject = remoteStream;
  }, [remoteStream, callState, mediaType]);

  async function startCall(toUserId: number, type: MediaType = "video", convId = 0) {
    if (callStateRef.current !== "idle" || startingRef.current) return;
    startingRef.current = true;
    try {
      await loadIceConfig();
      const id = uuid();
      setCallId(id);
      setPeerId(toUserId);
      setPeerName("");
      setMediaType(type);
      setIsCaller(true);
      setCallState("connecting");
      armConnectingTimer();
      const frame: Record<string, unknown> = {
        type: "call.invite",
        callId: id,
        toUserId,
        mediaType: type,
      };
      if (convId > 0) frame.convId = convId;
      if (!post(frame)) {
        cleanup();
        setCallState("idle");
        setCallId("");
      }
    } finally {
      startingRef.current = false;
    }
  }

  async function accept() {
    if (callStateRef.current !== "incoming" || acceptingRef.current) return;
    acceptingRef.current = true;
    try {
      await loadIceConfig();
      if (!createPC() || !(await getMedia())) return;
      setCallState("connecting");
      armConnectingTimer();
      if (!post({ type: "call.accept", callId: callIdRef.current })) {
        cleanup();
        setCallState("idle");
        setCallId("");
      }
    } finally {
      acceptingRef.current = false;
    }
  }

  function reject() {
    if (callStateRef.current !== "incoming") return;
    post({ type: "call.reject", callId: callIdRef.current });
    cleanup();
    setCallState("idle");
    setCallId("");
  }

  function toggleMic() {
    const next = !micOnRef.current;
    setMicOn(next);
    localStreamRef.current?.getAudioTracks().forEach((track) => {
      track.enabled = next;
    });
  }

  function toggleCam() {
    const next = !camOnRef.current;
    setCamOn(next);
    localStreamRef.current?.getVideoTracks().forEach((track) => {
      track.enabled = next;
    });
  }

  async function handleFrame(frame: { type: string; [key: string]: unknown }) {
    const shouldHandle = shouldHandleFrame(frame, {
      callId: callIdRef.current,
      state: callStateRef.current,
      isCaller: isCallerRef.current,
      selfId: selfIdRef.current,
      hasPeerConnection: !!pcRef.current,
    });
    if (!shouldHandle) return;
    switch (frame.type) {
      case "call.incoming": {
        if (callStateRef.current !== "idle") {
          post({ type: "call.reject", callId: frame.callId });
          return;
        }
        setCallId(String(frame.callId ?? ""));
        setPeerId(Number(frame.fromUserId ?? 0));
        setPeerName(String(frame.nickname ?? ""));
        setPeerColor(String(frame.avatarColor ?? ""));
        setMediaType(normalizeMediaType(frame.mediaType as string | undefined));
        setIsCaller(false);
        setCallState("incoming");
        if (incomingTimerRef.current) clearTimeout(incomingTimerRef.current);
        incomingTimerRef.current = setTimeout(() => finish("timeout"), 60_000);
        break;
      }
      case "call.busy":
        cleanup();
        setCallState("idle");
        onErrorRef.current("对方正忙");
        break;
      case "call.rejected":
        cleanup();
        setCallState("idle");
        onErrorRef.current("对方已拒绝");
        break;
      case "call.accepted": {
        if (incomingTimerRef.current) {
          clearTimeout(incomingTimerRef.current);
          incomingTimerRef.current = null;
        }
        if (!createPC() || !(await getMedia())) break;
        setCallState("connecting");
        armConnectingTimer();
        const offer = await pcRef.current!.createOffer();
        await pcRef.current!.setLocalDescription(offer);
        if (
          !post({
            type: "call.offer",
            callId: callIdRef.current,
            sdp: JSON.stringify(offer),
          })
        ) {
          finish("error");
        }
        break;
      }
      case "call.offer": {
        const remote = safeParseJson<RTCSessionDescriptionInit>(frame.sdp as string | undefined);
        if (!remote) {
          finish("error");
          break;
        }
        await pcRef.current!.setRemoteDescription(remote);
        await flushPendingIce();
        const answer = await pcRef.current!.createAnswer();
        await pcRef.current!.setLocalDescription(answer);
        if (
          !post({
            type: "call.answer",
            callId: callIdRef.current,
            sdp: JSON.stringify(answer),
          })
        ) {
          finish("error");
        }
        break;
      }
      case "call.answer": {
        const remote = safeParseJson<RTCSessionDescriptionInit>(frame.sdp as string | undefined);
        if (!remote) {
          finish("error");
          break;
        }
        await pcRef.current!.setRemoteDescription(remote);
        await flushPendingIce();
        break;
      }
      case "call.ice": {
        const candidate = safeParseJson<RTCIceCandidateInit>(frame.candidate as string | undefined);
        if (!candidate) break;
        const pc = pcRef.current;
        if (!pc) break;
        if (pc.remoteDescription) await pc.addIceCandidate(candidate);
        else pendingIceRef.current.push(candidate);
        break;
      }
      case "call.ended": {
        cleanup();
        setCallId("");
        const p = endedPresentation(frame.reason as string | undefined);
        if (p.panel) {
          setCallState("ended");
          if (endTimerRef.current) clearTimeout(endTimerRef.current);
          endTimerRef.current = setTimeout(() => {
            if (callStateRef.current === "ended") setCallState("idle");
          }, 1800);
        } else {
          setCallState("idle");
        }
        if (p.toast) onErrorRef.current(p.toast);
        break;
      }
    }
  }

  function onWsDisconnect() {
    if (callStateRef.current === "idle") return;
    cleanup();
    setCallState("idle");
    setCallId("");
  }

  useEffect(
    () => () => {
      if (endTimerRef.current) clearTimeout(endTimerRef.current);
      cleanup();
    },
    [],
  );

  const attachLocalVideo = useCallback((el: HTMLVideoElement | null) => {
    localVideoRef.current = el;
    if (el) el.srcObject = localStreamRef.current;
  }, []);
  const attachRemoteVideo = useCallback((el: HTMLVideoElement | null) => {
    remoteVideoRef.current = el;
    if (el) el.srcObject = remoteStreamRef.current;
  }, []);
  const attachRemoteAudio = useCallback((el: HTMLAudioElement | null) => {
    remoteAudioRef.current = el;
    if (el) el.srcObject = remoteStreamRef.current;
  }, []);

  const statusText =
    callState === "incoming"
      ? mediaType === "video"
        ? "视频来电"
        : "语音来电"
      : callState === "connecting"
        ? "连接中…"
        : callState === "active"
          ? `通话中 ${formatDuration(elapsed)}`
          : "";
  const peerLabel = peerName || `用户 ${peerId}`;

  return {
    callState,
    callId,
    peerId,
    peerName,
    peerColor,
    mediaType,
    micOn,
    camOn,
    elapsed,
    attachLocalVideo,
    attachRemoteVideo,
    attachRemoteAudio,
    statusText,
    peerLabel,
    startCall,
    accept,
    reject,
    toggleMic,
    toggleCam,
    finish,
    handleFrame,
    onWsDisconnect,
  };
}

export type CallHandle = ReturnType<typeof useCall>;

interface OverlayProps {
  call: CallHandle;
}

export function CallOverlay({ call }: OverlayProps) {
  const { callState, mediaType } = call;

  return (
    <>
      {callState === "incoming" && (
        <div
          className="fixed inset-0 z-100 flex items-center justify-center bg-black/55"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-[min(340px,calc(100vw-32px))] rounded-lg border bg-card px-6 py-7 text-center">
            <div
              className="mx-auto mb-2.5 flex size-16 items-center justify-center rounded-full bg-primary text-white"
              style={{ animation: "mc-ring 1.6s ease-in-out infinite" }}
            >
              {mediaType === "video" ? <Video className="size-7" /> : <Phone className="size-7" />}
            </div>
            <p className="m-0 mb-0.5 text-xs text-muted-foreground">{call.statusText}</p>
            <h3 className="m-0 mb-[18px] text-[16px] font-semibold">{call.peerLabel}</h3>
            <div className="flex justify-center gap-5">
              <Button
                size="icon"
                aria-label="拒绝"
                className="size-12 rounded-full bg-destructive text-white hover:bg-destructive/90"
                onClick={call.reject}
              >
                <PhoneOff className="size-5" />
              </Button>
              <Button
                size="icon"
                aria-label="接听"
                className="size-12 rounded-full bg-[var(--mc-success)] text-white hover:opacity-90"
                onClick={() => void call.accept()}
              >
                {mediaType === "video" ? <Video className="size-5" /> : <Phone className="size-5" />}
              </Button>
            </div>
          </div>
        </div>
      )}

      {(callState === "connecting" || callState === "active") && (
        <div className="fixed right-5 bottom-5 z-100 w-[300px] overflow-hidden rounded-lg border bg-secondary shadow-xl">
          {mediaType === "video" ? (
            <div className="relative h-[200px] bg-black/85">
              <video
                ref={call.attachRemoteVideo}
                className="size-full object-cover"
                autoPlay
                playsInline
              />
              <video
                ref={call.attachLocalVideo}
                className="absolute right-2 bottom-2 h-[60px] w-[84px] rounded-md bg-black/40 object-cover"
                autoPlay
                playsInline
                muted
              />
            </div>
          ) : (
            <>
              <div className="flex flex-col items-center gap-2 px-0 pt-6 pb-4">
                <ChatAvatar name={call.peerLabel} color={call.peerColor} size={64} />
                <span className="text-xs text-muted-foreground">语音通话</span>
              </div>
              <audio ref={call.attachRemoteAudio} autoPlay />
            </>
          )}
          <div className="flex items-center gap-2 border-t px-3 py-2.5">
            <span className="flex-1 text-xs tabular-nums text-muted-foreground">
              {call.statusText}
            </span>
            <Button
              size="icon"
              variant="secondary"
              className="size-[34px] rounded-full bg-white/15 text-white hover:bg-white/25"
              aria-label={call.micOn ? "关闭麦克风" : "开启麦克风"}
              onClick={call.toggleMic}
            >
              {call.micOn ? <Mic className="size-4" /> : <MicOff className="size-4" />}
            </Button>
            {mediaType === "video" && (
              <Button
                size="icon"
                variant="secondary"
                className="size-[34px] rounded-full bg-white/15 text-white hover:bg-white/25"
                aria-label={call.camOn ? "关闭摄像头" : "开启摄像头"}
                onClick={call.toggleCam}
              >
                {call.camOn ? <Video className="size-4" /> : <VideoOff className="size-4" />}
              </Button>
            )}
            <Button
              size="icon"
              className="size-[34px] rounded-full bg-destructive text-white hover:bg-destructive/90"
              aria-label="挂断"
              onClick={() => call.finish("hangup")}
            >
              <X className="size-4" />
            </Button>
          </div>
        </div>
      )}

      {callState === "ended" && (
        <div
          className="fixed top-5 left-1/2 z-100 -translate-x-1/2 rounded-full border bg-secondary px-4 py-2 text-[13px] shadow-lg"
          role="status"
        >
          通话已结束
        </div>
      )}
    </>
  );
}
