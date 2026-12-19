'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import {
  API_URL,
  MAX_IMAGE_BYTES,
  PLACE_STATUS_OPTIONS,
  getJson,
  sendJson,
  uploadPlaceImage,
  type GeoLookupResult,
  type PlaceDetail,
  type PlaceStatus,
  type SelectedProvince,
} from '../../lib/atlas';

interface FormValues {
  name: string;
  longitude: string;
  latitude: string;
  status: PlaceStatus;
  visitDate: string;
  description: string;
}

interface BoundaryFeature {
  properties?: Record<string, unknown>;
}

interface BoundaryCollection {
  features: BoundaryFeature[];
}

export default function AddPlaceDialog({
  initialSelection,
  onClose,
  onSaved,
}: {
  initialSelection: SelectedProvince | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [values, setValues] = useState<FormValues>({
    name: '',
    longitude: '',
    latitude: '',
    status: 'visited',
    visitDate: '',
    description: '',
  });
  const [countries, setCountries] = useState<BoundaryFeature[]>([]);
  const [provinces, setProvinces] = useState<BoundaryFeature[]>([]);
  const [selection, setSelection] = useState<SelectedProvince | null>(initialSelection);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [albumFiles, setAlbumFiles] = useState<File[]>([]);
  const [matching, setMatching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Track partial upload progress so retrying after an image failure never duplicates the place.
  const [createdPlaceId, setCreatedPlaceId] = useState<string | null>(null);
  const coverUploadedRef = useRef(false);
  const uploadedAlbumIndexesRef = useRef<Set<number>>(new Set());

  const update = <K extends keyof FormValues>(key: K, value: FormValues[K]) =>
    setValues((current) => ({ ...current, [key]: value }));

  const loadProvinces = useCallback(async (iso: string) => {
    try {
      const data = await getJson<BoundaryCollection>(`/data/admin1/${iso}.geojson`);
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
    } catch {
      setProvinces([]);
      throw new Error('This country has no first-level boundary data.');
    }
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  useEffect(() => {
    const controller = new AbortController();
    void getJson<BoundaryCollection>('/data/countries.geojson', controller.signal)
      .then(async (data) => {
        setCountries(
          [...data.features].sort((a, b) =>
            String(a.properties?.name || '').localeCompare(String(b.properties?.name || ''), undefined, {
              sensitivity: 'base',
            }),
          ),
        );
        if (initialSelection?.countryIso) {
          await loadProvinces(initialSelection.countryIso).catch(() => undefined);
        }
      })
      .catch((cause) => {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setError('Boundary data could not be loaded.');
      });
    return () => controller.abort();
  }, [initialSelection, loadProvinces]);

  async function matchCoordinates() {
    const longitude = Number(values.longitude);
    const latitude = Number(values.latitude);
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
    setMatching(true);
    setError(null);
    try {
      const matched = await getJson<GeoLookupResult>(
        `${API_URL}/geo/lookup?lng=${encodeURIComponent(longitude)}&lat=${encodeURIComponent(latitude)}`,
      );
      await loadProvinces(matched.country_iso).catch(() => undefined);
      if (matched.province_code && matched.province_name) {
        setSelection({
          country: matched.country_name,
          countryIso: matched.country_iso,
          province: matched.province_name,
          provinceCode: matched.province_code,
        });
      } else {
        setSelection({
          country: matched.country_name,
          countryIso: matched.country_iso,
          province: '',
          provinceCode: '',
        });
        setError('Country matched via PostGIS, but no province matched. Choose a province manually.');
      }
    } catch (cause) {
      setError(
        cause instanceof Error
          ? `${cause.message}. Choose a location manually.`
          : 'Unable to match these coordinates. Choose a location manually.',
      );
    } finally {
      setMatching(false);
    }
  }

  async function chooseCountry(countryIso: string) {
    const country = countries.find((item) => String(item.properties?.iso_code) === countryIso);
    if (!country) {
      setSelection(null);
      setProvinces([]);
      return;
    }
    setError(null);
    setSelection({
      country: String(country.properties?.name || countryIso),
      countryIso,
      province: '',
      provinceCode: '',
    });
    try {
      await loadProvinces(countryIso);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'This country has no first-level boundary data.');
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
    const longitude = Number(values.longitude);
    const latitude = Number(values.latitude);
    if (!values.name.trim()) return setError('Place name is required.');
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
          ? `Place was saved, but uploading failed: ${detail} Click Retry to finish uploading.`
          : detail,
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="dialog-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section className="place-dialog" role="dialog" aria-modal="true" aria-labelledby="add-place-title">
        <header>
          <div>
            <h2 id="add-place-title">Add Place</h2>
            <p>
              {selection?.province
                ? `${selection.province}, ${selection.country}`
                : 'Enter coordinates to match via PostGIS'}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close">
            x
          </button>
        </header>
        <form onSubmit={submit}>
          <label>
            Name
            <input
              value={values.name}
              onChange={(event) => update('name', event.target.value)}
              maxLength={300}
              disabled={Boolean(createdPlaceId)}
              required
              autoFocus
            />
          </label>
          <div className="form-grid">
            <label>
              Longitude
              <input
                value={values.longitude}
                onChange={(event) => update('longitude', event.target.value)}
                onBlur={() => void matchCoordinates()}
                inputMode="decimal"
                placeholder="103.8636"
                disabled={Boolean(createdPlaceId)}
                required
              />
            </label>
            <label>
              Latitude
              <input
                value={values.latitude}
                onChange={(event) => update('latitude', event.target.value)}
                onBlur={() => void matchCoordinates()}
                inputMode="decimal"
                placeholder="1.2816"
                disabled={Boolean(createdPlaceId)}
                required
              />
            </label>
          </div>
          <button
            className="match-location"
            type="button"
            onClick={() => void matchCoordinates()}
            disabled={matching || Boolean(createdPlaceId)}
          >
            {matching ? 'Matching...' : 'Match coordinates'}
          </button>
          <div className="form-grid">
            <label>
              Country
              <select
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
              </select>
            </label>
            <label>
              Province
              <select
                value={selection?.provinceCode || ''}
                onChange={(event) => chooseProvince(event.target.value)}
                disabled={!selection?.countryIso || provinces.length === 0 || Boolean(createdPlaceId)}
              >
                <option value="">Choose province</option>
                {provinces.map((province) => (
                  <option
                    key={String(province.properties?.code)}
                    value={String(province.properties?.code)}
                  >
                    {String(province.properties?.name)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="form-grid">
            <label>
              Status
              <select
                value={values.status}
                onChange={(event) => update('status', event.target.value as PlaceStatus)}
                disabled={Boolean(createdPlaceId)}
              >
                {PLACE_STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Visit date
              <input
                type="date"
                value={values.visitDate}
                onChange={(event) => update('visitDate', event.target.value)}
                disabled={values.status === 'wishlist' || Boolean(createdPlaceId)}
              />
            </label>
          </div>
          <label>
            Cover image (max 10 MB)
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              onChange={(event) => {
                coverUploadedRef.current = false;
                setCoverFile(event.target.files?.[0] || null);
              }}
            />
          </label>
          <label>
            Gallery images (max 10 MB each)
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              onChange={(event) => {
                uploadedAlbumIndexesRef.current.clear();
                setAlbumFiles(Array.from(event.target.files || []));
              }}
            />
          </label>
          <label>
            Description
            <textarea
              value={values.description}
              onChange={(event) => update('description', event.target.value)}
              maxLength={5000}
              disabled={Boolean(createdPlaceId)}
              rows={3}
            />
          </label>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <footer>
            <button type="button" className="secondary" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" disabled={submitting}>
              {submitting
                ? 'Saving...'
                : createdPlaceId
                  ? 'Retry Upload'
                  : 'Save Place'}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
