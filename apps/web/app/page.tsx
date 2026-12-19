'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import AddPlaceDialog from './components/AddPlaceDialog';
import PlaceDetailPanel from './components/PlaceDetailPanel';
import AssistantDrawer from '@/components/AssistantDrawer';
import MapLegend from '@/components/MapLegend';
import StatsPanel from '@/components/StatsPanel';
import { Button } from '@/components/ui/button';
import { Drawer } from '@/components/ui/drawer';
import { Input } from '@/components/ui/input';
import { useAtlasMap } from '@/hooks/useAtlasMap';
import {
  API_URL,
  BASEMAP_STORAGE_KEY,
  PLACE_STATUS_OPTIONS,
  STATS_STORAGE_KEY,
  THEME_STORAGE_KEY,
  getJson,
  getStatusColor,
  type BasemapMode,
  type MapContextMenuEvent,
  type MapCoords,
  type MapTheme,
  type Place,
  type PlaceStatus,
  type StatusBreakdown,
  type Summary,
  type TimelinePoint,
} from '@/lib/atlas';

interface PositionedContextMenu extends MapContextMenuEvent {
  menuLeft: number;
  menuTop: number;
}

const CONTEXT_MENU_WIDTH = 228;
const CONTEXT_MENU_HEIGHT = 96;
const CONTEXT_MENU_MARGIN = 12;

function subscribeStorage(onStoreChange: () => void): () => void {
  window.addEventListener('storage', onStoreChange);
  window.addEventListener('atlas-storage', onStoreChange);
  return () => {
    window.removeEventListener('storage', onStoreChange);
    window.removeEventListener('atlas-storage', onStoreChange);
  };
}

function setStoredPreference(key: string, value: string): void {
  localStorage.setItem(key, value);
  window.dispatchEvent(new Event('atlas-storage'));
}

