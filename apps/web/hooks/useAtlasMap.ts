'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import maplibregl from 'maplibre-gl';

import {
  API_URL,
  MAP_THEMES,
  STATUS_COLORS,
  getJson,
  type CountryStat,
  type MapTheme,
  type Place,
  type ProvinceStat,
  type SelectedProvince,
  type ViewLevel,
} from '../lib/atlas';

interface UseAtlasMapOptions {
  onSelectPlace: (place: Place) => void;
  onError: (message: string) => void;
  theme: MapTheme;
}

function toPlacesFeatureCollection(places: Place[]): GeoJSON.FeatureCollection<GeoJSON.Point> {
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
        color: STATUS_COLORS[place.status] ?? '#2563eb',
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
  const bounds = new maplibregl.LngLatBounds();
  if (coords.length === 0) return bounds;

  let minLng = Infinity;
  let maxLng = -Infinity;
  for (const [lng] of coords) {
    if (lng < minLng) minLng = lng;
    if (lng > maxLng) maxLng = lng;
  }
  // Handle polygons crossing the 180° antimeridian (e.g., Russia, Fiji, Alaska).
  const crossesAntimeridian = maxLng - minLng > 180;
  for (const [lng, lat] of coords) {
    bounds.extend([crossesAntimeridian && lng < 0 ? lng + 360 : lng, lat]);
  }
  return bounds;
}

/**
 * Owns the MapLibre instance, offline-first boundary choropleth, WebGL place
 * clustering at all zoom levels, and country -> province -> place drill-down.
 */
