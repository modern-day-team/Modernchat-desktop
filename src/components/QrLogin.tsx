import { useEffect, useRef } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useQrLogin } from "@/hooks/useQrLogin";

interface Props {
  onLoggedIn: () => void;
}

export default function QrLogin({ onLoggedIn }: Props) {
  const flow = useQrLogin(onLoggedIn);
  const codeInputRef = useRef<HTMLInputElement | null>(null);

  /** 进入第二因子步骤自动聚焦输入框，键盘用户无需再点一次 */
  useEffect(() => {
    if (flow.state === "twofa") codeInputRef.current?.focus();
  }, [flow.state]);

  const onCodeEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    e.preventDefault();
    void flow.submitCode();
  };

  return (
    <Card className="w-[320px] items-center rounded-lg py-6">
      <CardHeader className="w-full items-center">
        <CardTitle className="text-[16px]">扫码登录</CardTitle>
      </CardHeader>
      <CardContent className="flex w-full flex-col items-center gap-3">
        {flow.state === "twofa" ? (
          <>
            <p className="m-0 text-center text-[13px] text-muted-foreground">{flow.message}</p>
            <form
              className="flex w-full max-w-[260px] items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                void flow.submitCode();
              }}
            >
              <Input
                ref={codeInputRef}
                value={flow.code}
                onChange={(e) => flow.setCode(e.target.value)}
                type="text"
                inputMode="text"
                autoComplete="one-time-code"
                maxLength={9}
                placeholder="6 位验证码或 8 位恢复码"
                disabled={flow.submitting}
                onKeyDown={onCodeEnter}
              />
              <Button type="submit" size="sm" disabled={flow.submitting || !flow.code.trim()}>
                {flow.submitting ? "验证中…" : "验证"}
              </Button>
            </form>
            {flow.twofaMethod === "email" && (
              <Button
                variant="link"
                size="sm"
                className="h-auto p-1"
                type="button"
                disabled={flow.sendingEmail || flow.emailCooldown > 0}
                onClick={() => void flow.requestEmailCode()}
              >
                {flow.sendingEmail
                  ? "发送中…"
                  : flow.emailCooldown > 0
                    ? `重新发送（${flow.emailCooldown}s）`
                    : "发送邮箱验证码"}
              </Button>
            )}
            {flow.submitError && (
              <p className="m-0 text-xs text-destructive" role="alert">
                {flow.submitError}
              </p>
            )}
            <Button
              variant="link"
              size="sm"
              className="h-auto p-1"
              type="button"
              disabled={flow.submitting}
              onClick={() => void flow.start()}
            >
              返回二维码登录
            </Button>
          </>
        ) : (
          <>
            <div className="grid size-[220px] place-items-center overflow-hidden rounded-md border">
              {flow.qrImage ? (
                <img className="size-full object-contain" src={flow.qrImage} alt="登录二维码" />
              ) : flow.state === "loading" ? (
                <Loader2 className="size-6 animate-spin text-muted-foreground" aria-hidden="true" />
              ) : (
                <span className="text-muted-foreground">—</span>
              )}
            </div>
            <p className="m-0 text-center text-[13px] text-muted-foreground">{flow.message}</p>
            {flow.state === "ready" && (
              <p className="m-0 text-xs text-muted-foreground tabular-nums">
                有效期 {flow.secondsLeft} 秒
              </p>
            )}
            <Button
              variant="link"
              size="sm"
              className="h-auto p-1"
              type="button"
              disabled={flow.state === "loading"}
              onClick={() => void flow.start()}
            >
              {flow.state === "loading" ? "生成中…" : "重新生成"}
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  );
}
