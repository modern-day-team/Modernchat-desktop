/** 图片压缩：最大边 1600，转 webp（质量 0.82）。与主仓库 web 端口径一致。 */
const COMPRESS_MAX_EDGE = 1600
const COMPRESS_QUALITY = 0.82

/**
 * 发送前压缩图片：>200KB 的位图走 canvas 缩到 1600 边长 webp；
 * GIF（多帧动画）与小图原样上传。解码/编码失败也回原图，绝不阻断发送。
 */
export async function compressImage(file: File): Promise<{ blob: Blob; name: string }> {
  const isPngJpeg =
    ['image/jpeg', 'image/png'].includes(file.type) ||
    /\.jpe?g$/i.test(file.name) ||
    /\.png$/i.test(file.name)
  if (file.size <= 200 * 1024 || !isPngJpeg) return { blob: file, name: file.name }
  try {
    const bitmap = await createImageBitmap(file)
    const scale = Math.min(1, COMPRESS_MAX_EDGE / Math.max(bitmap.width, bitmap.height))
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) return { blob: file, name: file.name }
    ctx.drawImage(bitmap, 0, 0, w, h)
    bitmap.close()
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, 'image/webp', COMPRESS_QUALITY),
    )
    if (!blob || blob.size >= file.size) return { blob: file, name: file.name }
    return { blob, name: file.name.replace(/\.\w+$/, '') + '.webp' }
  } catch {
    return { blob: file, name: file.name }
  }
}

/** 语音录制：点击开始/再点结束（与主仓库交互一致），60s 上限。 */
export class VoiceRecorder {
  private recorder: MediaRecorder | null = null
  private chunks: Blob[] = []
  private stream: MediaStream | null = null

  get active(): boolean {
    return this.recorder !== null
  }

  get mimeType(): string {
    return this.recorder?.mimeType || 'audio/webm'
  }

  /** 开始录制；返回 false 表示环境不支持或麦克风被拒。 */
  async start(): Promise<boolean> {
    if (this.recorder) return false
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') return false
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    } catch {
      return false
    }
    this.chunks = []
    this.recorder = new MediaRecorder(this.stream)
    this.recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) this.chunks.push(ev.data)
    }
    this.recorder.start()
    return true
  }

  /** 停止并收集结果；<1s 或 <1KB 视为无效返回 null。 */
  stop(): Promise<Blob | null> {
    return new Promise((resolve) => {
      const rec = this.recorder
      if (!rec) return resolve(null)
      rec.onstop = () => {
        this.stream?.getTracks().forEach((tr) => tr.stop())
        const blob = new Blob(this.chunks, { type: this.mimeType })
        this.recorder = null
        this.stream = null
        this.chunks = []
        resolve(blob.size < 1024 ? null : blob)
      }
      rec.stop()
    })
  }

  /** 丢弃当前录音（切会话等场景）。 */
  cancel() {
    const rec = this.recorder
    if (!rec) return
    rec.onstop = () => {
      this.stream?.getTracks().forEach((tr) => tr.stop())
      this.recorder = null
      this.stream = null
      this.chunks = []
    }
    rec.stop()
  }
}
