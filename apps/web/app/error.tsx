'use client';

import { Button } from '@/components/ui/button';

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main
      role="alert"
      className="flex min-h-screen flex-col items-center justify-center gap-4 bg-[var(--bg)] px-6 text-center text-[var(--text)]"
    >
      <h1 className="font-[family-name:var(--font-display)] text-[1.75rem] font-semibold tracking-[-0.02em]">
        Something went wrong
      </h1>
      <p className="max-w-[46ch] text-[length:var(--text-body)] text-[var(--text-muted)]">
        {error.message || 'An unexpected error occurred while rendering Life Atlas.'}
      </p>
      <Button onClick={reset}>Try again</Button>
    </main>
  );
}
