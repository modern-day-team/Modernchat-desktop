import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { useAttachment } from "@/hooks/useAttachment";
import type { UIDescNode } from "@/core/plugin/types";

interface Props {
  node: UIDescNode;
  onAction?: (action: string, value?: unknown) => void;
}

/**
 * 描述式 UI 白名单渲染器（递归）。
 * 输入必经 uiDesc 校验（宿主侧唯一闸门），本组件只做白名单组件 → 原生/shadcn 控件的映射。
 */
export default function DeclarativeNode({ node, onAction }: Props) {
  const [inputValue, setInputValue] = useState(String(node.props.value ?? ""));
  const [checked, setChecked] = useState(node.props.checked === true);
  const [switched, setSwitched] = useState(node.props.on === true);
  const rawSrc = String(node.props.src ?? "");
  // 站内 uploads 走 mcattach / blob 代理；外链（校验层已限 http/https）直接渲染
  const imgSrc = useAttachment(rawSrc);

  const action = node.action;
  const isTextInput = node.component === "input" || node.component === "textarea";

  function fire() {
    if (action) onAction?.(action, isTextInput ? inputValue : undefined);
  }

  const childHandler = (a: string, v?: unknown) => onAction?.(a, v);

  switch (node.component) {
    case "card":
      return (
        <div className="flex flex-col gap-2 rounded-md border bg-background/60 p-3">
          {node.props.title ? (
            <div className="text-[13px] font-semibold">{String(node.props.title)}</div>
          ) : null}
          {(node.children ?? []).map((c, i) => (
            <DeclarativeNode key={i} node={c} onAction={childHandler} />
          ))}
        </div>
      );
    case "list":
      return (
        <div className="flex flex-col divide-y">
          {(node.children ?? []).map((c, i) => (
            <div key={i} className="py-1.5">
              <DeclarativeNode node={c} onAction={childHandler} />
            </div>
          ))}
        </div>
      );
    case "divider":
      return <Separator className="my-1" />;
    case "text":
      return (
        <span className="text-[13px] leading-relaxed break-words whitespace-pre-wrap text-foreground">
          {String(node.props.content ?? "")}
        </span>
      );
    case "badge":
      return (
        <Badge variant={node.props.tone === "danger" ? "destructive" : "default"} className="self-start">
          {String(node.props.text ?? "")}
        </Badge>
      );
    case "link":
      return (
        <a
          className="text-[13px] break-all text-primary underline underline-offset-2"
          href={String(node.props.href ?? "")}
          target="_blank"
          rel="noopener noreferrer"
        >
          {String(node.props.text || node.props.href || "")}
        </a>
      );
    case "image":
      return imgSrc ? (
        <img
          className="max-h-[180px] max-w-full rounded-md object-contain"
          src={imgSrc}
          alt={String(node.props.alt ?? "")}
        />
      ) : null;
    case "progress": {
      const value = Math.max(0, Math.min(100, Number(node.props.value ?? 0)));
      return (
        <div className="h-1.5 overflow-hidden rounded-full bg-secondary">
          <div
            className="h-full rounded-full bg-primary transition-[width] duration-200"
            style={{ width: `${value}%` }}
          />
        </div>
      );
    }
    case "button":
      return (
        <Button size="sm" className="self-start" onClick={fire}>
          {String(node.props.text ?? "")}
        </Button>
      );
    case "input":
      return (
        <input
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") fire();
          }}
          placeholder={String(node.props.placeholder ?? "")}
          className="h-8 w-full rounded-md border bg-card px-2.5 text-[13px] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
        />
      );
    case "textarea":
      return (
        <textarea
          value={inputValue}
          onChange={(e) => setInputValue(e.target.value)}
          rows={3}
          placeholder={String(node.props.placeholder ?? "")}
          className="w-full rounded-md border bg-card px-2.5 py-2 text-[13px] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40"
        />
      );
    case "checkbox":
      return (
        <Label className="cursor-pointer font-normal">
          <Checkbox
            checked={checked}
            onCheckedChange={(v) => {
              const next = v === true;
              setChecked(next);
              if (action) onAction?.(action, next);
            }}
          />
          <span>{String(node.props.text ?? "")}</span>
        </Label>
      );
    case "switch":
      return (
        <Switch
          checked={switched}
          onCheckedChange={(next) => {
            setSwitched(next);
            if (action) onAction?.(action, next);
          }}
        />
      );
    case "select":
      return (
        <select
          className="h-8 w-full rounded-md border bg-card px-2.5 text-[13px] outline-none focus-visible:border-ring"
          onChange={(e) => {
            if (action) onAction?.(action, e.target.value);
          }}
        >
          {String(node.props.options ?? "")
            .split(",")
            .map((o, i) => (
              <option key={i} value={o}>
                {o}
              </option>
            ))}
        </select>
      );
    case "empty":
      return (
        <div className="flex flex-col items-center gap-1.5 py-3 text-[13px] text-muted-foreground">
          <span className="text-[26px]">📭</span>
          <span>{String(node.props.text || "暂无内容")}</span>
        </div>
      );
    case "loading":
      return (
        <div className="flex flex-col items-center gap-1.5 py-3 text-[13px] text-muted-foreground">
          <span className="size-[18px] animate-spin rounded-full border-2 border-muted border-t-primary" />
          <span>{String(node.props.text || "加载中…")}</span>
        </div>
      );
    default:
      return (
        <span className="text-xs text-muted-foreground">[{node.component}]</span>
      );
  }
}