export function useAtlasMap({ onSelectPlace, onError, theme }: UseAtlasMapOptions) {
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<maplibregl.Map | null>(null);
  const loadedRef = useRef(false);
  const themeRef = useRef<MapTheme>(theme);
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
  const onErrorRef = useRef(onError);

  useEffect(() => {
    themeRef.current = theme;
  }, [theme]);

  useEffect(() => {
    onSelectPlaceRef.current = onSelectPlace;
  }, [onSelectPlace]);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  const [level, setLevel] = useState<ViewLevel>('country');
  const [countryName, setCountryName] = useState('');
  const [provinceName, setProvinceName] = useState('');
  const [selectedProvince, setSelectedProvince] = useState<SelectedProvince | null>(null);
  const [loading, setLoading] = useState(true);

  const applyThemeAndLitState = useCallback((instance: maplibregl.Map) => {
    const colors = MAP_THEMES[themeRef.current];
    if (instance.getLayer('background')) {
      instance.setPaintProperty('background', 'background-color', colors.background);
    }
    if (instance.getLayer('countries-fill')) {
      instance.setPaintProperty(
        'countries-fill',
        'fill-color',
        ['case', ['in', ['get', 'iso_code'], ['literal', visitedCountriesRef.current]], colors.lit, colors.unlit],
      );
    }
    if (instance.getLayer('countries-outline')) {
      instance.setPaintProperty('countries-outline', 'line-color', colors.outline);
    }
    if (instance.getLayer('provinces-fill')) {
      instance.setPaintProperty(
        'provinces-fill',
        'fill-color',
        ['case', ['boolean', ['get', 'visited'], false], colors.lit, colors.unlit],
      );
    }
    if (instance.getLayer('provinces-outline')) {
      instance.setPaintProperty('provinces-outline', 'line-color', colors.outline);
    }
  }, []);

  const syncMapSources = useCallback(
    (instance: maplibregl.Map) => {
      const placesSource = instance.getSource('places') as maplibregl.GeoJSONSource | undefined;
      if (placesSource) {
        placesSource.setData(toPlacesFeatureCollection(placesRef.current));
      }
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
      applyThemeAndLitState(instance);
    },
    [applyThemeAndLitState],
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
      visitedCountriesRef.current = countryStats.filter((item) => item.visited).map((item) => item.iso_code);
      visitedProvincesRef.current = new Set(
        provinceStats
          .filter((item) => item.visited)
          .map((item) => `${item.country_iso}:${item.code}`),
      );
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

  useEffect(() => {
    const container = mapContainer.current;
    if (!container || map.current) return;
    let disposed = false;
    const abortController = new AbortController();
    const admin1Cache = admin1CacheRef.current;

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
        center: [20, 20],
        zoom: 1.5,
        attributionControl: false,
      });
      map.current = instance;
      instance.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');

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
        instance.flyTo({ center: [20, 20], zoom: 1.5 });
        setLevel('country');
        setCountryName('');
        setProvinceName('');
        setSelectedProvince(null);
      };

      const showProvince = () => {
        setVisibility(['countries-fill', 'countries-outline'], false);
        setVisibility(['provinces-fill', 'provinces-outline'], true);
        setLevel('province');
        setProvinceName('');
        setSelectedProvince(null);
      };

      showWorldRef.current = showWorld;
      showProvinceRef.current = showProvince;

      const showCountry = async (isoCode: string, name: string) => {
        const seq = ++countrySeqRef.current;
        let baseData = admin1Cache.get(isoCode);
        if (!baseData) {
          baseData = await getJson<GeoJSON.FeatureCollection>(`/data/admin1/${isoCode}.geojson`);
          admin1Cache.set(isoCode, baseData);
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
                'fill-color': ['case', ['boolean', ['get', 'visited'], false], colors.lit, colors.unlit],
                'fill-opacity': 0.72,
              },
            } as maplibregl.LayerSpecification,
            beforeLayer,
          );
          instance.addLayer(
            {
              id: 'provinces-outline',
              type: 'line',
              source: 'provinces',
              paint: { 'line-color': colors.outline, 'line-width': 1 },
            } as maplibregl.LayerSpecification,
            beforeLayer,
          );
        }
        selectedCountryIsoRef.current = isoCode;
        selectedCountryNameRef.current = name;
        setCountryName(name);
        showProvince();
        const bounds = boundsFor(decorated.features);
        if (!bounds.isEmpty()) instance.fitBounds(bounds, { padding: 48, maxZoom: 6 });
      };

      instance.once('load', () => {
        if (disposed) return;
        loadedRef.current = true;
        const colors = MAP_THEMES[themeRef.current];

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
            'fill-opacity': 0.76,
          },
        } as maplibregl.LayerSpecification);
        instance.addLayer({
          id: 'countries-outline',
          type: 'line',
          source: 'countries',
          paint: { 'line-color': colors.outline, 'line-width': 0.8 },
        } as maplibregl.LayerSpecification);

        // WebGL GeoJSON clustering: places stay visible and interactive at every zoom level.
        instance.addSource('places', {
          type: 'geojson',
          data: toPlacesFeatureCollection(placesRef.current),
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
            'circle-color': ['step', ['get', 'point_count'], '#2563eb', 10, '#1d4ed8', 30, '#0f172a'],
            'circle-radius': ['step', ['get', 'point_count'], 15, 10, 19, 30, 24],
            'circle-stroke-width': 2,
            'circle-stroke-color': '#ffffff',
          },
        } as maplibregl.LayerSpecification);
        instance.addLayer({
          id: 'cluster-count',
          type: 'symbol',
          source: 'places',
          filter: ['has', 'point_count'],
          layout: {
            'text-field': ['get', 'point_count_abbreviated'],
            'text-size': 12,
          },
          paint: {
            'text-color': '#ffffff',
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
            'circle-stroke-color': '#ffffff',
          },
        } as maplibregl.LayerSpecification);

        instance.on('click', 'clusters', (event: maplibregl.MapLayerMouseEvent) => {
          const feature = event.features?.[0];
          const clusterId = feature?.properties?.cluster_id;
          if (clusterId === undefined || !feature || feature.geometry.type !== 'Point') return;
          const coordinates = feature.geometry.coordinates as [number, number];
          const source = instance.getSource('places') as maplibregl.GeoJSONSource | undefined;
          if (!source) return;
          void source.getClusterExpansionZoom(Number(clusterId)).then((zoom) => {
            instance.easeTo({
              center: coordinates,
              zoom,
            });
          });
        });

        instance.on('click', 'place-points', (event: maplibregl.MapLayerMouseEvent) => {
          const props = event.features?.[0]?.properties;
          const id = props?.id ? String(props.id) : '';
          const matched = placesByIdRef.current.get(id);
          if (matched) {
            onSelectPlaceRef.current(matched);
          }
        });

        instance.on('click', 'countries-fill', async (event: maplibregl.MapLayerMouseEvent) => {
          const pointHits = instance.queryRenderedFeatures(event.point, {
            layers: ['clusters', 'place-points'],
          });
          if (pointHits.length > 0) return;
          const props = event.features?.[0]?.properties;
          if (!props?.iso_code) return;
          const iso = String(props.iso_code);
          const name = String(props.name || iso);
          try {
            await showCountry(iso, name);
          } catch {
            onErrorRef.current(`No first-level boundary data is available for ${name}.`);
          }
        });

        instance.on('click', 'provinces-fill', (event: maplibregl.MapLayerMouseEvent) => {
          const pointHits = instance.queryRenderedFeatures(event.point, {
            layers: ['clusters', 'place-points'],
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
          const bounds = boundsFor([feature]);
          if (!bounds.isEmpty()) instance.fitBounds(bounds, { padding: 64, maxZoom: 11 });
        });

        ['countries-fill', 'provinces-fill', 'clusters', 'place-points'].forEach((layer) => {
          instance.on('mouseenter', layer, () => {
            instance.getCanvas().style.cursor = 'pointer';
          });
          instance.on('mouseleave', layer, () => {
            instance.getCanvas().style.cursor = '';
          });
        });

        applyThemeAndLitState(instance);
        setLoading(false);
      });
    }

    void initialize();
    return () => {
      disposed = true;
      loadedRef.current = false;
      abortController.abort();
      map.current?.remove();
      map.current = null;
    };
  }, [fetchAtlasData, applyThemeAndLitState]);

  useEffect(() => {
    const instance = map.current;
    if (!instance || !loadedRef.current) return;
    applyThemeAndLitState(instance);
  }, [theme, applyThemeAndLitState]);

  return {
    mapContainer,
    level,
    countryName,
    provinceName,
    selectedProvince,
    loading,
    showWorld: () => showWorldRef.current(),
    showProvince: () => showProvinceRef.current(),
    refreshData,
  };
}
