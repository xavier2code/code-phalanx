import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { Button as AnimateUiButton } from '@animate-ui/react/primitives/buttons/button'
import { cn } from '@/lib/utils'

// Animate UI 的 MotionProps 与 React 原生动画事件类型有少量冲突；运行时 API 相同，
// 在组件边界收窄一次，调用方仍使用普通 button 属性。
const MotionButton = AnimateUiButton as unknown as React.ComponentType<React.ComponentProps<'button'> & { asChild?: boolean }>

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-[color,background-color,border-color,transform] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        destructive:
          'bg-destructive text-destructive-foreground hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40',
        outline:
          'border border-border/50 bg-background shadow-xs hover:bg-accent hover:text-accent-foreground dark:border-border/70 dark:bg-input/60 dark:hover:bg-input/90',
        secondary:
          'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        ghost:
          'hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4 py-2 has-[svg]:px-3',
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: 'h-8 gap-1.5 rounded-md px-3 has-[svg]:px-2.5',
        lg: 'h-10 rounded-md px-6 has-[svg]:px-4',
        icon: 'size-9',
        'icon-xs': "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3",
        'icon-sm': 'size-8',
        'icon-lg': 'size-10',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  rolling = false,
  children,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /** 悬停时文案上下滚动换字：仅主操作（普通 button）使用的展示型微交互 */
    rolling?: boolean
  }) {
  const roll = rolling && !asChild

  return (
    <MotionButton
      asChild={asChild}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      className={cn(buttonVariants({ variant, size, className }), roll && 'group/roll')}
      {...props}
    >
      {roll ? (
        <span className="relative flex items-center justify-center overflow-hidden">
          <span className="flex items-center justify-center gap-2 motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-editorial motion-safe:group-hover/roll:-translate-y-full">
            {children}
          </span>
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 flex translate-y-full items-center justify-center gap-2 motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-editorial motion-safe:group-hover/roll:translate-y-0"
          >
            {children}
          </span>
        </span>
      ) : (
        children
      )}
    </MotionButton>
  )
}

export { Button, buttonVariants }
