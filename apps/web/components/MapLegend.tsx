'use client';

import { SegmentedControl } from '@/components/ui/segmented-control';
import type { BasemapMode, MapTheme } from '@/lib/atlas';

const BASEMAP_OPTIONS = [
  { value: 'atlas', label: 'Atlas' },
  { value: 'streets', label: 'Streets' },
] as const;

const THEME_OPTIONS = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
] as const;

interface MapLegendProps {
  basemapMode: BasemapMode;
  onBasemapModeChange: (mode: BasemapMode) => void;
  theme: MapTheme;
  onThemeChange: (theme: MapTheme) => void;
  streetsOffline?: boolean;
}

export default function MapLegend({
  basemapMode,
  onBasemapModeChange,
  theme,
  onThemeChange,
  streetsOffline = false,
}: MapLegendProps) {
  return (
    <aside
      aria-label="Map key and appearance"
      className="fixed left-4 bottom-4 z-10 flex flex-col gap-2 max-w-[calc(100vw-4.5rem)]"
    >
      {streetsOffline && (
        <p className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-[length:var(--text-sm)] text-[var(--text-muted)] shadow-[var(--shadow)] backdrop-blur-md">
          Street tiles are unavailable offline. Showing atlas vector layers.
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-2.5 py-2 shadow-[var(--shadow)] backdrop-blur-md">
        <div className="hidden sm:flex items-center gap-3 pr-2.5 border-r border-[var(--border)] text-[length:var(--text-sm)] text-[var(--text-muted)]">
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <i
              aria-hidden="true"
              className="h-2.5 w-2.5 rounded-[3px] border border-[var(--swatch-outline)] bg-[var(--swatch-unlit)]"
            />
            Unvisited
          </span>
          <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
            <i
              aria-hidden="true"
              className="h-2.5 w-2.5 rounded-[3px] bg-[var(--swatch-lit)]"
            />
            Visited
          </span>
        </div>

        <SegmentedControl
          ariaLabel="Basemap mode"
          value={basemapMode}
          options={BASEMAP_OPTIONS}
          onChange={onBasemapModeChange}
        />

        <SegmentedControl
          ariaLabel="Color theme"
          value={theme}
          options={THEME_OPTIONS}
          onChange={onThemeChange}
        />
      </div>
    </aside>
  );
}
