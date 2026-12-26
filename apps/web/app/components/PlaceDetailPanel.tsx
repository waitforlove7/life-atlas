'use client';

import Image from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { FieldLabel, Input, Select, Textarea } from '@/components/ui/input';
import {
  API_URL,
  PLACE_STATUS_LABELS,
  PLACE_STATUS_OPTIONS,
  findNearbyPlaces,
  getJson,
  getStatusColor,
  resolveImageUrl,
  sendJson,
  uploadPlaceImage,
  type Album,
  type GeoLookupResult,
  type MapTheme,
  type NearbyPlaceSummary,
  type Place,
  type PlaceDetail,
  type PlaceStatus,
  type Visit,
} from '@/lib/atlas';

interface FormValues {
  name: string;
  longitude: string;
  latitude: string;
  status: PlaceStatus;
  description: string;
}

const fromPlace = (place: PlaceDetail): FormValues => ({
  name: place.name,
  longitude: String(place.longitude),
  latitude: String(place.latitude),
  status: place.status,
  description: place.description || '',
});

export default function PlaceDetailPanel({
  placeId,
  initialPlace,
  theme,
  onClose,
  onSelectNearby,
  onUpdated,
  onDeleted,
}: {
  placeId: string;
  initialPlace?: Place | null;
  theme: MapTheme;
  onClose: () => void;
  onSelectNearby: (place: NearbyPlaceSummary) => void;
  onUpdated: () => void;
  onDeleted: () => void;
}) {
  const imageInput = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [place, setPlace] = useState<PlaceDetail | null>(null);
  const [values, setValues] = useState<FormValues | null>(null);
  const [nearby, setNearby] = useState<NearbyPlaceSummary[]>([]);
  const [newVisitDate, setNewVisitDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [confirmDeletePlace, setConfirmDeletePlace] = useState(false);
  const [confirmDeleteAlbumId, setConfirmDeleteAlbumId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [regionNotice, setRegionNotice] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [captionDraft, setCaptionDraft] = useState('');
  const [takenAtDraft, setTakenAtDraft] = useState('');

  // True while switching between places in-place so we keep the current layout height with zero flash.
  const isSwitching = place !== null && place.id !== placeId;

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const data = await getJson<PlaceDetail>(`${API_URL}/places/${placeId}`, signal);
      setPlace(data);
      setValues(fromPlace(data));
      return data;
    },
    [placeId],
  );

  useEffect(() => {
    const controller = new AbortController();
    getJson<PlaceDetail>(`${API_URL}/places/${placeId}`, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return null;
        setPlace(data);
        setValues(fromPlace(data));
        setConfirmDeletePlace(false);
        setConfirmDeleteAlbumId(null);
        setEditingId(null);
        setNewVisitDate('');
        setError(null);
        setRegionNotice(null);
        setLoading(false);
        if (imageInput.current) imageInput.current.value = '';
        scrollContainerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
        return findNearbyPlaces(
          { lng: data.longitude, lat: data.latitude, radiusKm: 100, limit: 8 },
          controller.signal,
        ).catch(() => [] as NearbyPlaceSummary[]);
      })
      .then((nearbyList) => {
        if (controller.signal.aborted || !nearbyList) return;
        setNearby(nearbyList.filter((item) => item.id !== placeId).slice(0, 6));
      })
      .catch((cause) => {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setError(cause instanceof Error ? cause.message : 'Unable to load place details.');
        setLoading(false);
      });
    return () => controller.abort();
  }, [placeId]);

  const update = <K extends keyof FormValues>(key: K, value: FormValues[K]) =>
    setValues((current) => (current ? { ...current, [key]: value } : current));

  const reload = async () => {
    try {
      await load();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to refresh place.');
    }
  };

  async function addVisit() {
    if (!newVisitDate) return setError('Choose a visit date.');
    setError(null);
    try {
      await sendJson<Visit>(`${API_URL}/places/${placeId}/visits`, 'POST', {
        visit_date: newVisitDate,
      });
      setNewVisitDate('');
      await reload();
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to add visit.');
    }
  }

  async function removeVisit(visitId: string) {
    setError(null);
    try {
      await sendJson<void>(`${API_URL}/places/${placeId}/visits/${visitId}`, 'DELETE');
      await reload();
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to remove visit.');
    }
  }

  async function save(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!values || !place || isSwitching) return;
    if (!values.name.trim()) return setError('Place name is required.');
    if (!values.longitude.trim() || !values.latitude.trim()) {
      return setError('Coordinates are required.');
    }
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
      return setError('Coordinates are invalid.');
    }
    setSaving(true);
    setError(null);
    setRegionNotice(null);
    try {
      const coordsChanged = longitude !== place.longitude || latitude !== place.latitude;
      const patchBody: Record<string, unknown> = {
        name: values.name.trim(),
        longitude,
        latitude,
        status: values.status,
        description: values.description.trim() || null,
      };
      let lookupFallbackNote: string | null = null;
      if (coordsChanged) {
        try {
          const matched = await getJson<GeoLookupResult>(
            `${API_URL}/geo/lookup?lng=${encodeURIComponent(longitude)}&lat=${encodeURIComponent(latitude)}`,
          );
          if (matched.country_iso) {
            patchBody.country_name = matched.country_name;
            patchBody.country_iso = matched.country_iso;
            patchBody.province_name = matched.province_name || matched.country_name;
            patchBody.province_code = matched.province_code || `${matched.country_iso}-00`;
          }
        } catch {
          lookupFallbackNote =
            'Coordinates saved, but they fell outside land boundaries—existing country and province were kept.';
        }
      }
      const updated = await sendJson<PlaceDetail>(`${API_URL}/places/${placeId}`, 'PATCH', patchBody);
      setPlace(updated);
      setValues(fromPlace(updated));
      setRegionNotice(lookupFallbackNote);
      if (coordsChanged) {
        const nearbyList = await findNearbyPlaces({
          lng: updated.longitude,
          lat: updated.latitude,
          radiusKm: 100,
          limit: 8,
        }).catch(() => [] as NearbyPlaceSummary[]);
        setNearby(nearbyList.filter((item) => item.id !== placeId).slice(0, 6));
      }
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save place.');
    } finally {
      setSaving(false);
    }
  }

  async function removePlace() {
    if (isSwitching) return;
    setSaving(true);
    setError(null);
    try {
      await sendJson<void>(`${API_URL}/places/${placeId}`, 'DELETE');
      onDeleted();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to delete place.');
      setSaving(false);
      setConfirmDeletePlace(false);
    }
  }

  async function uploadImages() {
    const files = imageInput.current?.files;
    if (!files?.length) return setError('Choose at least one image.');
    setUploading(true);
    setError(null);
    let uploadedCount = 0;
    try {
      for (const image of Array.from(files)) {
        await uploadPlaceImage(placeId, image);
        uploadedCount += 1;
      }
      if (imageInput.current) imageInput.current.value = '';
      await reload();
      onUpdated();
    } catch (cause) {
      if (uploadedCount > 0) {
        await reload();
        onUpdated();
      }
      setError(cause instanceof Error ? cause.message : 'Unable to upload images.');
    } finally {
      setUploading(false);
    }
  }

  async function deleteImage(albumId: string) {
    setError(null);
    try {
      await sendJson<void>(`${API_URL}/places/${placeId}/albums/${albumId}`, 'DELETE');
      setConfirmDeleteAlbumId(null);
      await reload();
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to delete image.');
    }
  }

  async function setCover(imageUrl: string | null) {
    setError(null);
    try {
      await sendJson<PlaceDetail>(`${API_URL}/places/${placeId}`, 'PATCH', {
        cover_image: imageUrl,
      });
      await reload();
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to update cover image.');
    }
  }

  function startEdit(album: Album) {
    setEditingId(album.id);
    setCaptionDraft(album.caption ?? '');
    setTakenAtDraft(album.taken_at ?? '');
  }

  async function saveAlbum(albumId: string) {
    setError(null);
    try {
      await sendJson<Album>(`${API_URL}/places/${placeId}/albums/${albumId}`, 'PATCH', {
        caption: captionDraft.trim() || null,
        taken_at: takenAtDraft || null,
      });
      setEditingId(null);
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save photo info.');
    }
  }

  if (loading && !place) {
    const previewStatusColor = initialPlace
      ? getStatusColor(initialPlace.status, theme)
      : undefined;
    return (
      <section
        role="dialog"
        aria-label="Place details"
        className="flex flex-col max-h-[min(74vh,calc(100dvh-196px))] md:max-h-[min(74vh,calc(100dvh-156px))]"
      >
        <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--border)] px-5 py-3.5">
          {initialPlace ? (
            <div className="min-w-0">
              <h2 className="font-[family-name:var(--font-display)] text-[1.3125rem] font-semibold leading-tight tracking-[-0.02em] text-[var(--text)] break-words">
                {initialPlace.name}
              </h2>
              <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--text-sm)] text-[var(--text-muted)]">
                <span>
                  {initialPlace.province}, {initialPlace.country}
                </span>
                <span className="inline-flex items-center gap-1.5 text-[var(--text)] font-medium">
                  <i
                    aria-hidden="true"
                    className="h-2 w-2 rounded-full shrink-0"
                    style={{ backgroundColor: previewStatusColor }}
                  />
                  {PLACE_STATUS_LABELS[initialPlace.status] ?? initialPlace.status}
                </span>
              </p>
            </div>
          ) : (
            <span className="text-[length:var(--text-body)] text-[var(--text-muted)]">
              Loading place details...
            </span>
          )}
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close panel">
            <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
            </svg>
          </Button>
        </header>
        <div className="px-5 py-6 text-[length:var(--text-sm)] text-[var(--text-muted)]">
          Loading place details...
        </div>
      </section>
    );
  }

  if (!place || !values) {
    return (
      <section
        role="dialog"
        aria-label="Place details"
        className="flex flex-col gap-4 p-5 max-h-[min(74vh,calc(100dvh-196px))] md:max-h-[min(74vh,calc(100dvh-156px))]"
      >
        <div className="flex items-center justify-between">
          <p role="alert" className="text-[length:var(--text-body)] text-[var(--danger)]">
            {error || 'Place details unavailable.'}
          </p>
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close panel">
            <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
            </svg>
          </Button>
        </div>
      </section>
    );
  }

  const coverSrc = resolveImageUrl(place.cover_image);
  const statusColor = getStatusColor(place.status, theme);

  return (
    <section
      role="dialog"
      aria-label="Place details"
      className="flex flex-col max-h-[min(74vh,calc(100dvh-196px))] md:max-h-[min(74vh,calc(100dvh-156px))]"
    >
      <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--border)] px-5 py-3.5">
        <div
          className={`min-w-0 transition-opacity duration-[160ms] ${
            isSwitching ? 'opacity-65' : 'opacity-100'
          }`}
        >
          <h2 className="font-[family-name:var(--font-display)] text-[1.3125rem] font-semibold leading-tight tracking-[-0.02em] text-[var(--text)] break-words">
            {place.name}
          </h2>
          <p className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[length:var(--text-sm)] text-[var(--text-muted)]">
            <span>
              {place.province}, {place.country}
            </span>
            <span className="inline-flex items-center gap-1.5 text-[var(--text)] font-medium">
              <i
                aria-hidden="true"
                className="h-2 w-2 rounded-full shrink-0"
                style={{ backgroundColor: statusColor }}
              />
              {PLACE_STATUS_LABELS[place.status] ?? place.status}
            </span>
          </p>
        </div>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close place details">
          <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
          </svg>
        </Button>
      </header>

      <div
        ref={scrollContainerRef}
        className={`min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-5 transition-opacity duration-[160ms] ${
          isSwitching ? 'opacity-60 pointer-events-none' : 'opacity-100'
        }`}
      >
        {coverSrc && (
          <div className="relative h-48 overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]">
            <Image src={coverSrc} alt={`${place.name} cover`} fill unoptimized sizes="460px" className="object-cover" />
            <Button
              variant="secondary"
              size="sm"
              className="absolute right-2.5 bottom-2.5"
              onClick={() => void setCover(null)}
            >
              Clear cover
            </Button>
          </div>
        )}

        <form onSubmit={save} className="grid gap-4">
          <FieldLabel>
            Name
            <Input
              value={values.name}
              onChange={(event) => update('name', event.target.value)}
              maxLength={300}
              required
            />
          </FieldLabel>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <FieldLabel>
              Longitude
              <Input
                value={values.longitude}
                onChange={(event) => update('longitude', event.target.value)}
                inputMode="decimal"
                className="tabular-nums"
              />
            </FieldLabel>
            <FieldLabel>
              Latitude
              <Input
                value={values.latitude}
                onChange={(event) => update('latitude', event.target.value)}
                inputMode="decimal"
                className="tabular-nums"
              />
            </FieldLabel>
            <FieldLabel>
              Status
              <Select
                value={values.status}
                onChange={(event) => update('status', event.target.value as PlaceStatus)}
              >
                {PLACE_STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </Select>
            </FieldLabel>
          </div>

          <FieldLabel>
            Description
            <Textarea
              rows={3}
              maxLength={5000}
              value={values.description}
              onChange={(event) => update('description', event.target.value)}
            />
          </FieldLabel>

          {regionNotice && (
            <p role="status" className="text-[length:var(--text-sm)] text-[var(--text-muted)]">
              {regionNotice}
            </p>
          )}

          {error && (
            <p role="alert" className="text-[length:var(--text-sm)] text-[var(--danger)]">
              {error}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" disabled={saving || isSwitching}>
              {saving ? 'Saving...' : 'Save changes'}
            </Button>
            {confirmDeletePlace ? (
              <>
                <Button
                  variant="danger"
                  onClick={() => void removePlace()}
                  disabled={saving || isSwitching}
                >
                  Confirm delete
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => setConfirmDeletePlace(false)}
                  disabled={saving || isSwitching}
                >
                  Cancel
                </Button>
              </>
            ) : (
              <Button
                variant="dangerGhost"
                onClick={() => setConfirmDeletePlace(true)}
                disabled={saving || isSwitching}
              >
                Delete place
              </Button>
            )}
          </div>
        </form>

        <section className="border-t border-[var(--border)] pt-5 space-y-3">
          <h3 className="text-[length:var(--text-heading)] font-semibold text-[var(--text)]">
            Visits <span className="tabular-nums text-[var(--text-muted)] font-normal">({place.visits.length})</span>
          </h3>
          {place.status === 'wishlist' ? (
            <p className="text-[length:var(--text-sm)] text-[var(--text-muted)]">
              Change status from Wishlist before logging visit dates.
            </p>
          ) : (
            <div className="flex gap-2">
              <Input
                type="date"
                value={newVisitDate}
                onChange={(event) => setNewVisitDate(event.target.value)}
                className="tabular-nums flex-1"
              />
              <Button variant="secondary" onClick={() => void addVisit()}>
                Add visit
              </Button>
            </div>
          )}
          {place.visits.length > 0 && (
            <ul className="divide-y divide-[var(--border)] border-t border-[var(--border)]">
              {place.visits.map((visit) => (
                <li
                  key={visit.id}
                  className="flex items-center justify-between py-2 text-[length:var(--text-body)] tabular-nums"
                >
                  <span>{visit.visit_date}</span>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="text-[var(--text-muted)] hover:text-[var(--danger)]"
                    aria-label={`Remove visit ${visit.visit_date}`}
                    onClick={() => void removeVisit(visit.id)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="border-t border-[var(--border)] pt-5 space-y-3">
          <h3 className="text-[length:var(--text-heading)] font-semibold text-[var(--text)]">
            Photos <span className="tabular-nums text-[var(--text-muted)] font-normal">({place.albums.length})</span>
          </h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto]">
            <Input
              ref={imageInput}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/gif"
              multiple
              className="h-auto py-1.5"
            />
            <Button variant="secondary" onClick={() => void uploadImages()} disabled={uploading}>
              {uploading ? 'Uploading...' : 'Upload'}
            </Button>
          </div>
          {place.albums.length > 0 && (
            <div className="grid grid-cols-2 gap-3 pt-1">
              {place.albums.map((album) => {
                const src = resolveImageUrl(album.image_url);
                const isCover = place.cover_image === album.image_url;
                return (
                  <figure
                    key={album.id}
                    className={`overflow-hidden rounded-xl border bg-[var(--surface-muted)] ${
                      isCover ? 'border-[var(--accent)]' : 'border-[var(--border)]'
                    }`}
                  >
                    <div className="relative aspect-[4/3] w-full">
                      {src ? (
                        <Image
                          src={src}
                          alt={album.caption || place.name}
                          fill
                          unoptimized
                          sizes="180px"
                          className="object-cover"
                        />
                      ) : (
                        <span className="flex h-full items-center justify-center p-2 text-[length:var(--text-sm)] text-[var(--text-muted)]">
                          Invalid image URL
                        </span>
                      )}
                    </div>
                    {(album.caption || album.taken_at) && editingId !== album.id && (
                      <figcaption className="grid gap-0.5 px-2.5 py-2 text-[length:var(--text-sm)]">
                        {album.caption && (
                          <span className="text-[var(--text)] leading-snug">{album.caption}</span>
                        )}
                        {album.taken_at && (
                          <span className="tabular-nums text-[var(--text-muted)]">
                            {album.taken_at}
                          </span>
                        )}
                      </figcaption>
                    )}
                    {editingId === album.id ? (
                      <div className="grid gap-2 border-t border-[var(--border)] p-2.5">
                        <Input
                          value={captionDraft}
                          onChange={(event) => setCaptionDraft(event.target.value)}
                          maxLength={500}
                          placeholder="Caption"
                        />
                        <Input
                          type="date"
                          value={takenAtDraft}
                          onChange={(event) => setTakenAtDraft(event.target.value)}
                          className="tabular-nums"
                        />
                        <div className="flex gap-1.5">
                          <Button size="sm" onClick={() => void saveAlbum(album.id)}>
                            Save
                          </Button>
                          <Button variant="ghost" size="sm" onClick={() => setEditingId(null)}>
                            Cancel
                          </Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap gap-1 border-t border-[var(--border)] p-1.5">
                        {!isCover && (
                          <Button variant="ghost" size="sm" onClick={() => void setCover(album.image_url)}>
                            Cover
                          </Button>
                        )}
                        <Button variant="ghost" size="sm" onClick={() => startEdit(album)}>
                          Edit
                        </Button>
                        {confirmDeleteAlbumId === album.id ? (
                          <>
                            <Button
                              variant="danger"
                              size="sm"
                              onClick={() => void deleteImage(album.id)}
                            >
                              Confirm
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setConfirmDeleteAlbumId(null)}
                            >
                              Cancel
                            </Button>
                          </>
                        ) : (
                          <Button
                            variant="ghost"
                            size="sm"
                            className="text-[var(--danger)]"
                            onClick={() => setConfirmDeleteAlbumId(album.id)}
                          >
                            Delete
                          </Button>
                        )}
                      </div>
                    )}
                  </figure>
                );
              })}
            </div>
          )}
        </section>

        {nearby.length > 0 && (
          <section className="border-t border-[var(--border)] pt-5 space-y-2.5">
            <h3 className="text-[length:var(--text-heading)] font-semibold text-[var(--text)]">
              Nearby places
            </h3>
            <ul className="divide-y divide-[var(--border)]">
              {nearby.map((item) => (
                <li key={item.id}>
                  <button
                    type="button"
                    onClick={() => onSelectNearby(item)}
                    className="flex w-full items-center justify-between gap-3 py-2.5 text-left cursor-pointer transition-colors duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] hover:text-[var(--accent)]"
                  >
                    <span className="min-w-0 truncate text-[length:var(--text-body)] font-medium">
                      {item.name}
                    </span>
                    <span className="shrink-0 tabular-nums text-[length:var(--text-sm)] text-[var(--text-muted)]">
                      {item.distance_km.toFixed(1)} km
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </section>
  );
}
