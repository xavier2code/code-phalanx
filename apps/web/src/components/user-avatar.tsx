import { useEffect, useState } from "react";

import { cn } from "@/lib/utils";

const SIZES = {
  xs: "size-7 text-[11px]",
  sm: "size-8 text-xs",
  md: "size-10 text-sm",
  lg: "size-16 text-xl",
  xl: "size-24 text-3xl",
} as const;

function initialsOf(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length > 1) {
    return `${Array.from(parts[0]!)[0] ?? ""}${Array.from(parts[1]!)[0] ?? ""}`.toUpperCase();
  }
  return (Array.from(trimmed)[0] ?? "?").toUpperCase();
}

interface UserAvatarProps {
  name: string;
  image?: string | null;
  size?: keyof typeof SIZES;
  className?: string;
}

/** 用户头像：有图显示图片，无图或加载失败回退为昵称首字。纯装饰，姓名由相邻文本或 aria-label 提供。 */
export function UserAvatar({ name, image, size = "sm", className }: UserAvatarProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  useEffect(() => {
    setFailedSrc(null);
  }, [image]);

  const showImage = Boolean(image) && failedSrc !== image;

  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-primary/10 font-medium text-primary select-none",
        SIZES[size],
        className,
      )}
    >
      {showImage ? (
        <img
          src={image!}
          alt=""
          className="size-full object-cover"
          decoding="async"
          onError={() => setFailedSrc(image ?? null)}
        />
      ) : (
        <span className="leading-none">{initialsOf(name)}</span>
      )}
    </span>
  );
}
