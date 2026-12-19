'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';

import {
  API_URL,
  MAP_THEMES,
  PLACE_STATUS_LABELS,
  getJson,
  getStatusColor,
  type BasemapMode,
  type CountryStat,
  type MapContextMenuEvent,
  type MapTheme,
  type Place,
  type PlaceStatus,
  type ProvinceStat,
  type SelectedProvince,
  type ViewLevel,
} from '../lib/atlas';

interface UseAtlasMapOptions {
  onSelectPlace: (place: Place) => void;
  onMapContextMenu?: (event: MapContextMenuEvent | null) => void;
  onError: (message: string | null) => void;
  theme: MapTheme;
  basemapMode: BasemapMode;
  filterStatuses: PlaceStatus[];
  searchQuery: string;
  highlightedPlaceIds: string[];
  highlightNonce?: number;
}

function buildGraticule(): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  const features: GeoJSON.Feature<GeoJSON.LineString>[] = [];

  for (let lng = -180; lng <= 180; lng += 30) {
    const coordinates: [number, number][] = [];
    for (let lat = -84; lat <= 84; lat += 4) {
      coordinates.push([lng, lat]);
    }
    features.push({
      type: 'Feature',
      properties: { kind: lng === 0 ? 'prime' : 'line' },
      geometry: { type: 'LineString', coordinates },
    });
  }

  for (let lat = -60; lat <= 60; lat += 30) {
    const coordinates: [number, number][] = [];
    for (let lng = -180; lng <= 180; lng += 4) {
      coordinates.push([lng, lat]);
    }
    features.push({
      type: 'Feature',
      properties: { kind: lat === 0 ? 'equator' : 'line' },
      geometry: { type: 'LineString', coordinates },
    });
  }

  return { type: 'FeatureCollection', features };
}

function filterPlaces(
  places: Place[],
  statuses: PlaceStatus[],
  query: string,
): Place[] {
  const statusSet = statuses.length > 0 ? new Set(statuses) : null;
  const trimmed = query.trim().toLowerCase();
  if (!statusSet && !trimmed) return places;

  return places.filter((place) => {
    if (statusSet && !statusSet.has(place.status)) return false;
    if (!trimmed) return true;
    return (
      place.name.toLowerCase().includes(trimmed) ||
      place.country.toLowerCase().includes(trimmed) ||
      place.province.toLowerCase().includes(trimmed)
    );
  });
}

function toPlacesFeatureCollection(
  places: Place[],
  theme: MapTheme,
): GeoJSON.FeatureCollection<GeoJSON.Point> {
  return {
    type: 'FeatureCollection',
    features: places.map((place) => ({
      type: 'Feature',
      properties: {
        id: place.id,
        name: place.name,
        status: place.status,
        country: place.country,
        country_iso: place.country_iso,
        province: place.province,
        province_code: place.province_code,
        longitude: place.longitude,
        latitude: place.latitude,
        color: getStatusColor(place.status, theme),
      },
      geometry: {
        type: 'Point',
        coordinates: [place.longitude, place.latitude],
      },
    })),
  };
}

function boundsFor(features: GeoJSON.Feature[]): maplibregl.LngLatBounds {
  const coords: [number, number][] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node) && typeof node[0] === 'number' && typeof node[1] === 'number') {
      coords.push([node[0], node[1]]);
    } else if (Array.isArray(node)) {
      node.forEach(visit);
    }
  };
  features.forEach((feature) => {
    if (feature.geometry && 'coordinates' in feature.geometry) {
      visit(feature.geometry.coordinates);
    }
  });
  return boundsForCoords(coords);
}

function boundsForCoords(coords: [number, number][]): maplibregl.LngLatBounds {
  const bounds = new maplibregl.LngLatBounds();
  if (coords.length === 0) return bounds;

  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const [lng] of coords) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  // Handle features spanning the 180° antimeridian (e.g., Russia, Fiji, Alaska).
  const crossesAntimeridian = maxLng - minLng > 180;
  for (const [lng, lat] of coords) {
    bounds.extend([crossesAntimeridian && lng < 0 ? lng + 360 : lng, lat]);
  }
  return bounds;
}

