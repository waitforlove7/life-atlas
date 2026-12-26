export const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export type PlaceStatus = 'visited' | 'wishlist' | 'lived' | 'worked' | 'studied';
export type ViewLevel = 'country' | 'province' | 'place';
export type MapTheme = 'light' | 'dark';
export type BasemapMode = 'atlas' | 'streets';

export const PLACE_STATUS_OPTIONS: ReadonlyArray<{ value: PlaceStatus; label: string }> = [
  { value: 'visited', label: 'Visited' },
  { value: 'wishlist', label: 'Wishlist' },
  { value: 'lived', label: 'Lived' },
  { value: 'worked', label: 'Worked' },
  { value: 'studied', label: 'Studied' },
];

export const PLACE_STATUS_LABELS: Record<PlaceStatus, string> = {
  visited: 'Visited',
  wishlist: 'Wishlist',
  lived: 'Lived',
  worked: 'Worked',
  studied: 'Studied',
};

export interface Place {
  id: string;
  name: string;
  longitude: number;
  latitude: number;
  status: PlaceStatus;
  country: string;
  country_iso: string;
  province: string;
  province_code: string;
  cover_image?: string | null;
}

export type PlaceSummary = Place;

export interface NearbyPlaceSummary extends PlaceSummary {
  distance_km: number;
}

export interface Album {
  id: string;
  image_url: string;
  caption: string | null;
  taken_at: string | null;
}

export interface Visit {
  id: string;
  visit_date: string;
}

export interface PlaceDetail extends Place {
  visits: Visit[];
  description: string | null;
  cover_image: string | null;
  created_at: string;
  albums: Album[];
}

export interface GeoLookupResult {
  country_name: string;
  country_iso: string;
  province_name: string | null;
  province_code: string | null;
}

export interface CountryStat {
  iso_code: string;
  name: string;
  visited: boolean;
}

export interface ProvinceStat {
  id?: string;
  code: string;
  name: string;
  country_iso: string;
  country?: string;
  visited: boolean;
}

export interface SelectedProvince {
  country: string;
  countryIso: string;
  province: string;
  provinceCode: string;
}

export interface MapCoords {
  longitude: number;
  latitude: number;
}

export interface MapContextMenuEvent extends MapCoords {
  x: number;
  y: number;
}

export interface Summary {
  countries_visited: number;
  provinces_visited: number;
  places_total: number;
  visits_total: number;
  wishlist_count: number;
}

export interface StatusBreakdown {
  status: string;
  count: number;
  percentage: number;
}

export interface TimelinePoint {
  month: string;
  count: number;
  cumulative: number;
}

export interface AiStatus {
  configured: boolean;
  provider: string | null;
  model: string | null;
  message: string | null;
}

export interface AiChatHistoryMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface AiMapContext {
  country_iso: string | null;
  province_code: string | null;
  highlighted_ids: string[];
}

export interface ToolCallTrace {
  name: string;
  arguments: Record<string, unknown>;
  result_count: number | null;
  summary: string;
}

export interface CreatePlaceProposalData {
  name: string;
  longitude: number;
  latitude: number;
  status: PlaceStatus;
  visit_date: string | null;
  description: string | null;
  country_name: string | null;
  country_iso: string | null;
  province_name: string | null;
  province_code: string | null;
}

export interface AddVisitProposalData {
  place_id: string;
  place_name: string;
  visit_date: string;
}

export type ActionProposal =
  | {
      id: string;
      kind: 'create_place';
      summary: string;
      data: CreatePlaceProposalData;
    }
  | {
      id: string;
      kind: 'add_visit';
      summary: string;
      data: AddVisitProposalData;
    };

export interface AiChatResponse {
  reply: string;
  degraded: boolean;
  highlight_place_ids: string[];
  proposals: ActionProposal[];
  tool_calls: ToolCallTrace[];
}

export type AiChatStreamEvent =
  | { type: 'tool_start'; name: string; arguments: Record<string, unknown> }
  | { type: 'tool_end'; trace: ToolCallTrace }
  | { type: 'delta'; content: string }
  | { type: 'done'; response: AiChatResponse }
  | { type: 'error'; detail: string };

export interface AiRecapRequest {
  year: number | null;
  country_iso: string | null;
  language: 'en' | 'zh';
}

export interface AiRecapResponse {
  title: string;
  body: string;
  degraded: boolean;
  highlight_place_ids: string[];
  stats: {
    places: number;
    visits: number;
    countries: number;
  };
}

export const STATUS_COLORS: Record<PlaceStatus, string> = {
  visited: '#2d6a4f',
  wishlist: '#9e6b14',
  lived: '#1d6373',
  worked: '#5b4c7d',
  studied: '#a44b30',
};

export const STATUS_COLORS_DARK: Record<PlaceStatus, string> = {
  visited: '#64b28d',
  wishlist: '#e0b059',
  lived: '#58a4b0',
  worked: '#a495c9',
  studied: '#dd896c',
};

export function getStatusColor(status: string, theme: MapTheme = 'light'): string {
  const palette = theme === 'dark' ? STATUS_COLORS_DARK : STATUS_COLORS;
  return palette[status as PlaceStatus] ?? (theme === 'dark' ? '#9fb0bf' : '#4a5d6b');
}

