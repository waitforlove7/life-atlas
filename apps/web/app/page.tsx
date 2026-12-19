'use client';

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';

import AddPlaceDialog from './components/AddPlaceDialog';
import PlaceDetailPanel from './components/PlaceDetailPanel';
import MapLegend from '../components/MapLegend';
import StatsPanel from '../components/StatsPanel';
import { useAtlasMap } from '../hooks/useAtlasMap';
import {
  API_URL,
  STATS_STORAGE_KEY,
  THEME_STORAGE_KEY,
  getJson,
  type MapTheme,
  type Place,
  type StatusBreakdown,
  type Summary,
  type TimelinePoint,
} from '../lib/atlas';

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

function useStoredTheme(): [MapTheme, () => void] {
  const theme = useSyncExternalStore<MapTheme>(
    subscribeStorage,
    () => (localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light'),
    () => 'light',
  );
  const toggleTheme = useCallback(() => {
    setStoredPreference(THEME_STORAGE_KEY, theme === 'light' ? 'dark' : 'light');
  }, [theme]);
  return [theme, toggleTheme];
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
  const [selectedPlace, setSelectedPlace] = useState<Place | null>(null);
  const [addingPlace, setAddingPlace] = useState(false);
  const [theme, toggleTheme] = useStoredTheme();
  const [showStats, setShowStats] = useStoredStatsOpen();
  const [summary, setSummary] = useState<Summary | null>(null);
  const [breakdown, setBreakdown] = useState<StatusBreakdown[]>([]);
  const [timeline, setTimeline] = useState<TimelinePoint[]>([]);
  const [statsLoading, setStatsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSelectPlace = useCallback(
    (place: Place) => {
      setShowStats(false);
      setError(null);
      setSelectedPlace(place);
    },
    [setShowStats],
  );
  const handleError = useCallback((message: string) => setError(message), []);

  const {
    mapContainer,
    level,
    countryName,
    provinceName,
    selectedProvince,
    loading,
    showWorld,
    showProvince,
    refreshData,
  } = useAtlasMap({ onSelectPlace: handleSelectPlace, onError: handleError, theme });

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
    setSelectedPlace(null);
    setShowStats(next);
  }, [showStats, setShowStats]);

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
      })
      .catch((statsError) => {
        if (statsError instanceof DOMException && statsError.name === 'AbortError') return;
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

  return (
    <main className="atlas-shell" data-theme={theme}>
      <div ref={mapContainer} id="map" />

      <div className="atlas-panel">
        <header className="atlas-header-row">
          <div>
            <h1>Life Atlas</h1>
          </div>
          <nav aria-label="Map level">
            <button type="button" onClick={showWorld} disabled={level === 'country'}>
              Countries
            </button>
            <span>/</span>
            <button
              type="button"
              onClick={showProvince}
              disabled={level === 'country' || level === 'province'}
            >
              {countryName || 'Provinces'}
            </button>
            {level === 'place' && (
              <>
                <span>/</span>
                <strong>{provinceName}</strong>
              </>
            )}
          </nav>
          <button type="button" className={showStats ? 'nav-active' : 'nav-action'} onClick={toggleStats}>
            Stats
          </button>
          <button type="button" className="add-place-button" onClick={() => setAddingPlace(true)}>
            + Add Place
          </button>
          <button type="button" onClick={toggleTheme} title="Toggle dark map style">
            {theme === 'dark' ? 'Light' : 'Dark'}
          </button>
        </header>
        <StatsPanel
          open={showStats}
          loading={statsLoading}
          summary={summary}
          breakdown={breakdown}
          timeline={timeline}
        />
      </div>

      <aside
        className={'detail-content' + (selectedPlace ? ' detail-content-open' : '')}
        aria-label="Place details"
      >
        {selectedPlace && (
          <PlaceDetailPanel
            key={selectedPlace.id}
            placeId={selectedPlace.id}
            onClose={() => setSelectedPlace(null)}
            onUpdated={() => {
              void syncAll();
            }}
            onDeleted={() => {
              setSelectedPlace(null);
              void syncAll();
            }}
          />
        )}
      </aside>

      <MapLegend />

      {loading && <div className="map-message">Loading Atlas...</div>}
      {error && (
        <div className="map-message error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="message-dismiss"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
          >
            x
          </button>
        </div>
      )}

      {addingPlace && (
        <AddPlaceDialog
          initialSelection={selectedProvince}
          onClose={() => setAddingPlace(false)}
          onSaved={() => {
            setAddingPlace(false);
            void syncAll();
          }}
        />
      )}
    </main>
  );
}