function buildTooltipNode(place: Place, theme: MapTheme): HTMLDivElement {
  const root = document.createElement('div');

  const title = document.createElement('div');
  title.className = 'atlas-tooltip-title';
  title.textContent = place.name;
  root.appendChild(title);

  const regionText = [place.province, place.country].filter(Boolean).join(', ');
  if (regionText) {
    const region = document.createElement('div');
    region.className = 'atlas-tooltip-region';
    region.textContent = regionText;
    root.appendChild(region);
  }

  const statusRow = document.createElement('div');
  statusRow.className = 'atlas-tooltip-status';

  const dot = document.createElement('span');
  dot.className = 'atlas-tooltip-dot';
  dot.style.backgroundColor = getStatusColor(place.status, theme);
  statusRow.appendChild(dot);

  const statusLabel = document.createElement('span');
  statusLabel.textContent = PLACE_STATUS_LABELS[place.status] ?? place.status;
  statusRow.appendChild(statusLabel);

  root.appendChild(statusRow);
  return root;
}

const GRATICULE_DATA = buildGraticule();

/**
 * Owns the MapLibre instance, offline-first Editorial Atlas vector layers,
 * graticule, optional Carto street overlay, WebGL clustering, hover tooltip,
 * filtering, AI highlights, and country -> province -> place drill-down.
 */
