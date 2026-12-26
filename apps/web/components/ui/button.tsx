import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';

import { cn } from '@/lib/utils';

export const buttonVariants = cva(
  [
    'inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg',
    'text-[length:var(--text-sm)] font-medium leading-none',
    'cursor-pointer select-none',
    'transition-[background-color,color,border-color,opacity,transform] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)]',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
    'disabled:pointer-events-none disabled:opacity-50',
  ],
  {
    variants: {
      variant: {
        primary:
          'bg-[var(--accent)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] border border-transparent',
        secondary:
          'bg-[var(--surface-muted)] text-[var(--text)] hover:bg-[var(--accent-soft)] border border-[var(--border)]',
        ghost:
          'bg-transparent text-[var(--text)] hover:bg-[var(--surface-muted)] border border-transparent',
        nav:
          'bg-transparent text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-[var(--surface-muted)] border border-transparent',
        navActive:
          'bg-[var(--accent-soft)] text-[var(--accent)] border border-transparent font-semibold',
        danger:
          'bg-[var(--danger)] text-[var(--danger-ink)] hover:opacity-90 border border-transparent',
        dangerGhost:
          'bg-[var(--danger-bg)] text-[var(--danger)] hover:opacity-90 border border-transparent',
        outline:
          'bg-transparent text-[var(--text)] hover:bg-[var(--surface-muted)] border border-[var(--border-input)]',
      },
      size: {
        sm: 'h-8 px-2.5',
        md: 'h-9 px-3.5',
        lg: 'h-10 px-4 text-[length:var(--text-body)]',
        icon: 'h-8 w-8 p-0',
      },
    },
    defaultVariants: {
      variant: 'primary',
      size: 'md',
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export function Button({
  className,
  variant,
  size,
  type = 'button',
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  );
}
