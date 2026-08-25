'use client';

import { useCallback, useEffect, useState } from 'react';

import { API_URL, getJson, type PlaceStatus } from '../../lib/atlas';

interface FormValues {
  name: string;
  longitude: string;
  latitude: string;
  status: PlaceStatus;
  visitDate: string;
  description: string;
}

interface Selection {
  country: string;
  countryIso: string;
  province: string;
  provinceCode: string;
}

interface BoundaryFeature {
  properties?: Record<string, unknown>;
  geometry: GeoJSON.Geometry | null;
}

interface BoundaryCollection {
  features: BoundaryFeature[];
}

function pointInRing(longitude: number, latitude: number, ring: number[][]): boolean {
  let contained = false;
  for (let index = 0, previous = ring.length - 1; index < ring.length; previous = index++) {
    const [x, y] = ring[index];
    const [px, py] = ring[previous];
    if ((y > latitude) !== (py > latitude) && longitude < ((px - x) * (latitude - y)) / (py - y) + x) {
      contained = !contained;
    }
  }
  return contained;
}

function contains(geometry: GeoJSON.Geometry | null, longitude: number, latitude: number): boolean {
  if (!geometry) return false;
  const polygons =
    geometry.type === 'Polygon'
      ? [geometry.coordinates]
      : geometry.type === 'MultiPolygon'
        ? geometry.coordinates
        : [];
  return polygons.some(
    (polygon) =>
      pointInRing(longitude, latitude, polygon[0]) &&
      !polygon.slice(1).some((hole) => pointInRing(longitude, latitude, hole)),
  );
}

