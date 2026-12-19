'use client';

import Image from 'next/image';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  API_URL,
  PLACE_STATUS_OPTIONS,
  getJson,
  resolveImageUrl,
  sendJson,
  uploadPlaceImage,
  type Album,
  type PlaceDetail,
  type PlaceStatus,
  type Visit,
} from '../../lib/atlas';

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
  onClose,
  onUpdated,
  onDeleted,
}: {
  placeId: string;
  onClose: () => void;
  onUpdated: () => void;
  onDeleted: () => void;
}) {
  const imageInput = useRef<HTMLInputElement>(null);
  const [place, setPlace] = useState<PlaceDetail | null>(null);
  const [values, setValues] = useState<FormValues | null>(null);
  const [newVisitDate, setNewVisitDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [confirmDeletePlace, setConfirmDeletePlace] = useState(false);
  const [confirmDeleteAlbumId, setConfirmDeleteAlbumId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [captionDraft, setCaptionDraft] = useState('');
  const [takenAtDraft, setTakenAtDraft] = useState('');

  const load = useCallback(
    async (signal?: AbortSignal) => {
      const data = await getJson<PlaceDetail>(`${API_URL}/places/${placeId}`, signal);
      setPlace(data);
      setValues(fromPlace(data));
    },
    [placeId],
  );

  useEffect(() => {
    const controller = new AbortController();
    getJson<PlaceDetail>(`${API_URL}/places/${placeId}`, controller.signal)
      .then((data) => {
        setPlace(data);
        setValues(fromPlace(data));
      })
      .catch((cause) => {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        setError(cause instanceof Error ? cause.message : 'Unable to load place details.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [placeId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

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
    if (!values) return;
    const longitude = Number(values.longitude);
    const latitude = Number(values.latitude);
    if (!values.name.trim()) return setError('Place name is required.');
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
    try {
      await sendJson<PlaceDetail>(`${API_URL}/places/${placeId}`, 'PATCH', {
        name: values.name.trim(),
        longitude,
        latitude,
        status: values.status,
        description: values.description.trim() || null,
      });
      await reload();
      onUpdated();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save place.');
    } finally {
      setSaving(false);
    }
  }

  async function removePlace() {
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
    try {
      for (const image of Array.from(files)) {
        await uploadPlaceImage(placeId, image);
      }
      if (imageInput.current) imageInput.current.value = '';
      await reload();
      onUpdated();
    } catch (cause) {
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

  if (loading && !place) return <p className="detail-loading">Loading place details...</p>;
  if (!place || !values) return <p className="form-error">{error || 'Place details unavailable.'}</p>;

  const coverSrc = resolveImageUrl(place.cover_image);

  return (
    <>
      <div className="detail-header">
        <div>
          <p className="detail-location">
            {place.province}, {place.country}
          </p>
          <h2 className="detail-name">{place.name}</h2>
          <span className={`status-badge ${place.status}`}>{place.status}</span>
        </div>
        <button className="detail-close" type="button" onClick={onClose} aria-label="Close panel">
          x
        </button>
      </div>

      {coverSrc && (
        <div className="detail-cover">
          <Image src={coverSrc} alt={`${place.name} cover`} fill unoptimized sizes="460px" />
          <button type="button" onClick={() => void setCover(null)}>
            Clear cover
          </button>
        </div>
      )}

      <form className="detail-editor" onSubmit={save}>
        <label>
          Name
          <input
            value={values.name}
            onChange={(event) => update('name', event.target.value)}
            maxLength={300}
            required
          />
        </label>
        <div className="form-grid detail-location-grid">
          <label>
            Longitude
            <input
              value={values.longitude}
              onChange={(event) => update('longitude', event.target.value)}
              inputMode="decimal"
            />
          </label>
          <label>
            Latitude
            <input
              value={values.latitude}
              onChange={(event) => update('latitude', event.target.value)}
              inputMode="decimal"
            />
          </label>
          <label>
            Status
            <select
              value={values.status}
              onChange={(event) => update('status', event.target.value as PlaceStatus)}
            >
              {PLACE_STATUS_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        <section className="detail-visits">
          <h3>Visits ({place.visits.length})</h3>
          {place.status === 'wishlist' ? (
            <p className="detail-hint">Change status from Wishlist before logging visit dates.</p>
          ) : (
            <div className="visit-form-row">
              <input
                type="date"
                value={newVisitDate}
                onChange={(event) => setNewVisitDate(event.target.value)}
              />
              <button type="button" onClick={() => void addVisit()}>
                Add visit
              </button>
            </div>
          )}
          {place.visits.length > 0 && (
            <ul className="visit-dates-list">
              {place.visits.map((visit) => (
                <li key={visit.id}>
                  {visit.visit_date}
                  <button
                    type="button"
                    aria-label={`Remove visit ${visit.visit_date}`}
                    onClick={() => void removeVisit(visit.id)}
                  >
                    x
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>

        <label>
          Description
          <textarea
            rows={3}
            maxLength={5000}
            value={values.description}
            onChange={(event) => update('description', event.target.value)}
          />
        </label>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}

        <div className="detail-actions">
          <button type="submit" disabled={saving}>
            {saving ? 'Saving...' : 'Save changes'}
          </button>
          {confirmDeletePlace ? (
            <>
              <button
                type="button"
                className="danger-solid"
                onClick={() => void removePlace()}
                disabled={saving}
              >
                Confirm delete
              </button>
              <button
                type="button"
                className="secondary-link"
                onClick={() => setConfirmDeletePlace(false)}
                disabled={saving}
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              className="danger-link"
              onClick={() => setConfirmDeletePlace(true)}
              disabled={saving}
            >
              Delete place
            </button>
          )}
        </div>
      </form>

      <section className="detail-photos">
        <h3>Photos ({place.albums.length})</h3>
        <div className="detail-upload">
          <input ref={imageInput} type="file" accept="image/jpeg,image/png,image/webp,image/gif" multiple />
          <button type="button" onClick={() => void uploadImages()} disabled={uploading}>
            {uploading ? 'Uploading...' : 'Upload'}
          </button>
        </div>
        {place.albums.length > 0 && (
          <div className="detail-albums">
            {place.albums.map((album) => {
              const src = resolveImageUrl(album.image_url);
              const isCover = place.cover_image === album.image_url;
              return (
                <figure key={album.id} className={isCover ? 'is-cover' : undefined}>
                  <div className="album-thumb">
                    {src ? (
                      <Image src={src} alt={album.caption || place.name} fill unoptimized sizes="160px" />
                    ) : (
                      <span className="detail-hint">Invalid image URL</span>
                    )}
                  </div>
                  {(album.caption || album.taken_at) && editingId !== album.id && (
                    <figcaption>
                      {album.caption && <span className="album-caption">{album.caption}</span>}
                      {album.taken_at && <span className="album-date">{album.taken_at}</span>}
                    </figcaption>
                  )}
                  {editingId === album.id ? (
                    <div className="album-edit">
                      <input
                        value={captionDraft}
                        onChange={(event) => setCaptionDraft(event.target.value)}
                        maxLength={500}
                        placeholder="Caption"
                      />
                      <input
                        type="date"
                        value={takenAtDraft}
                        onChange={(event) => setTakenAtDraft(event.target.value)}
                      />
                      <button type="button" onClick={() => void saveAlbum(album.id)}>
                        Save
                      </button>
                      <button type="button" onClick={() => setEditingId(null)}>
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="album-controls">
                      {!isCover && (
                        <button type="button" onClick={() => void setCover(album.image_url)}>
                          Cover
                        </button>
                      )}
                      <button type="button" onClick={() => startEdit(album)}>
                        Edit
                      </button>
                      {confirmDeleteAlbumId === album.id ? (
                        <button
                          type="button"
                          className="danger-solid"
                          onClick={() => void deleteImage(album.id)}
                        >
                          Confirm
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="danger-link"
                          onClick={() => setConfirmDeleteAlbumId(album.id)}
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  )}
                </figure>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