export function useAtlasMap({
  onSelectPlace,
  onMapContextMenu,
  onError,
  theme,
  basemapMode,
  filterStatuses,
  searchQuery,
  highlightedPlaceIds,
  highlightNonce = 0,
}: UseAtlasMapOptions) {
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const loadedRef = useRef(false);

  const themeRef = useRef<MapTheme>(theme);
  const basemapModeRef = useRef<BasemapMode>(basemapMode);
  const filterStatusesRef = useRef<PlaceStatus[]>(filterStatuses);
  const searchQueryRef = useRef<string>(searchQuery);
  const highlightedIdsRef = useRef<string[]>(highlightedPlaceIds);
  const lastHighlightKeyRef = useRef<string>('');
  const streetsFailedRef = useRef<Record<MapTheme, boolean>>({ light: false, dark: false });

  const placesRef = useRef<Place[]>([]);
  const placesByIdRef = useRef<Map<string, Place>>(new Map());
  const visitedCountriesRef = useRef<string[]>([]);
  const visitedProvincesRef = useRef<Set<string>>(new Set());
  const admin1CacheRef = useRef<Map<string, GeoJSON.FeatureCollection>>(new Map());
  const countrySeqRef = useRef(0);
  const showWorldRef = useRef<() => void>(() => undefined);
  const showProvinceRef = useRef<() => void>(() => undefined);
  const selectedCountryIsoRef = useRef('');
  const selectedCountryNameRef = useRef('');
  const onSelectPlaceRef = useRef(onSelectPlace);
  const onMapContextMenuRef = useRef(onMapContextMenu);
  const onErrorRef = useRef(onError);

  const [level, setLevel] = useState<ViewLevel>('country');
  const [countryName, setCountryName] = useState('');
  const [countryIso, setCountryIso] = useState('');
  const [provinceName, setProvinceName] = useState('');
  const [selectedProvince, setSelectedProvince] = useState<SelectedProvince | null>(null);
  const [loading, setLoading] = useState(true);
  const [totalPlacesCount, setTotalPlacesCount] = useState(0);
  const [visiblePlacesCount, setVisiblePlacesCount] = useState(0);
  const [streetsFailedMap, setStreetsFailedMap] = useState<Record<MapTheme, boolean>>({
    light: false,
    dark: false,
  });
  const streetsOffline = basemapMode === 'streets' && streetsFailedMap[theme];

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  useEffect(() => {
    basemapModeRef.current = basemapMode;
  }, [basemapMode]);

  useEffect(() => {
    filterStatusesRef.current = filterStatuses;
  }, [filterStatuses]);

  useEffect(() => {
    searchQueryRef.current = searchQuery;
  }, [searchQuery]);

  useEffect(() => {
    highlightedIdsRef.current = highlightedPlaceIds;
  }, [highlightedPlaceIds]);

  useEffect(() => {
    onSelectPlaceRef.current = onSelectPlace;
  }, [onSelectPlace]);

  useEffect(() => {
    onMapContextMenuRef.current = onMapContextMenu;
  }, [onMapContextMenu]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const ensureStreetLayer = useCallback((instance: maplibregl.Map, targetTheme: MapTheme) => {
    const sourceId = `streets-${targetTheme}`;
    const layerId = `streets-layer-${targetTheme}`;
    if (!instance.getSource(sourceId)) {
      instance.addSource(sourceId, {
        type: 'raster',
        tiles: [MAP_THEMES[targetTheme].streetTiles],
        tileSize: 256,
        attribution: 'CARTO',
      });
    }
    if (!instance.getLayer(layerId)) {
      const beforeLayer = instance.getLayer('graticule') ? 'graticule' : undefined;
      instance.addLayer(
        {
          id: layerId,
          type: 'raster',
          source: sourceId,
          layout: { visibility: 'none' },
          paint: { 'raster-opacity': 0.94 },
        } as maplibregl.LayerSpecification,
        beforeLayer,
      );
    }
  }, []);

  const applyVisualState = useCallback(
    (instance: maplibregl.Map) => {
      const currentTheme = themeRef.current;
      const colors = MAP_THEMES[currentTheme];
      const wantsStreets =
        basemapModeRef.current === 'streets' && !streetsFailedRef.current[currentTheme];

      if (basemapModeRef.current === 'streets') {
        ensureStreetLayer(instance, currentTheme);
      }

      if (instance.getLayer('streets-layer-light')) {
        instance.setLayoutProperty(
          'streets-layer-light',
          'visibility',
          wantsStreets && currentTheme === 'light' ? 'visible' : 'none',
        );
      }
      if (instance.getLayer('streets-layer-dark')) {
        instance.setLayoutProperty(
          'streets-layer-dark',
          'visibility',
          wantsStreets && currentTheme === 'dark' ? 'visible' : 'none',
        );
      }

      if (instance.getLayer('background')) {
        instance.setPaintProperty('background', 'background-color', colors.background);
      }
      if (instance.getLayer('graticule')) {
        instance.setLayoutProperty('graticule', 'visibility', wantsStreets ? 'none' : 'visible');
        instance.setPaintProperty('graticule', 'line-color', [
          'case',
          ['==', ['get', 'kind'], 'equator'],
          colors.graticuleEquator,
          colors.graticule,
        ]);
      }

      if (instance.getLayer('countries-fill')) {
        instance.setPaintProperty('countries-fill', 'fill-color', [
          'case',
          ['in', ['get', 'iso_code'], ['literal', visitedCountriesRef.current]],
          colors.lit,
          colors.unlit,
        ]);
        instance.setPaintProperty(
          'countries-fill',
          'fill-opacity',
          wantsStreets
            ? ['case', ['in', ['get', 'iso_code'], ['literal', visitedCountriesRef.current]], 0.24, 0.04]
            : 0.94,
        );
      }
      if (instance.getLayer('countries-outline')) {
        instance.setPaintProperty('countries-outline', 'line-color', colors.outline);
        instance.setPaintProperty('countries-outline', 'line-opacity', wantsStreets ? 0.65 : 1);
      }

      if (instance.getLayer('provinces-fill')) {
        instance.setPaintProperty('provinces-fill', 'fill-color', [
          'case',
          ['boolean', ['get', 'visited'], false],
          colors.lit,
          colors.unlit,
        ]);
        instance.setPaintProperty(
          'provinces-fill',
          'fill-opacity',
          wantsStreets ? ['case', ['boolean', ['get', 'visited'], false], 0.26, 0.05] : 0.92,
        );
      }
      if (instance.getLayer('provinces-outline')) {
        instance.setPaintProperty('provinces-outline', 'line-color', colors.outline);
      }

      const hasHighlights = highlightedIdsRef.current.length > 0;
      if (instance.getLayer('clusters')) {
        instance.setLayoutProperty('clusters', 'visibility', hasHighlights ? 'none' : 'visible');
        instance.setPaintProperty('clusters', 'circle-color', [
          'step',
          ['get', 'point_count'],
          colors.clusterSmall,
          10,
          colors.clusterMedium,
          30,
          colors.clusterLarge,
        ]);
        instance.setPaintProperty('clusters', 'circle-stroke-color', colors.pinStroke);
        instance.setPaintProperty('clusters', 'circle-opacity', hasHighlights ? 0 : 0.96);
        instance.setPaintProperty('clusters', 'circle-stroke-opacity', hasHighlights ? 0 : 1);
      }
      if (instance.getLayer('cluster-count')) {
        instance.setLayoutProperty('cluster-count', 'visibility', hasHighlights ? 'none' : 'visible');
        instance.setPaintProperty('cluster-count', 'text-color', colors.clusterText);
        instance.setPaintProperty('cluster-count', 'text-opacity', hasHighlights ? 0 : 1);
      }
      if (instance.getLayer('place-points')) {
        instance.setPaintProperty('place-points', 'circle-stroke-color', colors.pinStroke);
        instance.setPaintProperty('place-points', 'circle-opacity', hasHighlights ? 0.28 : 1);
        instance.setPaintProperty('place-points', 'circle-stroke-opacity', hasHighlights ? 0.35 : 1);
      }
      if (instance.getLayer('highlight-halo')) {
        instance.setPaintProperty('highlight-halo', 'circle-color', colors.accent);
        instance.setPaintProperty('highlight-halo', 'circle-stroke-color', colors.accent);
      }
      if (instance.getLayer('highlight-points')) {
        instance.setPaintProperty('highlight-points', 'circle-stroke-color', colors.pinStroke);
      }
    },
    [ensureStreetLayer],
  );

  const syncPlaceSources = useCallback((instance: maplibregl.Map) => {
    const currentTheme = themeRef.current;
    const filtered = filterPlaces(placesRef.current, filterStatusesRef.current, searchQueryRef.current);
    setTotalPlacesCount(placesRef.current.length);
    setVisiblePlacesCount(filtered.length);

    const placesSource = instance.getSource('places') as maplibregl.GeoJSONSource | undefined;
    if (placesSource) {
      placesSource.setData(toPlacesFeatureCollection(filtered, currentTheme));
    }

    const highlightSource = instance.getSource('highlighted-places') as
      | maplibregl.GeoJSONSource
      | undefined;
    if (highlightSource) {
      const highlightIdSet = new Set(highlightedIdsRef.current);
      const highlighted =
        highlightIdSet.size > 0
          ? placesRef.current.filter((place) => highlightIdSet.has(place.id))
          : [];
      highlightSource.setData(toPlacesFeatureCollection(highlighted, currentTheme));
    }
  }, []);

  const syncMapSources = useCallback(
    (instance: maplibregl.Map) => {
      syncPlaceSources(instance);
      const iso = selectedCountryIsoRef.current;
      const provinceSource = instance.getSource('provinces') as maplibregl.GeoJSONSource | undefined;
      const cached = iso ? admin1CacheRef.current.get(iso) : undefined;
      if (provinceSource && cached) {
        const updated: GeoJSON.FeatureCollection = {
          ...cached,
          features: cached.features.map((feature) => ({
            ...feature,
            properties: {
              ...feature.properties,
              visited: visitedProvincesRef.current.has(
                `${iso}:${String(feature.properties?.code || '')}`,
              ),
            },
          })),
        };
        provinceSource.setData(updated);
      }
      applyVisualState(instance);
    },
    [applyVisualState, syncPlaceSources],
  );

  const fetchAtlasData = useCallback(async (signal?: AbortSignal): Promise<boolean> => {
    try {
      const [places, countryStats, provinceStats] = await Promise.all([
        getJson<Place[]>(`${API_URL}/places?limit=2000`, signal),
        getJson<CountryStat[]>(`${API_URL}/stats/countries?visited_only=true`, signal),
        getJson<ProvinceStat[]>(`${API_URL}/stats/provinces?visited_only=true`, signal),
      ]);
      placesRef.current = places;
      placesByIdRef.current = new Map(places.map((p) => [p.id, p]));
      visitedCountriesRef.current = countryStats
        .filter((item) => item.visited)
        .map((item) => item.iso_code);
      visitedProvincesRef.current = new Set(
        provinceStats
          .filter((item) => item.visited)
          .map((item) => `${item.country_iso}:${item.code}`),
      );
      setTotalPlacesCount(places.length);
      onErrorRef.current(null);
      return true;
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return false;
      onErrorRef.current('Personal data is unavailable. The map is shown in offline mode.');
      return false;
    }
  }, []);

  const refreshData = useCallback(async () => {
    const ok = await fetchAtlasData();
    if (ok && map.current && loadedRef.current) {
      syncMapSources(map.current);
    }
  }, [fetchAtlasData, syncMapSources]);

  const resetStreetsError = useCallback(() => {
    streetsFailedRef.current = { light: false, dark: false };
    setStreetsFailedMap({ light: false, dark: false });
  }, []);

  const focusPlace = useCallback((place: Place) => {
    const instance = map.current;
    if (!instance || !loadedRef.current) return;
    instance.flyTo({
      center: [place.longitude, place.latitude],
      zoom: Math.max(instance.getZoom(), 6),
      duration: 650,
    });
  }, []);

  useEffect(() => {
    const container = mapContainer.current;
    if (!container || map.current) return;
    let disposed = false;
    const abortController = new AbortController();
    const admin1Cache = admin1CacheRef.current;
    let rightDownPoint: { x: number; y: number } | null = null;
    const handlePointerDown = (event: MouseEvent) => {
      if (event.button === 2) {
        rightDownPoint = { x: event.clientX, y: event.clientY };
      }
    };
    container.addEventListener('mousedown', handlePointerDown);

    async function initialize() {
      await fetchAtlasData(abortController.signal);
      if (disposed || !container) return;

      const initialColors = MAP_THEMES[themeRef.current];
      const instance = new maplibregl.Map({
        container,
        style: {
          version: 8,
          sources: {},
          layers: [
            {
              id: 'background',
              type: 'background',
              paint: { 'background-color': initialColors.background },
            },
          ],
        } as maplibregl.StyleSpecification,
        center: [16, 20],
        zoom: 1.55,
        attributionControl: false,
      });
      map.current = instance;
      instance.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

      const popup = new maplibregl.Popup({
        closeButton: false,
        closeOnClick: false,
        offset: 14,
        className: 'atlas-map-popup',
      });
      popupRef.current = popup;

      const setVisibility = (layers: string[], visible: boolean) => {
        layers.forEach((layer) => {
          if (instance.getLayer(layer)) {
            instance.setLayoutProperty(layer, 'visibility', visible ? 'visible' : 'none');
          }
        });
      };

      const showWorld = () => {
        countrySeqRef.current += 1;
        selectedCountryIsoRef.current = '';
        selectedCountryNameRef.current = '';
        setVisibility(['provinces-fill', 'provinces-outline'], false);
        setVisibility(['countries-fill', 'countries-outline'], true);
        instance.flyTo({ center: [16, 20], zoom: 1.55 });
        setLevel('country');
        setCountryName('');
        setCountryIso('');
        setProvinceName('');
        setSelectedProvince(null);
      };

      const showProvince = (refit = false) => {
        setVisibility(['countries-fill', 'countries-outline'], false);
        setVisibility(['provinces-fill', 'provinces-outline'], true);
        setLevel('province');
        setProvinceName('');
        setSelectedProvince(null);
        if (refit) {
          const cached = admin1Cache.get(selectedCountryIsoRef.current);
          if (cached) {
            const bounds = boundsFor(cached.features);
            if (!bounds.isEmpty()) {
              instance.stop();
              instance.fitBounds(bounds, {
                padding: { top: 88, bottom: 88, left: 64, right: 64 },
                maxZoom: 6,
                duration: 600,
              });
            }
          }
        }
      };

      showWorldRef.current = showWorld;
      showProvinceRef.current = () => showProvince(true);

      const showCountry = async (isoCode: string, name: string) => {
        const seq = ++countrySeqRef.current;
        let baseData = admin1Cache.get(isoCode);
        if (!baseData) {
          try {
            baseData = await getJson<GeoJSON.FeatureCollection>(`/data/admin1/${isoCode}.geojson`);
            admin1Cache.set(isoCode, baseData);
          } catch {
            if (!disposed && seq === countrySeqRef.current) {
              onErrorRef.current(`No first-level boundary data is available for ${name}.`);
            }
            return;
          }
        }
        // Discard stale responses if the user clicked another country or navigated away.
        if (disposed || seq !== countrySeqRef.current) return;

        const decorated: GeoJSON.FeatureCollection = {
          ...baseData,
          features: baseData.features.map((feature) => ({
            ...feature,
            properties: {
              ...feature.properties,
              visited: visitedProvincesRef.current.has(
                `${isoCode}:${String(feature.properties?.code || '')}`,
              ),
            },
          })),
        };
        const source = instance.getSource('provinces') as maplibregl.GeoJSONSource | undefined;
        if (source) {
          source.setData(decorated);
        } else {
          const colors = MAP_THEMES[themeRef.current];
          const beforeLayer = instance.getLayer('clusters') ? 'clusters' : undefined;
          instance.addSource('provinces', { type: 'geojson', data: decorated });
          instance.addLayer(
            {
              id: 'provinces-fill',
              type: 'fill',
              source: 'provinces',
              paint: {
                'fill-color': [
                  'case',
                  ['boolean', ['get', 'visited'], false],
                  colors.lit,
                  colors.unlit,
                ],
                'fill-opacity': 0.92,
              },
            } as maplibregl.LayerSpecification,
            beforeLayer,
          );
          instance.addLayer(
            {
              id: 'provinces-outline',
              type: 'line',
              source: 'provinces',
              paint: { 'line-color': colors.outline, 'line-width': 0.9 },
            } as maplibregl.LayerSpecification,
            beforeLayer,
          );
        }
        selectedCountryIsoRef.current = isoCode;
        selectedCountryNameRef.current = name;
        setCountryName(name);
        setCountryIso(isoCode);
        showProvince();
        applyVisualState(instance);
        const bounds = boundsFor(decorated.features);
        if (!bounds.isEmpty()) instance.fitBounds(bounds, { padding: 56, maxZoom: 6 });
      };

      instance.on('error', (event) => {
        const sourceId = (event as { sourceId?: string }).sourceId;
        if (sourceId === 'streets-light' || sourceId === 'streets-dark') {
          const failedTheme: MapTheme = sourceId === 'streets-dark' ? 'dark' : 'light';
          if (!streetsFailedRef.current[failedTheme]) {
            streetsFailedRef.current[failedTheme] = true;
            setStreetsFailedMap((prev) =>
              prev[failedTheme] ? prev : { ...prev, [failedTheme]: true },
            );
            if (failedTheme === themeRef.current && basemapModeRef.current === 'streets') {
              applyVisualState(instance);
            }
          }
        }
      });

      instance.once('load', () => {
        if (disposed) return;
        loadedRef.current = true;
        const colors = MAP_THEMES[themeRef.current];

        instance.addSource('graticule', { type: 'geojson', data: GRATICULE_DATA });
        instance.addLayer({
          id: 'graticule',
          type: 'line',
          source: 'graticule',
          paint: {
            'line-color': [
              'case',
              ['==', ['get', 'kind'], 'equator'],
              colors.graticuleEquator,
              colors.graticule,
            ],
            'line-width': ['case', ['==', ['get', 'kind'], 'equator'], 1, 0.7],
          },
        } as maplibregl.LayerSpecification);

        instance.addSource('countries', { type: 'geojson', data: '/data/countries.geojson' });
        instance.addLayer({
          id: 'countries-fill',
          type: 'fill',
          source: 'countries',
          paint: {
            'fill-color': [
              'case',
              ['in', ['get', 'iso_code'], ['literal', visitedCountriesRef.current]],
              colors.lit,
              colors.unlit,
            ],
            'fill-opacity': 0.94,
          },
        } as maplibregl.LayerSpecification);
        instance.addLayer({
          id: 'countries-outline',
          type: 'line',
          source: 'countries',
          paint: { 'line-color': colors.outline, 'line-width': 0.75 },
        } as maplibregl.LayerSpecification);

        const initialFiltered = filterPlaces(
          placesRef.current,
          filterStatusesRef.current,
          searchQueryRef.current,
        );
        setTotalPlacesCount(placesRef.current.length);
        setVisiblePlacesCount(initialFiltered.length);

        // WebGL GeoJSON clustering: places stay visible and interactive at every zoom level.
        instance.addSource('places', {
          type: 'geojson',
          data: toPlacesFeatureCollection(initialFiltered, themeRef.current),
          cluster: true,
          clusterMaxZoom: 12,
          clusterRadius: 42,
        });
        instance.addLayer({
          id: 'clusters',
          type: 'circle',
          source: 'places',
          filter: ['has', 'point_count'],
          paint: {
            'circle-color': [
              'step',
              ['get', 'point_count'],
              colors.clusterSmall,
              10,
              colors.clusterMedium,
              30,
              colors.clusterLarge,
            ],
            'circle-radius': ['step', ['get', 'point_count'], 15, 10, 19, 30, 24],
            'circle-stroke-width': 2,
            'circle-stroke-color': colors.pinStroke,
          },
        } as maplibregl.LayerSpecification);
        instance.addLayer({
          id: 'cluster-count',
          type: 'symbol',
          source: 'places',
          filter: ['has', 'point_count'],
          layout: {
            'text-field': ['get', 'point_count_abbreviated'],
            'text-size': 13,
          },
          paint: {
            'text-color': colors.clusterText,
          },
        } as maplibregl.LayerSpecification);
        instance.addLayer({
          id: 'place-points',
          type: 'circle',
          source: 'places',
          filter: ['!', ['has', 'point_count']],
          paint: {
            'circle-color': ['get', 'color'],
            'circle-radius': 7,
            'circle-stroke-width': 2,
            'circle-stroke-color': colors.pinStroke,
          },
        } as maplibregl.LayerSpecification);

        // Unclustered highlight layer so AI results stay prominent at every zoom level.
        instance.addSource('highlighted-places', {
          type: 'geojson',
          data: toPlacesFeatureCollection([], themeRef.current),
        });
        instance.addLayer({
          id: 'highlight-halo',
          type: 'circle',
          source: 'highlighted-places',
          paint: {
            'circle-radius': 17,
            'circle-color': colors.accent,
            'circle-opacity': 0.22,
            'circle-stroke-width': 2,
            'circle-stroke-color': colors.accent,
            'circle-stroke-opacity': 0.9,
          },
        } as maplibregl.LayerSpecification);
        instance.addLayer({
          id: 'highlight-points',
          type: 'circle',
          source: 'highlighted-places',
          paint: {
            'circle-radius': 8.5,
            'circle-color': ['get', 'color'],
            'circle-stroke-width': 2.5,
            'circle-stroke-color': colors.pinStroke,
          },
        } as maplibregl.LayerSpecification);

        const openTooltip = (event: maplibregl.MapLayerMouseEvent) => {
          const props = event.features?.[0]?.properties;
          const id = props?.id ? String(props.id) : '';
          const matched = placesByIdRef.current.get(id);
          if (!matched) return;
          popup
            .setLngLat([matched.longitude, matched.latitude])
            .setDOMContent(buildTooltipNode(matched, themeRef.current))
            .addTo(instance);
        };

        const closeTooltip = () => {
          popup.remove();
        };

        instance.on('mousemove', 'place-points', openTooltip);
        instance.on('mouseleave', 'place-points', closeTooltip);
        instance.on('mousemove', 'highlight-points', openTooltip);
        instance.on('mouseleave', 'highlight-points', closeTooltip);

        instance.on('click', 'clusters', (event: maplibregl.MapLayerMouseEvent) => {
          const feature = event.features?.[0];
          const clusterId = feature?.properties?.cluster_id;
          if (clusterId === undefined || !feature || feature.geometry.type !== 'Point') return;
          const coordinates = feature.geometry.coordinates as [number, number];
          const source = instance.getSource('places') as maplibregl.GeoJSONSource | undefined;
          if (!source) return;
          void source.getClusterExpansionZoom(Number(clusterId)).then((zoom) => {
            instance.easeTo({ center: coordinates, zoom });
          });
        });

        const handlePlaceClick = (event: maplibregl.MapLayerMouseEvent) => {
          const props = event.features?.[0]?.properties;
          const id = props?.id ? String(props.id) : '';
          const matched = placesByIdRef.current.get(id);
          if (matched) {
            onSelectPlaceRef.current(matched);
          }
        };

        instance.on('click', 'place-points', handlePlaceClick);
        instance.on('click', 'highlight-points', handlePlaceClick);

        instance.on('click', 'countries-fill', async (event: maplibregl.MapLayerMouseEvent) => {
          const pointHits = instance.queryRenderedFeatures(event.point, {
            layers: ['clusters', 'place-points', 'highlight-points'],
          });
          if (pointHits.length > 0) return;
          const props = event.features?.[0]?.properties;
          if (!props?.iso_code) return;
          const iso = String(props.iso_code);
          const name = String(props.name || iso);
          await showCountry(iso, name);
        });

        instance.on('click', 'provinces-fill', (event: maplibregl.MapLayerMouseEvent) => {
          const pointHits = instance.queryRenderedFeatures(event.point, {
            layers: ['clusters', 'place-points', 'highlight-points'],
          });
          if (pointHits.length > 0) return;
          const feature = event.features?.[0];
          if (!feature?.properties?.code) return;
          const code = String(feature.properties.code);
          const name = String(feature.properties.name || code);
          setLevel('place');
          setProvinceName(name);
          setSelectedProvince({
            country: selectedCountryNameRef.current,
            countryIso: selectedCountryIsoRef.current,
            province: name,
            provinceCode: code,
          });
          // Use the full unclipped GeoJSON geometry from cache rather than the
          // tile-clipped event feature, so switching to a partially visible province
          // zooms and centers accurately on its entire boundary.
          const cached = admin1Cache.get(selectedCountryIsoRef.current);
          const fullFeatures = cached
            ? cached.features.filter((item) => String(item.properties?.code || '') === code)
            : [];
          const bounds = boundsFor(fullFeatures.length > 0 ? fullFeatures : [feature]);
          if (!bounds.isEmpty()) {
            instance.stop();
            instance.fitBounds(bounds, {
              padding: { top: 96, bottom: 96, left: 72, right: 72 },
              maxZoom: 11,
              duration: 650,
            });
          }
        });

        ['countries-fill', 'provinces-fill', 'clusters', 'place-points', 'highlight-points'].forEach(
          (layer) => {
            instance.on('mouseenter', layer, () => {
              instance.getCanvas().style.cursor = 'pointer';
            });
            instance.on('mouseleave', layer, () => {
              instance.getCanvas().style.cursor = '';
            });
          },
        );

        instance.on('contextmenu', (event: maplibregl.MapMouseEvent) => {
          event.preventDefault();
          const down = rightDownPoint;
          rightDownPoint = null;
          if (down) {
            const dx = event.originalEvent.clientX - down.x;
            const dy = event.originalEvent.clientY - down.y;
            if (Math.hypot(dx, dy) > 5) {
              return;
            }
          }
          const wrapped = event.lngLat.wrap();
          const longitude = Number(wrapped.lng.toFixed(6));
          const latitude = Number(Math.max(-90, Math.min(90, wrapped.lat)).toFixed(6));
          const rect = container.getBoundingClientRect();
          onMapContextMenuRef.current?.({
            x: rect.left + event.point.x,
            y: rect.top + event.point.y,
            longitude,
            latitude,
          });
        });

        const dismissContextMenu = () => {
          onMapContextMenuRef.current?.(null);
        };
        instance.on('movestart', dismissContextMenu);
        instance.on('click', dismissContextMenu);

        applyVisualState(instance);
        setLoading(false);
      });
    }

    void initialize();
    return () => {
      disposed = true;
      loadedRef.current = false;
      abortController.abort();
      container.removeEventListener('mousedown', handlePointerDown);
      popupRef.current?.remove();
      popupRef.current = null;
      map.current?.remove();
      map.current = null;
    };
  }, [fetchAtlasData, applyVisualState]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loadedRef.current) return;
    syncPlaceSources(instance);
    applyVisualState(instance);
  }, [theme, basemapMode, applyVisualState, syncPlaceSources]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loadedRef.current) return;
    syncPlaceSources(instance);
  }, [filterStatuses, searchQuery, syncPlaceSources]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loadedRef.current) return;

    syncPlaceSources(instance);
    applyVisualState(instance);

    const key = `${highlightNonce}:${highlightedPlaceIds.join(',')}`;
    if (key === lastHighlightKeyRef.current) return;
    lastHighlightKeyRef.current = key;

    if (highlightedPlaceIds.length === 0) return;

    const idSet = new Set(highlightedPlaceIds);
    const matched = placesRef.current.filter((place) => idSet.has(place.id));
    if (matched.length === 0) return;

    // Ensure cross-country highlights show world country outlines cleanly.
    const currentIso = selectedCountryIsoRef.current;
    if (currentIso && matched.some((place) => place.country_iso !== currentIso)) {
      countrySeqRef.current += 1;
      selectedCountryIsoRef.current = '';
      selectedCountryNameRef.current = '';
      if (instance.getLayer('provinces-fill')) {
        instance.setLayoutProperty('provinces-fill', 'visibility', 'none');
      }
      if (instance.getLayer('provinces-outline')) {
        instance.setLayoutProperty('provinces-outline', 'visibility', 'none');
      }
      if (instance.getLayer('countries-fill')) {
        instance.setLayoutProperty('countries-fill', 'visibility', 'visible');
      }
      if (instance.getLayer('countries-outline')) {
        instance.setLayoutProperty('countries-outline', 'visibility', 'visible');
      }
      setLevel('country');
      setCountryName('');
      setCountryIso('');
      setProvinceName('');
      setSelectedProvince(null);
    }

    if (matched.length === 1) {
      instance.flyTo({
        center: [matched[0].longitude, matched[0].latitude],
        zoom: 6,
        duration: 700,
      });
      return;
    }

    const bounds = boundsForCoords(matched.map((place) => [place.longitude, place.latitude]));
    if (!bounds.isEmpty()) {
      instance.fitBounds(bounds, {
        padding: { top: 96, bottom: 96, left: 72, right: 72 },
        maxZoom: 8,
        duration: 700,
      });
    }
  }, [highlightedPlaceIds, highlightNonce, syncPlaceSources, applyVisualState]);

  return {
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
    showWorld: () => showWorldRef.current(),
    showProvince: () => showProvinceRef.current(),
    refreshData,
    focusPlace,
    resetStreetsError,
  };
}