function useStoredTheme(): [MapTheme, (next: MapTheme) => void] {
  const theme = useSyncExternalStore<MapTheme>(
    subscribeStorage,
    () => (localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light'),
    () => 'light',
  );
  const setTheme = useCallback((next: MapTheme) => {
    setStoredPreference(THEME_STORAGE_KEY, next);
  }, []);
  return [theme, setTheme];
}

function useStoredBasemap(): [BasemapMode, (next: BasemapMode) => void] {
  const basemap = useSyncExternalStore<BasemapMode>(
    subscribeStorage,
    () => (localStorage.getItem(BASEMAP_STORAGE_KEY) === 'streets' ? 'streets' : 'atlas'),
    () => 'atlas',
  );
  const setBasemap = useCallback((next: BasemapMode) => {
    setStoredPreference(BASEMAP_STORAGE_KEY, next);
  }, []);
  return [basemap, setBasemap];
}

function useStoredStatsOpen(): [boolean, (next: boolean) => void] {
  const open = useSyncExternalStore<boolean>(
    subscribeStorage,
    () => localStorage.getItem(STATS_STORAGE_KEY) === 'true',
    () => false,
  );
  const setOpen = useCallback((next: boolean) => {
    setStoredPreference(STATS_STORAGE_KEY, String(next));
  }, []);
  return [open, setOpen];
}

export default function Home() {
  const [theme, setTheme] = useStoredTheme();
  const [basemapMode, setBasemapMode] = useStoredBasemap();
  const [showStats, setShowStats] = useStoredStatsOpen();

  const [selectedPlace, setSelectedPlace] = useState<Place | null>(null);
  const [addingPlace, setAddingPlace] = useState(false);
  const [addPlaceCoords, setAddPlaceCoords] = useState<MapCoords | null>(null);
  const [contextMenu, setContextMenu] = useState<PositionedContextMenu | null>(null);
  const [showAssistant, setShowAssistant] = useState(false);
  const [showFilterBar, setShowFilterBar] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [filterStatuses, setFilterStatuses] = useState<PlaceStatus[]>([]);
  const [highlightedPlaceIds, setHighlightedPlaceIds] = useState<string[]>([]);
  const [highlightNonce, setHighlightNonce] = useState(0);

  const [summary, setSummary] = useState<Summary | null>(null);
  const [breakdown, setBreakdown] = useState<StatusBreakdown[]>([]);
  const [timeline, setTimeline] = useState<TimelinePoint[]>([]);
  const [statsLoading, setStatsLoading] = useState(false);
  const [statsLoadedOnce, setStatsLoadedOnce] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const handleSelectPlace = useCallback(
    (place: Place) => {
      setContextMenu(null);
      setShowStats(false);
      setShowAssistant(false);
      setError(null);
      setSelectedPlace(place);
    },
    [setShowStats],
  );

  const handleMapContextMenu = useCallback((event: MapContextMenuEvent | null) => {
    if (!event) {
      setContextMenu(null);
      return;
    }
    const maxLeft = Math.max(CONTEXT_MENU_MARGIN, window.innerWidth - CONTEXT_MENU_WIDTH - CONTEXT_MENU_MARGIN);
    const maxTop = Math.max(CONTEXT_MENU_MARGIN, window.innerHeight - CONTEXT_MENU_HEIGHT - CONTEXT_MENU_MARGIN);
    const menuLeft = Math.min(Math.max(CONTEXT_MENU_MARGIN, event.x + 10), maxLeft);
    const menuTop = Math.min(Math.max(CONTEXT_MENU_MARGIN, event.y + 10), maxTop);
    setContextMenu({ ...event, menuLeft, menuTop });
  }, []);

  useEffect(() => {
    if (!contextMenu) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setContextMenu(null);
      }
    };
    const handlePointerDown = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('[data-atlas-context-menu="true"]')) return;
      setContextMenu(null);
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('mousedown', handlePointerDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('mousedown', handlePointerDown);
    };
  }, [contextMenu]);

  const handleError = useCallback((message: string | null) => setError(message), []);

  const handleHighlightPlaces = useCallback((ids: string[]) => {
    setHighlightedPlaceIds(ids);
    setHighlightNonce((n) => n + 1);
  }, []);

  const {
    mapContainer,
    level,
    countryName,
    countryIso,
    provinceName,
    selectedProvince,
    loading,
    totalPlacesCount,
    visiblePlacesCount,
    streetsOffline,
    showWorld,
    showProvince,
    refreshData,
    focusPlace,
    resetStreetsError,
  } = useAtlasMap({
    onSelectPlace: handleSelectPlace,
    onMapContextMenu: handleMapContextMenu,
    onError: handleError,
    theme,
    basemapMode,
    filterStatuses,
    searchQuery,
    highlightedPlaceIds,
    highlightNonce,
  });

  const handleBasemapModeChange = useCallback(
    (nextMode: BasemapMode) => {
      resetStreetsError();
      setBasemapMode(nextMode);
    },
    [resetStreetsError, setBasemapMode],
  );

  const loadStats = useCallback(async () => {
    setStatsLoading(true);
    try {
      const [nextSummary, nextBreakdown, nextTimeline] = await Promise.all([
        getJson<Summary>(`${API_URL}/stats/summary`),
        getJson<StatusBreakdown[]>(`${API_URL}/stats/status-breakdown`),
        getJson<TimelinePoint[]>(`${API_URL}/stats/timeline`),
      ]);
      setSummary(nextSummary);
      setBreakdown(nextBreakdown);
      setTimeline(nextTimeline);
    } catch (statsError) {
      setError(statsError instanceof Error ? statsError.message : 'Statistics are unavailable.');
    } finally {
      setStatsLoading(false);
    }
  }, []);

  const toggleStats = useCallback(() => {
    const next = !showStats;
    setContextMenu(null);
    if (next) {
      setSelectedPlace(null);
      setShowAssistant(false);
    }
    setShowStats(next);
  }, [showStats, setShowStats]);

  const toggleAssistant = useCallback(() => {
    const next = !showAssistant;
    setContextMenu(null);
    if (next) {
      setSelectedPlace(null);
      setShowStats(false);
    }
    setShowAssistant(next);
  }, [showAssistant, setShowStats]);

  const openAddPlace = useCallback((coords: MapCoords | null = null) => {
    setContextMenu(null);
    setAddPlaceCoords(coords);
    setAddingPlace(true);
  }, []);

  useEffect(() => {
    if (!showStats) return;
    const controller = new AbortController();
    Promise.all([
      getJson<Summary>(`${API_URL}/stats/summary`, controller.signal),
      getJson<StatusBreakdown[]>(`${API_URL}/stats/status-breakdown`, controller.signal),
      getJson<TimelinePoint[]>(`${API_URL}/stats/timeline`, controller.signal),
    ])
      .then(([nextSummary, nextBreakdown, nextTimeline]) => {
        setSummary(nextSummary);
        setBreakdown(nextBreakdown);
        setTimeline(nextTimeline);
        setStatsLoadedOnce(true);
      })
      .catch((statsError) => {
        if (statsError instanceof DOMException && statsError.name === 'AbortError') return;
        setStatsLoadedOnce(true);
        setError(statsError instanceof Error ? statsError.message : 'Statistics are unavailable.');
      });
    return () => controller.abort();
  }, [showStats]);

  const syncAll = useCallback(async () => {
    await refreshData();
    if (showStats) {
      await loadStats();
    }
  }, [refreshData, showStats, loadStats]);

  const toggleFilterStatus = (status: PlaceStatus) => {
    setFilterStatuses((current) =>
      current.includes(status)
        ? current.filter((item) => item !== status)
        : [...current, status],
    );
  };

  const hasActiveFilter = searchQuery.trim().length > 0 || filterStatuses.length > 0;

  return (
    <main className="atlas-shell relative h-dvh w-screen overflow-hidden bg-[var(--bg)] text-[var(--text)]" data-theme={theme}>
      <div ref={mapContainer} id="map" className="h-full w-full" />

      {/* Top floating masthead bar */}
      <div className="pointer-events-none fixed top-4 left-4 right-4 z-10 flex flex-col items-start gap-2">
        <header className="pointer-events-auto w-full md:w-auto max-w-full rounded-xl border border-[var(--border)] bg-[var(--surface)] shadow-[var(--shadow)] backdrop-blur-md">
          <div className="flex items-center justify-between gap-3 px-3.5 py-2 md:px-4">
            <div className="flex min-w-0 items-center gap-3">
              <h1 className="shrink-0 font-[family-name:var(--font-display)] text-[1.3125rem] font-semibold leading-none tracking-[-0.025em] text-[var(--text)]">
                Life Atlas
              </h1>

              <span aria-hidden="true" className="hidden md:block h-4 w-px bg-[var(--border)]" />

              <nav aria-label="Map level" className="hidden md:flex min-w-0 items-center gap-1 text-[length:var(--text-sm)]">
                <button
                  type="button"
                  onClick={showWorld}
                  disabled={level === 'country'}
                  className="shrink-0 rounded-md px-1.5 py-1 text-[var(--accent)] cursor-pointer disabled:cursor-default disabled:text-[var(--text-muted)] disabled:font-medium hover:bg-[var(--surface-muted)] disabled:hover:bg-transparent transition-colors duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
                >
                  World
                </button>
                {(countryName || level !== 'country') && (
                  <>
                    <span className="text-[var(--text-muted)]">/</span>
                    <button
                      type="button"
                      onClick={showProvince}
                      disabled={level === 'province'}
                      className="max-w-[160px] truncate rounded-md px-1.5 py-1 text-[var(--accent)] cursor-pointer disabled:cursor-default disabled:text-[var(--text)] disabled:font-medium hover:bg-[var(--surface-muted)] disabled:hover:bg-transparent transition-colors duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)]"
                    >
                      {countryName || 'Region'}
                    </button>
                  </>
                )}
                {level === 'place' && provinceName && (
                  <>
                    <span className="text-[var(--text-muted)]">/</span>
                    <span className="max-w-[160px] truncate px-1 py-1 font-medium text-[var(--text)]">
                      {provinceName}
                    </span>
                  </>
                )}
              </nav>
            </div>

            <div className="flex shrink-0 items-center gap-1">
              <div className="hidden md:flex items-center gap-1 mr-1">
                <Button
                  variant={showFilterBar || hasActiveFilter ? 'navActive' : 'nav'}
                  size="sm"
                  onClick={() => setShowFilterBar((open) => !open)}
                  aria-expanded={showFilterBar || hasActiveFilter}
                  aria-controls="atlas-filter-bar"
                >
                  Search
                </Button>
                <Button
                  variant={showStats ? 'navActive' : 'nav'}
                  size="sm"
                  onClick={toggleStats}
                >
                  Stats
                </Button>
                <Button
                  variant={showAssistant ? 'navActive' : 'nav'}
                  size="sm"
                  onClick={toggleAssistant}
                >
                  Assistant
                </Button>
              </div>
              <Button size="sm" onClick={() => openAddPlace(null)}>
                Add place
              </Button>
            </div>
          </div>

          {/* Mobile compact secondary strip */}
          <div className="flex md:hidden items-center justify-between gap-2 border-t border-[var(--border)] px-3 py-1.5">
            <nav aria-label="Map level" className="flex min-w-0 items-center gap-1 text-[length:var(--text-sm)]">
              <button
                type="button"
                onClick={showWorld}
                disabled={level === 'country'}
                className="shrink-0 text-[var(--accent)] disabled:text-[var(--text-muted)] disabled:font-medium cursor-pointer disabled:cursor-default"
              >
                World
              </button>
              {countryName && (
                <>
                  <span className="text-[var(--text-muted)]">/</span>
                  <button
                    type="button"
                    onClick={showProvince}
                    disabled={level === 'province'}
                    className="truncate max-w-[96px] text-[var(--accent)] disabled:text-[var(--text)] disabled:font-medium cursor-pointer disabled:cursor-default"
                  >
                    {countryName}
                  </button>
                </>
              )}
            </nav>
            <div className="flex shrink-0 items-center gap-0.5">
              <Button
                variant={showFilterBar || hasActiveFilter ? 'navActive' : 'nav'}
                size="sm"
                className="px-2"
                onClick={() => setShowFilterBar((open) => !open)}
              >
                Search
              </Button>
              <Button
                variant={showStats ? 'navActive' : 'nav'}
                size="sm"
                className="px-2"
                onClick={toggleStats}
              >
                Stats
              </Button>
              <Button
                variant={showAssistant ? 'navActive' : 'nav'}
                size="sm"
                className="px-2"
                onClick={toggleAssistant}
              >
                Assistant
              </Button>
            </div>
          </div>
        </header>

        {/* Expandable Search + Status filter strip */}
        {(showFilterBar || hasActiveFilter) && (
          <section
            id="atlas-filter-bar"
            aria-label="Filter places"
            className="pointer-events-auto flex w-full md:w-auto max-w-[min(760px,calc(100vw-2rem))] flex-wrap items-center gap-2.5 rounded-xl border border-[var(--border)] bg-[var(--surface)] px-3 py-2 shadow-[var(--shadow)] backdrop-blur-md"
          >
            <Input
              type="search"
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
              placeholder="Filter by place, city, or country"
              aria-label="Search places"
              className="h-8 min-w-[200px] flex-1 bg-[var(--surface-solid)] text-[length:var(--text-sm)]"
            />
            <div
              role="group"
              aria-label="Filter by status"
              className="flex flex-wrap items-center rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-0.5"
            >
              {PLACE_STATUS_OPTIONS.map((option) => {
                const active = filterStatuses.includes(option.value);
                return (
                  <button
                    key={option.value}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleFilterStatus(option.value)}
                    className={`inline-flex h-7 items-center gap-1.5 rounded-[6px] px-2.5 text-[length:var(--text-sm)] font-medium cursor-pointer transition-[background-color,color] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] ${
                      active
                        ? 'bg-[var(--surface-solid)] text-[var(--text)] shadow-[0_1px_2px_rgba(27,40,50,0.12)]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    <i
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full shrink-0"
                      style={{ backgroundColor: getStatusColor(option.value, theme) }}
                    />
                    {option.label}
                  </button>
                );
              })}
            </div>
            <span className="tabular-nums text-[length:var(--text-sm)] text-[var(--text-muted)] whitespace-nowrap">
              {visiblePlacesCount} of {totalPlacesCount}
            </span>
            {hasActiveFilter && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  setSearchQuery('');
                  setFilterStatuses([]);
                }}
              >
                Clear
              </Button>
            )}
          </section>
        )}

        {/* Active AI highlight banner */}
        {highlightedPlaceIds.length > 0 && (
          <div className="pointer-events-auto flex items-center gap-3 rounded-xl border border-[var(--accent)] bg-[var(--surface-solid)] px-3.5 py-2 text-[length:var(--text-sm)] text-[var(--text)] shadow-[var(--shadow)]">
            <span className="tabular-nums">
              Highlighting {highlightedPlaceIds.length} place{highlightedPlaceIds.length === 1 ? '' : 's'}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[var(--accent)]"
              onClick={() => setHighlightedPlaceIds([])}
            >
              Clear
            </Button>
          </div>
        )}
      </div>

      {/* Loading & error status messages */}
      {(loading || error) && (
        <div className="fixed right-4 top-20 md:top-4 z-10 flex flex-col items-end gap-2 max-w-[min(360px,calc(100vw-2rem))]">
          {loading && (
            <p className="rounded-xl border border-[var(--border)] bg-[var(--surface-solid)] px-3.5 py-2 text-[length:var(--text-sm)] text-[var(--text-muted)] shadow-[var(--shadow)]">
              Loading atlas...
            </p>
          )}
          {error && (
            <div
              role="alert"
              className="flex items-center gap-3 rounded-xl border border-[var(--danger)] bg-[var(--surface-solid)] px-3.5 py-2 text-[length:var(--text-sm)] text-[var(--danger)] shadow-[var(--shadow)]"
            >
              <span>{error}</span>
              <Button
                variant="ghost"
                size="icon"
                className="h-6 w-6 text-[var(--danger)]"
                onClick={() => setError(null)}
                aria-label="Dismiss error"
              >
                <svg viewBox="0 0 16 16" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="1.6">
                  <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
                </svg>
              </Button>
            </div>
          )}
        </div>
      )}

      {/* Bottom-left key + segmented appearance controls */}
      <MapLegend
        basemapMode={basemapMode}
        onBasemapModeChange={handleBasemapModeChange}
        theme={theme}
        onThemeChange={setTheme}
        streetsOffline={streetsOffline}
      />

      {/* Place details slide-over drawer */}
      <Drawer
        open={Boolean(selectedPlace)}
        onClose={() => setSelectedPlace(null)}
        ariaLabel="Place details"
        size="md"
        backdrop="mobile"
      >
        {selectedPlace && (
          <PlaceDetailPanel
            key={selectedPlace.id}
            placeId={selectedPlace.id}
            theme={theme}
            onClose={() => setSelectedPlace(null)}
            onSelectNearby={(nearbyPlace) => {
              setSelectedPlace(nearbyPlace);
              focusPlace(nearbyPlace);
            }}
            onUpdated={() => {
              void syncAll();
            }}
            onDeleted={() => {
              const deletedId = selectedPlace.id;
              setSelectedPlace(null);
              setHighlightedPlaceIds((prev) => prev.filter((id) => id !== deletedId));
              void syncAll();
            }}
          />
        )}
      </Drawer>

      {/* Statistics slide-over drawer */}
      <StatsPanel
        open={showStats}
        onClose={() => setShowStats(false)}
        loading={statsLoading || (showStats && !statsLoadedOnce)}
        theme={theme}
        summary={summary}
        breakdown={breakdown}
        timeline={timeline}
      />

      {/* AI Assistant slide-over drawer */}
      <AssistantDrawer
        open={showAssistant}
        onClose={() => setShowAssistant(false)}
        countryIso={countryIso}
        provinceCode={selectedProvince?.provinceCode ?? ''}
        highlightedPlaceIds={highlightedPlaceIds}
        onHighlightPlaces={handleHighlightPlaces}
        onClearHighlights={() => setHighlightedPlaceIds([])}
        onMutated={() => syncAll()}
      />

      {/* Right-click map context menu */}
      {contextMenu && (
        <>
          <span
            aria-hidden="true"
            className="pointer-events-none fixed z-30 h-3 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[var(--surface-solid)] bg-[var(--accent)] shadow-[var(--shadow)]"
            style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }}
          />
          <div
            role="menu"
            aria-label="Map location actions"
            data-atlas-context-menu="true"
            onContextMenu={(event) => event.preventDefault()}
            className="fixed z-30 w-[228px] rounded-xl border border-[var(--border)] bg-[var(--surface-solid)] p-1.5 text-[var(--text)] shadow-[var(--shadow-lg)]"
            style={{ left: `${contextMenu.menuLeft}px`, top: `${contextMenu.menuTop}px` }}
          >
            <div className="px-2.5 py-1.5 text-[length:var(--text-sm)] tabular-nums text-[var(--text-muted)]">
              {contextMenu.latitude.toFixed(4)}, {contextMenu.longitude.toFixed(4)}
            </div>
            <button
              type="button"
              role="menuitem"
              onClick={() =>
                openAddPlace({
                  longitude: contextMenu.longitude,
                  latitude: contextMenu.latitude,
                })
              }
              className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[length:var(--text-sm)] font-medium text-[var(--text)] cursor-pointer transition-colors duration-[150ms] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
            >
              <svg
                viewBox="0 0 16 16"
                aria-hidden="true"
                className="h-3.5 w-3.5 shrink-0"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
              >
                <path d="M8 3v10M3 8h10" strokeLinecap="round" />
              </svg>
              Add place here
            </button>
          </div>
        </>
      )}

      {/* Add place modal */}
      {addingPlace && (
        <AddPlaceDialog
          initialSelection={selectedProvince}
          initialCoords={addPlaceCoords}
          onClose={() => {
            setAddingPlace(false);
            setAddPlaceCoords(null);
          }}
          onSaved={() => {
            setAddingPlace(false);
            setAddPlaceCoords(null);
            void syncAll();
          }}
        />
      )}
    </main>
  );
}
