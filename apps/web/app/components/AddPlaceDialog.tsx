'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { FieldLabel, Input, Select, Textarea } from '@/components/ui/input';
import {
  API_URL,
  MAX_IMAGE_BYTES,
  PLACE_STATUS_OPTIONS,
  getCountriesGeoJson,
  getJson,
  sendJson,
  uploadPlaceImage,
  type BoundaryCollection,
  type BoundaryFeature,
  type GeoLookupResult,
  type MapCoords,
  type PlaceDetail,
  type PlaceStatus,
  type SelectedProvince,
} from '@/lib/atlas';

interface FormValues {
  name: string;
  longitude: string;
  latitude: string;
  status: PlaceStatus;
  visitDate: string;
  description: string;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export default function AddPlaceDialog({
  initialSelection,
  initialCoords = null,
  onClose,
  onSaved,
}: {
  initialSelection: SelectedProvince | null;
  initialCoords?: MapCoords | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [values, setValues] = useState<FormValues>({
    name: '',
    longitude: initialCoords ? String(initialCoords.longitude) : '',
    latitude: initialCoords ? String(initialCoords.latitude) : '',
    status: 'visited',
    visitDate: '',
    description: '',
  });
  const [countries, setCountries] = useState<BoundaryFeature[]>([]);
  const [provinces, setProvinces] = useState<BoundaryFeature[]>([]);
  const [selection, setSelection] = useState<SelectedProvince | null>(
    initialCoords ? null : initialSelection,
  );
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [albumFiles, setAlbumFiles] = useState<File[]>([]);
  const [matching, setMatching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Track partial upload progress so retrying after an image failure never duplicates the place.
  const [createdPlaceId, setCreatedPlaceId] = useState<string | null>(null);
  const coverUploadedRef = useRef(false);
  const uploadedAlbumIndexesRef = useRef<Set<number>>(new Set());
  const lookupSeqRef = useRef(0);
  const dialogRef = useRef<HTMLElement>(null);

  const update = <K extends keyof FormValues>(key: K, value: FormValues[K]) =>
    setValues((current) => ({ ...current, [key]: value }));

  const loadProvinces = useCallback(async (iso: string, signal?: AbortSignal) => {
    try {
      const data = await getJson<BoundaryCollection>(`/data/admin1/${iso}.geojson`, signal);
      if (signal?.aborted) return [];
      const byCode = new Map<string, BoundaryFeature>();
      for (const feature of data.features) {
        const code = String(feature.properties?.code || '');
        if (code && !byCode.has(code)) {
          byCode.set(code, feature);
        }
      }
      const sorted = Array.from(byCode.values()).sort((a, b) =>
        String(a.properties?.name || '').localeCompare(String(b.properties?.name || ''), undefined, {
          sensitivity: 'base',
        }),
      );
      setProvinces(sorted);
      return sorted;
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return [];
      setProvinces([]);
      throw new Error('This country has no first-level boundary data.');
    }
  }, []);

  const lookupCoordinates = useCallback(
    async (longitude: number, latitude: number, signal?: AbortSignal) => {
      if (
        !Number.isFinite(longitude) ||
        longitude < -180 ||
        longitude > 180 ||
        !Number.isFinite(latitude) ||
        latitude < -90 ||
        latitude > 90
      ) {
        return;
      }
      const seq = ++lookupSeqRef.current;
      setMatching(true);
      setError(null);
      try {
        const matched = await getJson<GeoLookupResult>(
          `${API_URL}/geo/lookup?lng=${encodeURIComponent(longitude)}&lat=${encodeURIComponent(latitude)}`,
          signal,
        );
        if (signal?.aborted || seq !== lookupSeqRef.current) return;
        await loadProvinces(matched.country_iso, signal).catch(() => undefined);
        if (signal?.aborted || seq !== lookupSeqRef.current) return;
        if (matched.province_code && matched.province_name) {
          setSelection({
            country: matched.country_name,
            countryIso: matched.country_iso,
            province: matched.province_name,
            provinceCode: matched.province_code,
          });
        } else {
          // Territories without ADM1 subdivisions remain usable with a synthetic country-level code.
          setSelection({
            country: matched.country_name,
            countryIso: matched.country_iso,
            province: matched.country_name,
            provinceCode: `${matched.country_iso}-00`,
          });
        }
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        if (seq !== lookupSeqRef.current) return;
        setError(
          cause instanceof Error
            ? `${cause.message}. Choose a location manually.`
            : 'Unable to match these coordinates. Choose a location manually.',
        );
      } finally {
        if (!signal?.aborted && seq === lookupSeqRef.current) {
          setMatching(false);
        }
      }
    },
    [loadProvinces],
  );

  const handleDismiss = useCallback(() => {
    if (createdPlaceId) {
      onSaved();
    } else {
      onClose();
    }
  }, [createdPlaceId, onClose, onSaved]);

  useEffect(() => {
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        handleDismiss();
        return;
      }
      if (event.key === 'Tab' && dialogRef.current) {
        const focusables = Array.from(
          dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => el.offsetParent !== null);
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      previouslyFocused?.focus?.();
    };
  }, [handleDismiss]);

  useEffect(() => {
    const controller = new AbortController();
    void getCountriesGeoJson()
      .then(async (data) => {
        if (controller.signal.aborted) return;
        setCountries(
          [...data.features].sort((a, b) =>
            String(a.properties?.name || '').localeCompare(String(b.properties?.name || ''), undefined, {
              sensitivity: 'base',
            }),
          ),
        );
        if (initialCoords) {
          await lookupCoordinates(initialCoords.longitude, initialCoords.latitude, controller.signal);
        } else if (initialSelection?.countryIso) {
          await loadProvinces(initialSelection.countryIso, controller.signal).catch(() => undefined);
        }
      })
      .catch((cause) => {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setError('Boundary data could not be loaded.');
      });
    return () => controller.abort();
  }, [initialCoords, initialSelection, loadProvinces, lookupCoordinates]);

  async function matchCoordinates() {
    if (!values.longitude.trim() || !values.latitude.trim()) {
      return;
    }
    const longitude = Number(values.longitude);
    const latitude = Number(values.latitude);
    await lookupCoordinates(longitude, latitude);
  }

  async function chooseCountry(countryIso: string) {
    const country = countries.find((item) => String(item.properties?.iso_code) === countryIso);
    if (!country) {
      setSelection(null);
      setProvinces([]);
      return;
    }
    const countryName = String(country.properties?.name || countryIso);
    setError(null);
    setSelection({
      country: countryName,
      countryIso,
      province: '',
      provinceCode: '',
    });
    try {
      const loaded = await loadProvinces(countryIso);
      if (loaded.length === 0) {
        setSelection({
          country: countryName,
          countryIso,
          province: countryName,
          provinceCode: `${countryIso}-00`,
        });
      }
    } catch {
      // Uninhabited/special territories without ADM1 files fall back to country-level code.
      setSelection({
        country: countryName,
        countryIso,
        province: countryName,
        provinceCode: `${countryIso}-00`,
      });
    }
  }

  function chooseProvince(code: string) {
    const province = provinces.find((item) => String(item.properties?.code) === code);
    if (selection && province) {
      setSelection({
        ...selection,
        province: String(province.properties?.name || code),
        provinceCode: code,
      });
    }
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!values.name.trim()) return setError('Place name is required.');
    if (!values.longitude.trim() || !values.latitude.trim()) {
      return setError('Longitude and latitude are required.');
    }
    const longitude = Number(values.longitude);
    const latitude = Number(values.latitude);
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      return setError('Longitude must be between -180 and 180.');
    }
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
      return setError('Latitude must be between -90 and 90.');
    }
    if (!selection?.provinceCode) {
      return setError('Match the coordinates or select a country and province.');
    }
    if (values.status === 'wishlist' && values.visitDate) {
      return setError('Wishlist places cannot have a visit date.');
    }
    if (coverFile && coverFile.size > MAX_IMAGE_BYTES) {
      return setError(`Cover image "${coverFile.name}" exceeds the 10 MB limit.`);
    }
    const oversizedGallery = albumFiles.find((file) => file.size > MAX_IMAGE_BYTES);
    if (oversizedGallery) {
      return setError(`Gallery image "${oversizedGallery.name}" exceeds the 10 MB limit.`);
    }

