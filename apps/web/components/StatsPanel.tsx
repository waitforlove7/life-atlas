'use client';

import { Button } from '@/components/ui/button';
import {
  PLACE_STATUS_LABELS,
  getStatusColor,
  type MapTheme,
  type PlaceStatus,
  type StatusBreakdown,
  type Summary,
  type TimelinePoint,
} from '@/lib/atlas';

interface StatsPanelProps {
  open: boolean;
  onClose: () => void;
  loading: boolean;
  error?: string | null;
  onRetry?: () => void;
  theme: MapTheme;
  summary: Summary | null;
  breakdown: StatusBreakdown[];
  timeline: TimelinePoint[];
}

export default function StatsPanel({
  open,
  onClose,
  loading,
  error = null,
  onRetry,
  theme,
  summary,
  breakdown,
  timeline,
}: StatsPanelProps) {
  const maxTimelineCount = Math.max(...timeline.map((point) => point.count), 1);
  const maxCumulative = Math.max(...timeline.map((point) => point.cumulative), 1);
  const chartWidth = Math.max(timeline.length * 44, 160);

  return (
    <section
      role="dialog"
      aria-label="Atlas statistics"
      aria-hidden={!open}
      inert={!open}
      className="flex flex-col max-h-[min(74vh,calc(100dvh-196px))] md:max-h-[min(74vh,calc(100dvh-156px))]"
    >
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--border)] px-5 py-3.5">
        <div>
          <h2 className="font-[family-name:var(--font-display)] text-[1.3125rem] font-semibold leading-tight tracking-[-0.02em] text-[var(--text)]">
            Statistics
          </h2>
          <p className="mt-0.5 text-[length:var(--text-sm)] text-[var(--text-muted)]">
            Coverage and visit history across your personal atlas.
          </p>
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close statistics">
          <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
          </svg>
        </Button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5">
        {loading && !summary ? (
          <p className="text-[length:var(--text-body)] text-[var(--text-muted)]">Loading statistics...</p>
        ) : error && !summary ? (
          <div className="space-y-3">
            <p role="alert" className="text-[length:var(--text-body)] text-[var(--danger)]">
              {error}
            </p>
            {onRetry && (
              <Button variant="secondary" size="sm" onClick={onRetry}>
                Retry
              </Button>
            )}
          </div>
        ) : summary ? (
          <div className="space-y-8">
            <section aria-label="Totals">
              <dl className="grid grid-cols-2 gap-y-5 sm:grid-cols-5 border-b border-[var(--border)] pb-6">
                {[
                  { label: 'Countries', value: summary.countries_visited },
                  { label: 'Provinces', value: summary.provinces_visited },
                  { label: 'Places', value: summary.places_total },
                  { label: 'Visits', value: summary.visits_total },
                  { label: 'Wishlist', value: summary.wishlist_count },
                ].map((metric, idx) => (
                  <div
                    key={metric.label}
                    className={
                      idx > 0
                        ? 'sm:border-l sm:border-[var(--border)] sm:pl-4'
                        : undefined
                    }
                  >
                    <dt className="text-[length:var(--text-sm)] text-[var(--text-muted)]">
                      {metric.label}
                    </dt>
                    <dd className="mt-1 tabular-nums font-[family-name:var(--font-display)] text-[1.75rem] font-semibold leading-none tracking-[-0.02em] text-[var(--text)]">
                      {metric.value}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>

            <section className="space-y-4">
              <h3 className="text-[length:var(--text-heading)] font-semibold text-[var(--text)]">
                Status breakdown
              </h3>
              <div className="space-y-3.5">
                {breakdown.map((item) => {
                  const color = getStatusColor(item.status, theme);
                  const label = PLACE_STATUS_LABELS[item.status as PlaceStatus] ?? item.status;
                  return (
                    <div
                      key={item.status}
                      className="grid grid-cols-[88px_1fr_44px] items-center gap-3"
                    >
                      <span className="inline-flex items-center gap-2 text-[length:var(--text-sm)] font-medium text-[var(--text)]">
                        <i
                          aria-hidden="true"
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: color }}
                        />
                        {label}
                      </span>
                      <div className="h-2 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                        <div
                          className="h-full rounded-full transition-[width] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
                          style={{
                            width: item.count > 0 ? `${item.percentage}%` : '0%',
                            backgroundColor: color,
                          }}
                        />
                      </div>
                      <span className="text-right tabular-nums text-[length:var(--text-sm)] font-medium text-[var(--text-muted)]">
                        {item.count}
                      </span>
                    </div>
                  );
                })}
              </div>
            </section>

            {timeline.length > 0 && (
              <section className="space-y-4 border-t border-[var(--border)] pt-6">
                <h3 className="text-[length:var(--text-heading)] font-semibold text-[var(--text)]">
                  Visit timeline
                </h3>
                <div className="overflow-x-auto pb-2">
                  <div className="flex items-end gap-2 h-36 min-w-fit">
                    {timeline.map((point) => (
                      <div
                        key={point.month}
                        className="flex flex-col items-center gap-2 h-full w-10 shrink-0"
                      >
                        <div className="flex flex-1 w-full items-end justify-center">
                          <div
                            className="w-5 rounded-t-[4px] bg-[var(--accent)] transition-[height] duration-[220ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
                            style={{
                              height:
                                point.count > 0
                                  ? `${(point.count / maxTimelineCount) * 100}%`
                                  : '0%',
                            }}
                            title={`${point.month}: ${point.count} visit(s)`}
                          />
                        </div>
                        <span className="tabular-nums text-[length:var(--text-sm)] text-[var(--text-muted)] whitespace-nowrap">
                          {point.month.slice(2)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="grid grid-cols-[88px_1fr] items-center gap-3 pt-2 border-t border-[var(--border)]">
                  <span className="text-[length:var(--text-sm)] text-[var(--text-muted)]">
                    Cumulative
                  </span>
                  <div className="h-16">
                    <svg
                      viewBox={`0 0 ${chartWidth} 100`}
                      preserveAspectRatio={timeline.length === 1 ? 'xMidYMid meet' : 'none'}
                      className="h-full w-full"
                      role="img"
                      aria-label="Cumulative visits trend"
                    >
                      {timeline.length === 1 ? (
                        <circle
                          cx={chartWidth / 2}
                          cy={100 - (timeline[0].cumulative / maxCumulative) * 85}
                          r={4.5}
                          fill="var(--accent)"
                        />
                      ) : (
                        <polyline
                          fill="none"
                          stroke="var(--accent)"
                          strokeWidth="2"
                          vectorEffect="non-scaling-stroke"
                          points={timeline
                            .map((point, index) => {
                              const x = (index / (timeline.length - 1)) * (chartWidth - 20) + 10;
                              const y = 100 - (point.cumulative / maxCumulative) * 85;
                              return `${x},${y}`;
                            })
                            .join(' ')}
                        />
                      )}
                    </svg>
                  </div>
                </div>
              </section>
            )}
          </div>
        ) : (
          <p className="text-[length:var(--text-body)] text-[var(--text-muted)]">
            No statistics are available yet. Add a place to begin building your atlas.
          </p>
        )}
      </div>
    </section>
  );
}