export interface MapThemeColors {
  background: string;
  unlit: string;
  lit: string;
  outline: string;
  graticule: string;
  graticuleEquator: string;
  clusterSmall: string;
  clusterMedium: string;
  clusterLarge: string;
  clusterText: string;
  pinStroke: string;
  accent: string;
  streetTiles: string;
}

export const MAP_THEMES: Record<MapTheme, MapThemeColors> = {
  light: {
    background: '#dce6ec',
    unlit: '#f4f0e8',
    lit: '#4e8d9a',
    outline: '#b4bec4',
    graticule: 'rgba(27, 40, 50, 0.11)',
    graticuleEquator: 'rgba(29, 99, 115, 0.22)',
    clusterSmall: '#1d6373',
    clusterMedium: '#154d5a',
    clusterLarge: '#1b2832',
    clusterText: '#faf7f1',
    pinStroke: '#faf7f1',
    accent: '#1d6373',
    streetTiles: 'https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png',
  },
  dark: {
    background: '#0b1520',
    unlit: '#192b3d',
    lit: '#428390',
    outline: '#2b435b',
    graticule: 'rgba(159, 176, 191, 0.13)',
    graticuleEquator: 'rgba(88, 164, 176, 0.28)',
    clusterSmall: '#58a4b0',
    clusterMedium: '#3f8491',
    clusterLarge: '#2b5f6c',
    clusterText: '#0b1520',
    pinStroke: '#0b1520',
    accent: '#58a4b0',
    streetTiles: 'https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png',
  },
};

export const THEME_STORAGE_KEY = 'atlas-theme';
export const BASEMAP_STORAGE_KEY = 'atlas-basemap';

export interface BoundaryFeature {
  properties?: Record<string, unknown>;
}

export interface BoundaryCollection {
  features: BoundaryFeature[];
}

let countriesGeoJsonPromise: Promise<BoundaryCollection> | null = null;

/**
 * Fetch and cache /data/countries.geojson in module memory so dialogs and
 * assistant controls never re-parse the 2 MB country list on every open.
 */
export function getCountriesGeoJson(): Promise<BoundaryCollection> {
  if (!countriesGeoJsonPromise) {
    countriesGeoJsonPromise = getJson<BoundaryCollection>('/data/countries.geojson').catch(
      (cause) => {
        countriesGeoJsonPromise = null;
        throw cause;
      },
    );
  }
  return countriesGeoJsonPromise;
}

const SAFE_COVER_PATH = /^\/storage\/covers\/[a-f0-9]{32}\.(jpg|jpeg|png|webp|gif)$/;

export function resolveImageUrl(imageUrl: string | null | undefined): string | null {
  if (!imageUrl || !SAFE_COVER_PATH.test(imageUrl)) return null;
  return `${API_URL}${imageUrl}`;
}

export class ApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function parseErrorMessage(response: Response, url: string): Promise<string> {
  const body = (await response.json().catch(() => null)) as { detail?: unknown } | null;
  if (typeof body?.detail === 'string' && body.detail.trim()) {
    return body.detail;
  }
  if (Array.isArray(body?.detail) && body.detail.length > 0) {
    const first = body.detail[0] as { msg?: unknown; loc?: unknown };
    if (typeof first?.msg === 'string') {
      const field = Array.isArray(first.loc) ? String(first.loc[first.loc.length - 1]) : '';
      return field ? `${field}: ${first.msg}` : first.msg;
    }
  }
  return `Request failed (${response.status}): ${url}`;
}

export async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      throw cause;
    }
    throw new ApiError(`API unavailable: ${url}`, 0);
  }
  if (!response.ok) {
    throw new ApiError(await parseErrorMessage(response, url), response.status);
  }
  if (response.status === 204) {
    return undefined as T;
  }
  return (await response.json()) as T;
}

export function getJson<T>(url: string, signal?: AbortSignal): Promise<T> {
  return apiRequest<T>(url, { signal });
}

export function sendJson<T>(
  url: string,
  method: 'POST' | 'PATCH' | 'DELETE',
  body?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  return apiRequest<T>(url, {
    method,
    headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal,
  });
}

export function uploadPlaceImage(placeId: string, file: File): Promise<Album> {
  if (file.size > MAX_IMAGE_BYTES) {
    return Promise.reject(new ApiError(`${file.name} exceeds the 10 MB limit.`, 413));
  }
  const body = new FormData();
  body.append('image', file);
  return apiRequest<Album>(`${API_URL}/places/${placeId}/albums`, { method: 'POST', body });
}

export function findNearbyPlaces(
  params: { lng: number; lat: number; radiusKm?: number; limit?: number },
  signal?: AbortSignal,
): Promise<NearbyPlaceSummary[]> {
  const search = new URLSearchParams({
    lng: String(params.lng),
    lat: String(params.lat),
    radius_km: String(params.radiusKm ?? 50),
    limit: String(params.limit ?? 20),
  });
  return getJson<NearbyPlaceSummary[]>(`${API_URL}/places/nearby?${search.toString()}`, signal);
}

