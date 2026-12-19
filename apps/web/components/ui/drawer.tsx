'use client';

import { useEffect, type ReactNode } from 'react';

import { cn } from '@/lib/utils';

interface DrawerProps {
  open: boolean;
  onClose: () => void;
  ariaLabel: string;
  size?: 'md' | 'lg';
  side?: 'right' | 'left';
  backdrop?: 'always' | 'mobile' | 'none';
  className?: string;
  children: ReactNode;
}

export function Drawer({
  open,
  onClose,
  ariaLabel,
  size = 'md',
  side = 'right',
  backdrop = 'always',
  className,
  children,
}: DrawerProps) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  const widthClass = size === 'lg' ? 'w-[min(560px,100vw)]' : 'w-[min(460px,100vw)]';
  const positionClass =
    side === 'right'
      ? 'right-0 border-l border-[var(--border)]'
      : 'left-0 border-r border-[var(--border)]';
  const closedTransform = side === 'right' ? 'translate-x-full' : '-translate-x-full';

  return (
    <>
      {backdrop !== 'none' && (
        <div
          aria-hidden="true"
          onClick={onClose}
          className={cn(
            'fixed inset-0 z-20 bg-[var(--backdrop)]',
            'transition-opacity duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]',
            backdrop === 'mobile' && 'md:hidden',
            open ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none',
          )}
        />
      )}
      <aside
        role="dialog"
        aria-modal={backdrop === 'always' && open ? true : undefined}
        aria-label={ariaLabel}
        aria-hidden={!open}
        inert={!open}
        className={cn(
          'fixed top-0 bottom-0 z-30 flex flex-col bg-[var(--surface-solid)] text-[var(--text)]',
          'transition-transform duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform',
          widthClass,
          positionClass,
          open
            ? 'translate-x-0 pointer-events-auto shadow-[var(--shadow-lg)]'
            : `${closedTransform} pointer-events-none shadow-none`,
          className,
        )}
      >
        {children}
      </aside>
    </>
  );
}