export default function AddPlaceDialog({
  initialSelection,
  onClose,
  onSaved,
}: {
  initialSelection: Selection | null;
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
  const [selection, setSelection] = useState<Selection | null>(initialSelection);
  const [coverFile, setCoverFile] = useState<File | null>(null);
  const [albumFiles, setAlbumFiles] = useState<File[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const update = <K extends keyof FormValues>(key: K, value: FormValues[K]) =>
    setValues((current) => ({ ...current, [key]: value }));

  const loadProvinces = useCallback(async (iso: string) => {
    const data = await getJson<BoundaryCollection>(`/data/admin1/${iso}.geojson`);
    const uniqueFeatures = data.features
      .filter((feature, index, features) => {
        const code = String(feature.properties?.code || '');
        return code && features.findIndex((candidate) => String(candidate.properties?.code || '') === code) === index;
      })
      .sort((a, b) =>
        String(a.properties?.name || '').localeCompare(String(b.properties?.name || ''), undefined, { sensitivity: 'base' }),
      );
    setProvinces(uniqueFeatures);
    return uniqueFeatures;
  }, []);

  useEffect(() => {
    void getJson<BoundaryCollection>('/data/countries.geojson')
      .then(async (data) => {
        setCountries(
          [...data.features].sort((a, b) =>
            String(a.properties?.name || '').localeCompare(String(b.properties?.name || ''), undefined, {
              sensitivity: 'base',
            }),
          ),
        );
        if (initialSelection) await loadProvinces(initialSelection.countryIso);
      })
      .catch(() => setError('Boundary data could not be loaded.'));
  }, [initialSelection, loadProvinces]);

  async function matchCoordinates() {
    const longitude = Number(values.longitude);
    const latitude = Number(values.latitude);
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180 || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
      return;
    }
    setError(null);
    try {
      const country = countries.find((feature) => contains(feature.geometry, longitude, latitude));
      const countryIso = String(country?.properties?.iso_code || '');
      const countryName = String(country?.properties?.name || '');
      if (!country || !countryIso || !countryName) {
        setSelection(null);
        setError('No country boundary contains these coordinates. Choose a location manually.');
        return;
      }
      const options = await loadProvinces(countryIso);
      const province = options.find((feature) => contains(feature.geometry, longitude, latitude));
      const provinceCode = String(province?.properties?.code || '');
      const provinceName = String(province?.properties?.name || '');
      if (!province || !provinceCode || !provinceName) {
        setSelection({ country: countryName, countryIso, province: '', provinceCode: '' });
        setError('Country matched, but no province matched. Choose a province manually.');
        return;
      }
      setSelection({ country: countryName, countryIso, province: provinceName, provinceCode });
    } catch {
      setError('Unable to match these coordinates. Choose a location manually.');
    }
  }

  async function chooseCountry(countryIso: string) {
    const country = countries.find((item) => String(item.properties?.iso_code) === countryIso);
    if (!country) return;
    setSelection({ country: String(country.properties?.name || countryIso), countryIso, province: '', provinceCode: '' });
    try {
      await loadProvinces(countryIso);
    } catch {
      setError('This country has no first-level boundary data.');
    }
  }

  function chooseProvince(code: string) {
    const province = provinces.find((item) => String(item.properties?.code) === code);
    if (selection && province) {
      setSelection({ ...selection, province: String(province.properties?.name || code), provinceCode: code });
    }
  }

  async function uploadImage(placeId: string, file: File): Promise<{ image_url: string }> {
    const body = new FormData();
    body.append('image', file);
    const response = await fetch(`${API_URL}/places/${placeId}/albums`, { method: 'POST', body });
    if (!response.ok) throw new Error(`Unable to upload ${file.name}.`);
    return response.json() as Promise<{ image_url: string }>;
  }

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const longitude = Number(values.longitude);
    const latitude = Number(values.latitude);
    if (!values.name.trim()) return setError('Place name is required.');
    if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) return setError('Longitude must be between -180 and 180.');
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) return setError('Latitude must be between -90 and 90.');
    if (!selection?.provinceCode) return setError('Match the coordinates or select a country and province.');
    setError(null);
    setSubmitting(true);
    try {
      const response = await fetch(`${API_URL}/places`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: values.name.trim(),
          longitude,
          latitude,
          status: values.status,
          visits: values.visitDate ? [values.visitDate] : [],
          description: values.description.trim() || null,
          country_name: selection.country,
          country_iso: selection.countryIso,
          province_name: selection.province,
          province_code: selection.provinceCode,
        }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        throw new Error(body?.detail || `Unable to save place (${response.status}).`);
      }
      const place = (await response.json()) as { id: string };
      if (coverFile) {
        const cover = await uploadImage(place.id, coverFile);
        const coverResponse = await fetch(`${API_URL}/places/${place.id}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ cover_image: cover.image_url }),
        });
        if (!coverResponse.ok) throw new Error('Place was saved, but its cover could not be set.');
      }
      for (const file of albumFiles) await uploadImage(place.id, file);
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save place.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="dialog-backdrop">
      <section className="place-dialog" role="dialog" aria-modal="true" aria-labelledby="add-place-title">
        <header>
          <div>
            <h2 id="add-place-title">Add Place</h2>
            <p>{selection?.province ? `${selection.province}, ${selection.country}` : 'Enter coordinates to match a location'}</p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close">
            x
          </button>
        </header>
        <form onSubmit={submit}>
          <label>
            Name
            <input value={values.name} onChange={(event) => update('name', event.target.value)} maxLength={300} required autoFocus />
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
                required
              />
            </label>
          </div>
          <button className="match-location" type="button" onClick={() => void matchCoordinates()}>
            Match coordinates
          </button>
          <div className="form-grid">
            <label>
              Country
              <select value={selection?.countryIso || ''} onChange={(event) => void chooseCountry(event.target.value)}>
                <option value="">Choose country</option>
                {countries.map((country) => (
                  <option key={String(country.properties?.iso_code)} value={String(country.properties?.iso_code)}>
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
                disabled={!selection?.countryIso}
              >
                <option value="">Choose province</option>
                {provinces.map((province) => (
                  <option key={String(province.properties?.code)} value={String(province.properties?.code)}>
                    {String(province.properties?.name)}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="form-grid">
            <label>
              Status
              <select value={values.status} onChange={(event) => update('status', event.target.value as PlaceStatus)}>
                <option value="visited">Visited</option>
                <option value="wishlist">Wishlist</option>
                <option value="lived">Lived</option>
                <option value="worked">Worked</option>
                <option value="studied">Studied</option>
              </select>
            </label>
            <label>
              Visit date
              <input type="date" value={values.visitDate} onChange={(event) => update('visitDate', event.target.value)} />
            </label>
          </div>
          <label>
            Cover image
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              onChange={(event) => setCoverFile(event.target.files?.[0] || null)}
            />
          </label>
          <label>
            Gallery images
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              onChange={(event) => setAlbumFiles(Array.from(event.target.files || []))}
            />
          </label>
          <label>
            Description
            <textarea value={values.description} onChange={(event) => update('description', event.target.value)} rows={3} />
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
              {submitting ? 'Saving...' : 'Save Place'}
            </button>
          </footer>
        </form>
      </section>
    </div>
  );
}