export interface ListPlacesParams {
  statuses?: PlaceStatus[];
  q?: string;
  bbox?: string;
  ids?: string[];
  limit?: number;
  offset?: number;
}

export interface PlaceListResult {
  items: Place[];
  total: number;
}

export async function listPlacesWithTotal(
  params: ListPlacesParams = {},
  signal?: AbortSignal,
): Promise<PlaceListResult> {
  const search = new URLSearchParams();
  if (params.statuses && params.statuses.length > 0) {
    for (const status of params.statuses) {
      search.append('status', status);
    }
  }
  const trimmedQ = params.q?.trim();
  if (trimmedQ) {
    search.set('q', trimmedQ);
  }
  if (params.bbox) {
    search.set('bbox', params.bbox);
  }
  if (params.ids && params.ids.length > 0) {
    for (const id of params.ids) {
      search.append('ids', id);
    }
  }
  search.set('limit', String(params.limit ?? 500));
  if (params.offset && params.offset > 0) {
    search.set('offset', String(params.offset));
  }

  const url = `${API_URL}/places?${search.toString()}`;
  let response: Response;
  try {
    response = await fetch(url, { signal });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      throw cause;
    }
    throw new ApiError(`API unavailable: ${url}`, 0);
  }
  if (!response.ok) {
    throw new ApiError(await parseErrorMessage(response, url), response.status);
  }
  const items = (await response.json()) as Place[];
  const rawTotal = response.headers.get('X-Total-Count');
  const parsedTotal = rawTotal !== null ? Number(rawTotal) : NaN;
  const total = Number.isFinite(parsedTotal) && parsedTotal >= 0 ? parsedTotal : items.length;
  return { items, total };
}

export function getAiStatus(signal?: AbortSignal): Promise<AiStatus> {
  return getJson<AiStatus>(`${API_URL}/ai/status`, signal);
}

export async function streamAiChat(
  payload: {
    message: string;
    history: AiChatHistoryMessage[];
    map_context?: AiMapContext;
  },
  onEvent: (event: AiChatStreamEvent) => void,
  signal?: AbortSignal,
): Promise<AiChatResponse> {
  const url = `${API_URL}/ai/chat/stream`;
  let response: Response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(payload),
      signal,
    });
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') {
      throw cause;
    }
    throw new ApiError(`API unavailable: ${url}`, 0);
  }
  if (!response.ok) {
    throw new ApiError(await parseErrorMessage(response, url), response.status);
  }
  if (!response.body) {
    throw new ApiError('Streaming response body is unavailable.', 0);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let doneResponse: AiChatResponse | null = null;
  let streamError: string | null = null;

  const dispatchFrame = (rawFrame: string) => {
    const lines = rawFrame.split('\n');
    let eventName = 'message';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (!line || line.startsWith(':')) continue;
      if (line.startsWith('event:')) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith('data:')) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (dataLines.length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(dataLines.join('\n'));
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object') return;
    const data = parsed as Record<string, unknown>;

    if (eventName === 'delta' && typeof data.content === 'string') {
      onEvent({ type: 'delta', content: data.content });
    } else if (eventName === 'tool_start' && typeof data.name === 'string') {
      onEvent({
        type: 'tool_start',
        name: data.name,
        arguments:
          data.arguments && typeof data.arguments === 'object'
            ? (data.arguments as Record<string, unknown>)
            : {},
      });
    } else if (eventName === 'tool_end' && data.trace && typeof data.trace === 'object') {
      onEvent({ type: 'tool_end', trace: data.trace as ToolCallTrace });
    } else if (eventName === 'done') {
      doneResponse = data as unknown as AiChatResponse;
      onEvent({ type: 'done', response: doneResponse });
    } else if (eventName === 'error') {
      const detail =
        typeof data.detail === 'string' && data.detail.trim()
          ? data.detail
          : 'Unable to reach the assistant right now.';
      streamError = detail;
      onEvent({ type: 'error', detail });
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        buffer = (buffer + decoder.decode(value, { stream: !done })).replace(/\r\n/g, '\n');
      } else if (done) {
        buffer = (buffer + decoder.decode()).replace(/\r\n/g, '\n');
      }

      let separatorIndex = buffer.indexOf('\n\n');
      while (separatorIndex !== -1) {
        const frame = buffer.slice(0, separatorIndex);
        buffer = buffer.slice(separatorIndex + 2);
        if (frame.trim()) {
          dispatchFrame(frame);
        }
        separatorIndex = buffer.indexOf('\n\n');
      }

      if (done) break;
    }
    if (buffer.trim()) {
      dispatchFrame(buffer);
    }
  } finally {
    reader.releaseLock();
  }

  if (streamError) {
    throw new ApiError(streamError, 502);
  }
  if (!doneResponse) {
    throw new ApiError('The assistant stream ended unexpectedly.', 0);
  }
  return doneResponse;
}

export function generateAiRecap(
  payload: AiRecapRequest,
  signal?: AbortSignal,
): Promise<AiRecapResponse> {
  return sendJson<AiRecapResponse>(`${API_URL}/ai/recap`, 'POST', payload, signal);
}
