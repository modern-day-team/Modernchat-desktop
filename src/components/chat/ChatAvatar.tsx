import { cn } from "@/lib/utils";

interface Props {
  name: string;
  color?: string;
  size?: number;
  /** 群聊样式：圆角方形底色块 */
  group?: boolean;
}

/** 名字首字（英文取大写首字母，中文取第一个字）。 */
export function ChatAvatar({ name, color = "#7b8290", size = 32, group = false }: Props) {
  const trimmed = name?.trim() ?? "";
  let initial = "?";
  if (trimmed) {
    const ch = [...trimmed][0] ?? "?";
    initial = /[a-z]/i.test(ch) ? ch.toUpperCase() : ch;
  }
  return (
    <span
      className={cn(
        "inline-flex flex-none items-center justify-center text-white select-none",
        group ? "rounded-md" : "rounded-full",
      )}
      style={{
        width: `${size}px`,
        height: `${size}px`,
        background: color,
        fontSize: `${Math.round(size * 0.45)}px`,
      }}
    >
      {initial}
    </span>
  );
}

export default ChatAvatar;