    setError(null);
    setSubmitting(true);
    let activePlaceId = createdPlaceId;
    try {
      if (!activePlaceId) {
        const created = await sendJson<PlaceDetail>(`${API_URL}/places`, 'POST', {
          name: values.name.trim(),
          longitude,
          latitude,
          status: values.status,
          visits: values.status !== 'wishlist' && values.visitDate ? [values.visitDate] : [],
          description: values.description.trim() || null,
          country_name: selection.country,
          country_iso: selection.countryIso,
          province_name: selection.province,
          province_code: selection.provinceCode,
        });
        activePlaceId = created.id;
        setCreatedPlaceId(created.id);
      }

      if (coverFile && !coverUploadedRef.current) {
        const cover = await uploadPlaceImage(activePlaceId, coverFile);
        await sendJson<PlaceDetail>(`${API_URL}/places/${activePlaceId}`, 'PATCH', {
          cover_image: cover.image_url,
        });
        coverUploadedRef.current = true;
      }

      for (let index = 0; index < albumFiles.length; index += 1) {
        if (uploadedAlbumIndexesRef.current.has(index)) continue;
        await uploadPlaceImage(activePlaceId, albumFiles[index]);
        uploadedAlbumIndexesRef.current.add(index);
      }

      onSaved();
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : 'Unable to save place.';
      setError(
        activePlaceId
          ? `Place was saved, but uploading failed: ${detail} Click Retry upload to finish.`
          : detail,
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-40 grid place-items-center bg-[var(--backdrop)] p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) handleDismiss();
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-place-title"
        className="w-[min(500px,100%)] max-h-[90vh] overflow-y-auto rounded-2xl border border-[var(--border)] bg-[var(--surface-solid)] text-[var(--text)] shadow-[var(--shadow-lg)]"
      >
        <header className="flex items-start justify-between gap-4 border-b border-[var(--border)] px-6 py-5">
          <div>
            <h2
              id="add-place-title"
              className="font-[family-name:var(--font-display)] text-[1.5rem] font-semibold leading-tight tracking-[-0.02em]"
            >
              Add place
            </h2>
            <p className="mt-1 text-[length:var(--text-sm)] text-[var(--text-muted)]">
              {matching
                ? 'Matching coordinates via PostGIS...'
                : selection?.province
                  ? `${selection.province}, ${selection.country}`
                  : 'Enter coordinates to match region boundaries via PostGIS.'}
            </p>
          </div>
          <Button variant="ghost" size="icon" onClick={handleDismiss} aria-label="Close dialog">
            <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
            </svg>
          </Button>
        </header>

        <form onSubmit={submit} className="grid gap-4 px-6 py-5">
          <FieldLabel>
            Name
            <Input
              value={values.name}
              onChange={(event) => update('name', event.target.value)}
              maxLength={300}
              disabled={Boolean(createdPlaceId)}
              required
              autoFocus
            />
          </FieldLabel>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FieldLabel>
              Longitude
              <Input
                value={values.longitude}
                onChange={(event) => update('longitude', event.target.value)}
                onBlur={() => void matchCoordinates()}
                inputMode="decimal"
                placeholder="103.8636"
                className="tabular-nums"
                disabled={Boolean(createdPlaceId)}
                required
              />
            </FieldLabel>
            <FieldLabel>
              Latitude
              <Input
                value={values.latitude}
                onChange={(event) => update('latitude', event.target.value)}
                onBlur={() => void matchCoordinates()}
                inputMode="decimal"
                placeholder="1.2816"
                className="tabular-nums"
                disabled={Boolean(createdPlaceId)}
                required
              />
            </FieldLabel>
          </div>

          <div className="flex">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void matchCoordinates()}
              disabled={matching || Boolean(createdPlaceId)}
            >
              {matching ? 'Matching...' : 'Match coordinates'}
            </Button>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FieldLabel>
              Country
              <Select
                value={selection?.countryIso || ''}
                onChange={(event) => void chooseCountry(event.target.value)}
                disabled={Boolean(createdPlaceId)}
              >
                <option value="">Choose country</option>
                {countries.map((country) => (
                  <option
                    key={String(country.properties?.iso_code)}
                    value={String(country.properties?.iso_code)}
                  >
                    {String(country.properties?.name)}
                  </option>
                ))}
              </Select>
            </FieldLabel>
            <FieldLabel>
              Province
              <Select
                value={selection?.provinceCode || ''}
                onChange={(event) => chooseProvince(event.target.value)}
                disabled={!selection?.countryIso || provinces.length === 0 || Boolean(createdPlaceId)}
              >
                <option value="">
                  {selection?.countryIso && provinces.length === 0
                    ? selection.country || 'Territory level'
                    : 'Choose province'}
                </option>
                {provinces.map((province) => (
                  <option
                    key={String(province.properties?.code)}
                    value={String(province.properties?.code)}
                  >
                    {String(province.properties?.name)}
                  </option>
                ))}
              </Select>
            </FieldLabel>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FieldLabel>
              Status
              <Select
                value={values.status}
                onChange={(event) => {
                  const nextStatus = event.target.value as PlaceStatus;
                  setValues((current) => ({
                    ...current,
                    status: nextStatus,
                    visitDate: nextStatus === 'wishlist' ? '' : current.visitDate,
                  }));
                }}
                disabled={Boolean(createdPlaceId)}
              >
                {PLACE_STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </FieldLabel>
            <FieldLabel>
              Visit date
              <Input
                type="date"
                value={values.visitDate}
                onChange={(event) => update('visitDate', event.target.value)}
                className="tabular-nums"
                disabled={values.status === 'wishlist' || Boolean(createdPlaceId)}
              />
            </FieldLabel>
          </div>

          <div className="grid gap-3 border-t border-[var(--border)] pt-4">
            <FieldLabel>
              Cover image (max 10 MB)
              <Input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                className="h-auto py-1.5"
                onChange={(event) => {
                  coverUploadedRef.current = false;
                  setCoverFile(event.target.files?.[0] || null);
                }}
              />
            </FieldLabel>
            <FieldLabel>
              Gallery images (max 10 MB each)
              <Input
                type="file"
                accept="image/jpeg,image/png,image/webp,image/gif"
                multiple
                className="h-auto py-1.5"
                onChange={(event) => {
                  uploadedAlbumIndexesRef.current.clear();
                  setAlbumFiles(Array.from(event.target.files || []));
                }}
              />
            </FieldLabel>
          </div>

          <FieldLabel>
            Description
            <Textarea
              value={values.description}
              onChange={(event) => update('description', event.target.value)}
              maxLength={5000}
              disabled={Boolean(createdPlaceId)}
              rows={3}
            />
          </FieldLabel>

          {error && (
            <p role="alert" className="text-[length:var(--text-sm)] text-[var(--danger)]">
              {error}
            </p>
          )}

          <footer className="flex items-center justify-end gap-2 border-t border-[var(--border)] pt-4">
            <Button variant="ghost" onClick={handleDismiss}>
              {createdPlaceId ? 'Done' : 'Cancel'}
            </Button>
            <Button type="submit" disabled={submitting}>
              {submitting ? 'Saving...' : createdPlaceId ? 'Retry upload' : 'Save place'}
            </Button>
          </footer>
        </form>
      </section>
    </div>
  );
}
