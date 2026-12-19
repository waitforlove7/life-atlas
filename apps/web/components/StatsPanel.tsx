'use client';

import {
  STATUS_COLORS,
  type PlaceStatus,
  type StatusBreakdown,
  type Summary,
  type TimelinePoint,
} from '../lib/atlas';

interface StatsPanelProps {
  open: boolean;
  loading: boolean;
  summary: Summary | null;
  breakdown: StatusBreakdown[];
  timeline: TimelinePoint[];
}

export default function StatsPanel({ open, loading, summary, breakdown, timeline }: StatsPanelProps) {
  const maxTimelineCount = Math.max(...timeline.map((point) => point.count), 1);
  const maxCumulative = Math.max(...timeline.map((point) => point.cumulative), 1);
  const chartWidth = Math.max(timeline.length * 40, 120);

  return (
    <aside className={'stats-content' + (open ? ' stats-content-open' : '')} aria-label="Statistics">
      {loading ? (
        <p className="stats-content-loading">Loading stats...</p>
      ) : summary ? (
        <>
          <section className="stats-summary">
            <div className="stat-card">
              <span className="stat-value">{summary.countries_visited}</span>
              <span className="stat-label">Countries</span>
            </div>
            <div className="stat-card">
              <span className="stat-value">{summary.provinces_visited}</span>
              <span className="stat-label">Provinces</span>
            </div>
            <div className="stat-card">
              <span className="stat-value">{summary.places_total}</span>
              <span className="stat-label">Places</span>
            </div>
            <div className="stat-card">
              <span className="stat-value">{summary.visits_total}</span>
              <span className="stat-label">Visits</span>
            </div>
            <div className="stat-card">
              <span className="stat-value">{summary.wishlist_count}</span>
              <span className="stat-label">Wishlist</span>
            </div>
          </section>

          <section className="stats-section">
            <h2>Status breakdown</h2>
            <div className="status-bars">
              {breakdown.map((item) => (
                <div key={item.status} className="status-bar-row">
                  <span
                    className="status-bar-label"
                    style={{ color: STATUS_COLORS[item.status as PlaceStatus] ?? '#64748b' }}
                  >
                    {item.status}
                  </span>
                  <div className="status-bar-track">
                    <div
                      className="status-bar-fill"
                      style={{
                        width: item.count > 0 ? `${item.percentage}%` : '0%',
                        backgroundColor: STATUS_COLORS[item.status as PlaceStatus] ?? '#64748b',
                      }}
                    />
                  </div>
                  <span className="status-bar-count">{item.count}</span>
                </div>
              ))}
            </div>
          </section>

          {timeline.length > 0 && (
            <section className="stats-section">
              <h2>Timeline</h2>
              <div className="timeline-chart">
                <div className="timeline-bars">
                  {timeline.map((point) => (
                    <div key={point.month} className="timeline-column">
                      <div className="timeline-bar-wrapper">
                        <div
                          className="timeline-bar"
                          style={{
                            height: point.count > 0 ? `${(point.count / maxTimelineCount) * 100}%` : '0%',
                          }}
                          title={`${point.month}: ${point.count} visit(s)`}
                        />
                      </div>
                      <span className="timeline-label">{point.month}</span>
                    </div>
                  ))}
                </div>
                <div className="timeline-cumulative">
                  <span className="timeline-cumulative-label">Cumulative</span>
                  <div className="timeline-cumulative-track">
                    <svg viewBox={`0 0 ${chartWidth} 100`} preserveAspectRatio="none" role="img" aria-label="Cumulative visits trend">
                      {timeline.length === 1 ? (
                        <circle
                          cx={chartWidth / 2}
                          cy={100 - (timeline[0].cumulative / maxCumulative) * 85}
                          r={4}
                          fill="#2563eb"
                        />
                      ) : (
                        <polyline
                          fill="none"
                          stroke="#2563eb"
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
              </div>
            </section>
          )}
        </>
      ) : null}
    </aside>
  );
}
