export const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000';
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export type PlaceStatus = 'visited' | 'wishlist' | 'lived' | 'worked' | 'studied';
export type ViewLevel = 'country' | 'province' | 'place';

export const PLACE_STATUS_OPTIONS: ReadonlyArray<{ value: PlaceStatus; label: string }> = [
  { value: 'visited', label: 'Visited' },
  { value: 'wishlist', label: 'Wishlist' },
  { value: 'lived', label: 'Lived' },
  { value: 'worked', label: 'Worked' },
  { value: 'studied', label: 'Studied' },
];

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

export const STATUS_COLORS: Record<PlaceStatus, string> = {
  visited: '#22c55e',
  wishlist: '#eab308',
  lived: '#3b82f6',
  worked: '#8b5cf6',
  studied: '#f97316',
};

export type MapTheme = 'light' | 'dark';

export interface MapThemeColors {
  background: string;
  unlit: string;
  lit: string;
  outline: string;
}

export const MAP_THEMES: Record<MapTheme, MapThemeColors> = {
  light: { background: '#f1f5f9', unlit: '#cbd5e1', lit: '#60a5fa', outline: '#ffffff' },
  dark: { background: '#0f172a', unlit: '#334155', lit: '#3b82f6', outline: '#1e293b' },
};

export const THEME_STORAGE_KEY = 'atlas-theme';
export const STATS_STORAGE_KEY = 'atlas-stats-open';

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
