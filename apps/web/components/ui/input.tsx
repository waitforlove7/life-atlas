import * as React from 'react';

import { cn } from '@/lib/utils';

const controlClasses = [
  'w-full rounded-lg border border-[var(--border-input)] bg-[var(--surface-muted)]',
  'text-[length:var(--text-body)] text-[var(--text)] placeholder:text-[var(--text-muted)]',
  'transition-[border-color,background-color,box-shadow] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)]',
  'focus-visible:outline-none focus-visible:border-[var(--accent)] focus-visible:ring-2 focus-visible:ring-[var(--accent-soft)]',
  'disabled:cursor-not-allowed disabled:opacity-55',
];

export function FieldLabel({
  className,
  children,
  ...props
}: React.ComponentProps<'label'>) {
  return (
    <label
      className={cn(
        'grid gap-1.5 text-[length:var(--text-sm)] font-medium text-[var(--text-muted)]',
        className,
      )}
      {...props}
    >
      {children}
    </label>
  );
}

export function Input({
  className,
  ...props
}: React.ComponentProps<'input'>) {
  return (
    <input
      className={cn(
        controlClasses,
        'h-9 px-3',
        'file:mr-2.5 file:border-0 file:bg-transparent file:text-[length:var(--text-sm)] file:font-medium file:text-[var(--accent)] file:cursor-pointer',
        className,
      )}
      {...props}
    />
  );
}

export function Select({
  className,
  children,
  ...props
}: React.ComponentProps<'select'>) {
  return (
    <select
      className={cn(controlClasses, 'h-9 px-2.5 pr-7', className)}
      {...props}
    >
      {children}
    </select>
  );
}

export function Textarea({
  className,
  ...props
}: React.ComponentProps<'textarea'>) {
  return (
    <textarea
      className={cn(controlClasses, 'px-3 py-2 resize-y leading-relaxed', className)}
      {...props}
    />
  );
}
