import { X } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useAttachment } from "@/hooks/useAttachment";

interface Props {
  srcPath: string | null;
  onClose: () => void;
}

export default function ImageLightbox({ srcPath, onClose }: Props) {
  const src = useAttachment(srcPath ?? "");
  if (!srcPath) return null;

  return (
    <div
      className="fixed inset-0 z-100 flex cursor-zoom-out items-center justify-center bg-black/75"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      {src && (
        <img
          src={src}
          alt="图片预览"
          className="max-h-[92vh] max-w-[92vw] cursor-default rounded-[10px]"
          onClick={(e) => e.stopPropagation()}
        />
      )}
      <Button
        type="button"
        variant="secondary"
        size="sm"
        className="absolute top-4 right-4 rounded-full bg-white/15 text-white hover:bg-white/25"
        onClick={onClose}
      >
        <X className="size-3.5" /> 关闭
      </Button>
    </div>
  );
}
