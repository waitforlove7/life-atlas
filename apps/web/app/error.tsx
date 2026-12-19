'use client';

export default function ErrorBoundary({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main className="error-boundary" role="alert">
      <h1>Something went wrong</h1>
      <p>{error.message || 'An unexpected error occurred while rendering Life Atlas.'}</p>
      <button type="button" onClick={reset}>
        Try again
      </button>
    </main>
  );
}
