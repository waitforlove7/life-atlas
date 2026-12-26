'use client';

import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { FieldLabel, Input, Select, Textarea } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import {
  API_URL,
  PLACE_STATUS_OPTIONS,
  generateAiRecap,
  getAiStatus,
  getCountriesGeoJson,
  getJson,
  sendJson,
  streamAiChat,
  type ActionProposal,
  type AiChatHistoryMessage,
  type AiRecapResponse,
  type AiStatus,
  type BoundaryCollection,
  type CreatePlaceProposalData,
  type GeoLookupResult,
  type PlaceDetail,
  type PlaceStatus,
  type ToolCallTrace,
} from '@/lib/atlas';

type AssistantMode = 'chat' | 'recap';
type RecapLanguage = 'en' | 'zh';

interface ChatTurn {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  degraded?: boolean;
  highlightPlaceIds?: string[];
  proposals?: ActionProposal[];
  toolCalls?: ToolCallTrace[];
  activeTool?: string | null;
  streaming?: boolean;
  aborted?: boolean;
  error?: boolean;
}

const TOOL_PROGRESS_LABELS: Record<string, string> = {
  search_places: 'Searching your places',
  get_place_detail: 'Reading place details',
  find_nearby_places: 'Checking nearby places',
  get_atlas_summary: 'Checking atlas summary',
  get_visit_timeline: 'Reading visit timeline',
  get_status_breakdown: 'Checking status breakdown',
  propose_create_place: 'Preparing place proposal',
  propose_add_visit: 'Preparing visit proposal',
};

function formatToolLabel(name: string): string {
  return TOOL_PROGRESS_LABELS[name] ?? `Running ${name}`;
}

interface CountryOption {
  iso: string;
  name: string;
}

interface ProvinceOption {
  code: string;
  name: string;
}

const MODE_OPTIONS = [
  { value: 'chat', label: 'Chat' },
  { value: 'recap', label: 'Recap' },
] as const;

const LANGUAGE_OPTIONS = [
  { value: 'en', label: 'English' },
  { value: 'zh', label: '中文' },
] as const;

const STARTER_PROMPTS = [
  'Places within 200 km of Paris',
  'Summarize my 2024 visits',
  'Log a visit to Kyoto yesterday',
  '我 2024 年去过哪些地方？',
];

function makeId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function CreatePlaceProposalCard({
  proposal,
  onSaved,
  onDismiss,
}: {
  proposal: Extract<ActionProposal, { kind: 'create_place' }>;
  onSaved: (createdId: string) => void;
  onDismiss: () => void;
}) {
  const [draft, setDraft] = useState<CreatePlaceProposalData>({ ...proposal.data });
  const [lngInput, setLngInput] = useState(
    Number.isFinite(proposal.data.longitude) ? String(proposal.data.longitude) : '',
  );
  const [latInput, setLatInput] = useState(
    Number.isFinite(proposal.data.latitude) ? String(proposal.data.latitude) : '',
  );
  const [saving, setSaving] = useState(false);
  const [matching, setMatching] = useState(false);
  const [status, setStatus] = useState<'pending' | 'saved' | 'dismissed'>('pending');
  const [error, setError] = useState<string | null>(null);
  const [showManualRegion, setShowManualRegion] = useState(
    !proposal.data.country_iso || !proposal.data.province_code,
  );
  const [countries, setCountries] = useState<CountryOption[]>([]);
  const [provinces, setProvinces] = useState<ProvinceOption[]>([]);
  const submittingRef = useRef(false);

  useEffect(() => {
    if (!showManualRegion || countries.length > 0) return;
    let active = true;
    void getCountriesGeoJson()
      .then((data) => {
        if (!active) return;
        const list = data.features
          .map((feature) => ({
            iso: String(feature.properties?.iso_code || ''),
            name: String(feature.properties?.name || ''),
          }))
          .filter((item) => item.iso && item.name)
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
        setCountries(list);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [showManualRegion, countries.length]);

  async function handleManualCountryChange(iso: string) {
    setError(null);
    const matchedCountry = countries.find((item) => item.iso === iso);
    if (!matchedCountry) {
      setProvinces([]);
      setDraft((prev) => ({
        ...prev,
        country_name: null,
        country_iso: null,
        province_name: null,
        province_code: null,
      }));
      return;
    }
    setDraft((prev) => ({
      ...prev,
      country_name: matchedCountry.name,
      country_iso: matchedCountry.iso,
      province_name: null,
      province_code: null,
    }));
    try {
      const data = await getJson<BoundaryCollection>(`/data/admin1/${iso}.geojson`);
      const list = data.features
        .map((feature) => ({
          code: String(feature.properties?.code || ''),
          name: String(feature.properties?.name || ''),
        }))
        .filter((item) => item.code && item.name)
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      setProvinces(list);
      if (list.length === 0) {
        setDraft((prev) => ({
          ...prev,
          province_name: matchedCountry.name,
          province_code: `${matchedCountry.iso}-00`,
        }));
      }
    } catch {
      // Territories without ADM1 GeoJSON files remain selectable via synthetic country-level code.
      const fallback = { code: `${matchedCountry.iso}-00`, name: matchedCountry.name };
      setProvinces([fallback]);
      setDraft((prev) => ({
        ...prev,
        province_name: fallback.name,
        province_code: fallback.code,
      }));
    }
  }

  const update = <K extends keyof CreatePlaceProposalData>(
    key: K,
    value: CreatePlaceProposalData[K],
  ) => setDraft((prev) => ({ ...prev, [key]: value }));

  function parseCoords(): { longitude: number; latitude: number } | null {
    if (!lngInput.trim() || !latInput.trim()) return null;
    const longitude = Number(lngInput);
    const latitude = Number(latInput);
    if (
      !Number.isFinite(longitude) ||
      longitude < -180 ||
      longitude > 180 ||
      !Number.isFinite(latitude) ||
      latitude < -90 ||
      latitude > 90
    ) {
      return null;
    }
    return { longitude, latitude };
  }

  function handleCoordChange(axis: 'longitude' | 'latitude', raw: string) {
    if (axis === 'longitude') {
      setLngInput(raw);
    } else {
      setLatInput(raw);
    }
    setError(null);
    // Clear cached region so edited coordinates are always re-matched via PostGIS.
    setDraft((prev) => ({
      ...prev,
      country_name: null,
      country_iso: null,
      province_name: null,
      province_code: null,
    }));
  }

  async function resolveRegion(
    lng: number,
    lat: number,
    reportErrors = false,
  ): Promise<GeoLookupResult | null> {
    setMatching(true);
    if (reportErrors) setError(null);
    try {
      const matched = await getJson<GeoLookupResult>(
        `${API_URL}/geo/lookup?lng=${encodeURIComponent(lng)}&lat=${encodeURIComponent(lat)}`,
      );
      const resolvedProvinceName = matched.province_name || matched.country_name;
      const resolvedProvinceCode = matched.province_code || `${matched.country_iso}-00`;
      setDraft((prev) => ({
        ...prev,
        longitude: lng,
        latitude: lat,
        country_name: matched.country_name,
        country_iso: matched.country_iso,
        province_name: resolvedProvinceName,
        province_code: resolvedProvinceCode,
      }));
      setShowManualRegion(false);
      return {
        ...matched,
        province_name: resolvedProvinceName,
        province_code: resolvedProvinceCode,
      };
    } catch (cause) {
      setShowManualRegion(true);
      if (reportErrors) {
        setError(
          cause instanceof Error
            ? cause.message
            : 'Coordinates fell outside land boundaries. Choose Country and Province below.',
        );
      }
      return null;
    } finally {
      setMatching(false);
    }
  }

  async function handleConfirm() {
    if (submittingRef.current || status !== 'pending') return;
    if (!draft.name.trim()) return setError('Place name is required.');
    const coords = parseCoords();
    if (!coords) {
      return setError('Enter valid longitude (-180 to 180) and latitude (-90 to 90).');
    }

    submittingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      let countryName = draft.country_name;
      let countryIso = draft.country_iso;
      let provinceName = draft.province_name;
      let provinceCode = draft.province_code;

      if (!countryIso || !countryName || !provinceCode || !provinceName) {
        const matched = await resolveRegion(coords.longitude, coords.latitude);
        if (matched && matched.province_code && matched.province_name) {
          countryName = matched.country_name;
          countryIso = matched.country_iso;
          provinceName = matched.province_name;
          provinceCode = matched.province_code;
        }
      }

      if (!countryIso || !countryName || !provinceCode || !provinceName) {
        setShowManualRegion(true);
        setError('Coordinates fell outside land boundaries. Choose Country and Province below.');
        return;
      }

      const created = await sendJson<PlaceDetail>(`${API_URL}/places`, 'POST', {
        name: draft.name.trim(),
        longitude: coords.longitude,
        latitude: coords.latitude,
        status: draft.status,
        visits:
          draft.status !== 'wishlist' && draft.visit_date ? [draft.visit_date] : [],
        description: draft.description?.trim() || null,
        country_name: countryName,
        country_iso: countryIso,
        province_name: provinceName,
        province_code: provinceCode,
      });

      setStatus('saved');
      onSaved(created.id);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to save proposed place.');
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  }

  if (status === 'saved') {
    return (
      <div className="border-l-2 border-[var(--accent)] pl-3 py-1 text-[length:var(--text-sm)] text-[var(--text-muted)]">
        Saved <span className="font-medium text-[var(--text)]">{draft.name}</span> to your atlas.
      </div>
    );
  }

  if (status === 'dismissed') {
    return (
      <div className="border-l-2 border-[var(--border)] pl-3 py-1 text-[length:var(--text-sm)] text-[var(--text-muted)]">
        Dismissed proposal: {proposal.data.name}
      </div>
    );
  }

  const regionLabel = [draft.province_name, draft.country_name].filter(Boolean).join(', ');

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-4 space-y-3">
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-[length:var(--text-body)] font-semibold text-[var(--text)]">
            Proposed new place
          </p>
          <p className="text-[length:var(--text-sm)] text-[var(--text-muted)]">
            {proposal.summary}
          </p>
        </div>
      </div>

      <div className="grid gap-3">
        <FieldLabel>
          Name
          <Input
            value={draft.name}
            onChange={(event) => update('name', event.target.value)}
            maxLength={300}
            className="bg-[var(--surface-solid)]"
          />
        </FieldLabel>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          <FieldLabel>
            Status
            <Select
              value={draft.status}
              onChange={(event) => {
                const nextStatus = event.target.value as PlaceStatus;
                setDraft((prev) => ({
                  ...prev,
                  status: nextStatus,
                  visit_date: nextStatus === 'wishlist' ? null : prev.visit_date,
                }));
              }}
              className="bg-[var(--surface-solid)]"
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
              value={draft.visit_date ?? ''}
              onChange={(event) => update('visit_date', event.target.value || null)}
              disabled={draft.status === 'wishlist'}
              className="tabular-nums bg-[var(--surface-solid)]"
            />
          </FieldLabel>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <FieldLabel>
            Longitude
            <Input
              inputMode="decimal"
              value={lngInput}
              onChange={(event) => handleCoordChange('longitude', event.target.value)}
              className="tabular-nums bg-[var(--surface-solid)]"
            />
          </FieldLabel>
          <FieldLabel>
            Latitude
            <Input
              inputMode="decimal"
              value={latInput}
              onChange={(event) => handleCoordChange('latitude', event.target.value)}
              className="tabular-nums bg-[var(--surface-solid)]"
            />
          </FieldLabel>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[length:var(--text-sm)] text-[var(--text-muted)]">
          <span>{regionLabel || 'Region will be matched on save'}</span>
          <div className="flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => setShowManualRegion((prev) => !prev)}
              disabled={matching || saving}
            >
              {showManualRegion ? 'Hide region' : 'Choose region'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                const coords = parseCoords();
                if (!coords) {
                  setError('Enter valid longitude (-180 to 180) and latitude (-90 to 90).');
                  return;
                }
                void resolveRegion(coords.longitude, coords.latitude, true);
              }}
              disabled={matching || saving}
            >
              {matching ? 'Matching...' : 'Match coordinates'}
            </Button>
          </div>
        </div>

        {showManualRegion && (
          <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            <FieldLabel>
              Country
              <Select
                value={draft.country_iso ?? ''}
                onChange={(event) => void handleManualCountryChange(event.target.value)}
                className="bg-[var(--surface-solid)]"
              >
                <option value="">Choose country</option>
                {countries.map((item) => (
                  <option key={item.iso} value={item.iso}>
                    {item.name}
                  </option>
                ))}
              </Select>
            </FieldLabel>
            <FieldLabel>
              Province / State
              <Select
                value={draft.province_code ?? ''}
                onChange={(event) => {
                  const matched = provinces.find((item) => item.code === event.target.value);
                  setDraft((prev) => ({
                    ...prev,
                    province_code: matched?.code ?? null,
                    province_name: matched?.name ?? null,
                  }));
                }}
                disabled={!draft.country_iso}
                className="bg-[var(--surface-solid)]"
              >
                <option value="">Choose province</option>
                {provinces.map((item) => (
                  <option key={item.code} value={item.code}>
                    {item.name}
                  </option>
                ))}
              </Select>
            </FieldLabel>
          </div>
        )}

        <FieldLabel>
          Description
          <Textarea
            rows={2}
            value={draft.description ?? ''}
            onChange={(event) => update('description', event.target.value || null)}
            className="bg-[var(--surface-solid)]"
          />
        </FieldLabel>
      </div>

      {error && (
        <p role="alert" className="text-[length:var(--text-sm)] text-[var(--danger)]">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2 pt-1">
        <Button onClick={() => void handleConfirm()} disabled={saving}>
          {saving ? 'Saving...' : 'Confirm and save'}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            setStatus('dismissed');
            onDismiss();
          }}
          disabled={saving}
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}

function AddVisitProposalCard({
  proposal,
  onSaved,
  onDismiss,
}: {
  proposal: Extract<ActionProposal, { kind: 'add_visit' }>;
  onSaved: () => void;
  onDismiss: () => void;
}) {
  const [visitDate, setVisitDate] = useState(proposal.data.visit_date);
  const [saving, setSaving] = useState(false);
  const [status, setStatus] = useState<'pending' | 'saved' | 'dismissed'>('pending');
  const [error, setError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  async function handleConfirm() {
    if (submittingRef.current || status !== 'pending') return;
    if (!visitDate) return setError('Visit date is required.');
    submittingRef.current = true;
    setSaving(true);
    setError(null);
    try {
      await sendJson(`${API_URL}/places/${proposal.data.place_id}/visits`, 'POST', {
        visit_date: visitDate,
      });
      setStatus('saved');
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to log visit.');
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  }

  if (status === 'saved') {
    return (
      <div className="border-l-2 border-[var(--accent)] pl-3 py-1 text-[length:var(--text-sm)] text-[var(--text-muted)]">
        Logged visit to <span className="font-medium text-[var(--text)]">{proposal.data.place_name}</span> on{' '}
        <span className="tabular-nums">{visitDate}</span>.
      </div>
    );
  }

  if (status === 'dismissed') {
    return (
      <div className="border-l-2 border-[var(--border)] pl-3 py-1 text-[length:var(--text-sm)] text-[var(--text-muted)]">
        Dismissed visit proposal for {proposal.data.place_name}
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)] p-4 space-y-3">
      <div>
        <p className="text-[length:var(--text-body)] font-semibold text-[var(--text)]">
          Proposed visit for {proposal.data.place_name}
        </p>
        <p className="text-[length:var(--text-sm)] text-[var(--text-muted)]">
          {proposal.summary}
        </p>
      </div>

      <FieldLabel>
        Visit date
        <Input
          type="date"
          value={visitDate}
          onChange={(event) => setVisitDate(event.target.value)}
          className="tabular-nums bg-[var(--surface-solid)]"
        />
      </FieldLabel>

      {error && (
        <p role="alert" className="text-[length:var(--text-sm)] text-[var(--danger)]">
          {error}
        </p>
      )}

      <div className="flex items-center gap-2 pt-1">
        <Button onClick={() => void handleConfirm()} disabled={saving}>
          {saving ? 'Saving...' : 'Confirm and save'}
        </Button>
        <Button
          variant="ghost"
          onClick={() => {
            setStatus('dismissed');
            onDismiss();
          }}
          disabled={saving}
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}

export interface AssistantDrawerProps {
  open: boolean;
  onClose: () => void;
  countryIso: string;
  provinceCode: string;
  highlightedPlaceIds: string[];
  onHighlightPlaces: (ids: string[]) => void;
  onClearHighlights: () => void;
  onMutated: () => void | Promise<void>;
}

export default function AssistantDrawer({
  open,
  onClose,
  countryIso,
  provinceCode,
  highlightedPlaceIds,
  onHighlightPlaces,
  onClearHighlights,
  onMutated,
}: AssistantDrawerProps) {
  const [mode, setMode] = useState<AssistantMode>('chat');
  const [aiStatus, setAiStatus] = useState<AiStatus | null>(null);

  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [input, setInput] = useState('');
  const [sending, setSending] = useState(false);

  const [recapLanguage, setRecapLanguage] = useState<RecapLanguage>('en');
  const [recapYear, setRecapYear] = useState('');
  const [recapCountry, setRecapCountry] = useState('');
  const [countries, setCountries] = useState<CountryOption[]>([]);
  const [recapLoading, setRecapLoading] = useState(false);
  const [recapError, setRecapError] = useState<string | null>(null);
  const [recap, setRecap] = useState<AiRecapResponse | null>(null);

  const scrollEndRef = useRef<HTMLDivElement>(null);
  const fetchedStatusRef = useRef(false);
  const streamAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      streamAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!open || fetchedStatusRef.current) return;
    const controller = new AbortController();
    getAiStatus(controller.signal)
      .then((nextStatus) => {
        if (!controller.signal.aborted) {
          fetchedStatusRef.current = true;
          setAiStatus(nextStatus);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setAiStatus({
            configured: false,
            provider: null,
            model: null,
            message: 'Unable to check assistant configuration right now.',
          });
        }
      });
    return () => controller.abort();
  }, [open]);

  useEffect(() => {
    if (!open || mode !== 'recap' || countries.length > 0) return;
    let active = true;
    void getCountriesGeoJson()
      .then((data) => {
        if (!active) return;
        const list = data.features
          .map((feature) => ({
            iso: String(feature.properties?.iso_code || ''),
            name: String(feature.properties?.name || ''),
          }))
          .filter((item) => item.iso && item.name)
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
        setCountries(list);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [open, mode, countries.length]);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({
      behavior: sending ? 'auto' : 'smooth',
      block: 'end',
    });
  }, [turns, sending]);

  function handleShowOnMap(ids: string[]) {
    onHighlightPlaces(ids);
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      onClose();
    }
  }

  function stopStreaming() {
    streamAbortRef.current?.abort();
  }

  async function submitPrompt(rawText: string) {
    const trimmed = rawText.trim();
    if (!trimmed || sending) return;

    const history: AiChatHistoryMessage[] = turns
      .filter(
        (turn) => !turn.error && !turn.streaming && !turn.aborted && turn.content.trim().length > 0,
      )
      .slice(-12)
      .map((turn) => ({ role: turn.role, content: turn.content }));

    const userTurn: ChatTurn = { id: makeId(), role: 'user', content: trimmed };
    const assistantId = makeId();
    const placeholderTurn: ChatTurn = {
      id: assistantId,
      role: 'assistant',
      content: '',
      toolCalls: [],
      activeTool: null,
      streaming: true,
    };
    setTurns((prev) => [...prev, userTurn, placeholderTurn]);
    setInput('');
    setSending(true);

    const controller = new AbortController();
    streamAbortRef.current = controller;

    const patchAssistant = (updater: (turn: ChatTurn) => ChatTurn) => {
      setTurns((prev) =>
        prev.map((turn) => (turn.id === assistantId ? updater(turn) : turn)),
      );
    };

    try {
      const response = await streamAiChat(
        {
          message: trimmed,
          history,
          map_context: {
            country_iso: countryIso || null,
            province_code: provinceCode || null,
            highlighted_ids: highlightedPlaceIds,
          },
        },
        (event) => {
          if (event.type === 'tool_start') {
            patchAssistant((turn) => ({
              ...turn,
              content: '',
              activeTool: event.name,
            }));
          } else if (event.type === 'tool_end') {
            patchAssistant((turn) => ({
              ...turn,
              activeTool: null,
              toolCalls: [...(turn.toolCalls ?? []), event.trace],
            }));
          } else if (event.type === 'delta') {
            patchAssistant((turn) => ({
              ...turn,
              content: turn.content + event.content,
            }));
          } else if (event.type === 'done') {
            patchAssistant((turn) => ({
              ...turn,
              content: event.response.reply,
              degraded: event.response.degraded,
              highlightPlaceIds: event.response.highlight_place_ids,
              proposals: event.response.proposals,
              toolCalls: event.response.tool_calls,
              activeTool: null,
              streaming: false,
            }));
          }
        },
        controller.signal,
      );

      patchAssistant((turn) => ({
        ...turn,
        content: response.reply,
        degraded: response.degraded,
        highlightPlaceIds: response.highlight_place_ids,
        proposals: response.proposals,
        toolCalls: response.tool_calls,
        activeTool: null,
        streaming: false,
      }));
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') {
        setTurns((prev) =>
          prev.flatMap((turn) => {
            if (turn.id !== assistantId) return [turn];
            if (!turn.content.trim() && (!turn.toolCalls || turn.toolCalls.length === 0)) {
              return [];
            }
            return [{ ...turn, activeTool: null, streaming: false, aborted: true }];
          }),
        );
      } else {
        patchAssistant((turn) => ({
          ...turn,
          content:
            cause instanceof Error ? cause.message : 'Unable to reach the assistant right now.',
          activeTool: null,
          streaming: false,
          error: true,
        }));
      }
    } finally {
      if (streamAbortRef.current === controller) {
        streamAbortRef.current = null;
      }
      setSending(false);
    }
  }

  async function handleGenerateRecap(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (recapLoading) return;
    setRecapLoading(true);
    setRecapError(null);
    const parsedYear = recapYear.trim() ? Number(recapYear.trim()) : null;
    if (parsedYear !== null && (!Number.isInteger(parsedYear) || parsedYear < 1900 || parsedYear > 2100)) {
      setRecapLoading(false);
      setRecapError('Enter a valid year between 1900 and 2100.');
      return;
    }

    try {
      const result = await generateAiRecap({
        year: parsedYear,
        country_iso: recapCountry || null,
        language: recapLanguage,
      });
      setRecap(result);
    } catch (cause) {
      setRecapError(cause instanceof Error ? cause.message : 'Unable to generate recap.');
    } finally {
      setRecapLoading(false);
    }
  }

  return (
    <section
      role="dialog"
      aria-label="Atlas assistant"
      aria-hidden={!open}
      inert={!open}
      className="flex flex-col max-h-[min(74vh,calc(100dvh-196px))] md:max-h-[min(74vh,calc(100dvh-156px))]"
    >
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-5 py-3.5">
        <div className="min-w-0">
          <h2 className="font-[family-name:var(--font-display)] text-[1.3125rem] font-semibold leading-tight tracking-[-0.02em] text-[var(--text)]">
            Assistant
          </h2>
          <p className="mt-0.5 text-[length:var(--text-sm)] text-[var(--text-muted)]">
            Ask in English or 中文. Changes require your confirmation.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <SegmentedControl
            ariaLabel="Assistant view"
            value={mode}
            options={MODE_OPTIONS}
            onChange={setMode}
          />
          <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close assistant">
            <svg viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6">
              <path d="M4 4l8 8M12 4l-8 8" strokeLinecap="round" />
            </svg>
          </Button>
        </div>
      </header>

      {aiStatus && !aiStatus.configured && (
        <div className="shrink-0 border-b border-[var(--border)] bg-[var(--surface-muted)] px-5 py-3 text-[length:var(--text-sm)] text-[var(--text-muted)]">
          <p className="font-medium text-[var(--text)]">Model provider is not configured</p>
          <p className="mt-0.5 leading-relaxed">
            {aiStatus.message ||
              'Set LLM_BASE_URL, LLM_API_KEY, and LLM_MODEL on the API server to enable live chat responses. Recap and atlas fallback lookups remain available.'}
          </p>
        </div>
      )}

      {mode === 'chat' ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-5">
            {turns.length === 0 ? (
              <div className="space-y-4">
                <p className="max-w-[54ch] text-[length:var(--text-body)] text-[var(--text-muted)]">
                  Search nearby places, summarize trips by year or country, or propose new entries
                  and visits to review before saving.
                </p>
                <div className="grid gap-2">
                  {STARTER_PROMPTS.map((prompt) => (
                    <button
                      key={prompt}
                      type="button"
                      onClick={() => void submitPrompt(prompt)}
                      className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] px-3.5 py-2.5 text-left text-[length:var(--text-sm)] text-[var(--text)] cursor-pointer transition-[border-color,background-color] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]"
                    >
                      {prompt}
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="divide-y divide-[var(--border)]">
                {turns.map((turn) => (
                  <article key={turn.id} className="py-4 first:pt-0 space-y-3">
                    <p className="text-[length:var(--text-sm)] font-medium text-[var(--text-muted)]">
                      {turn.role === 'user' ? 'You' : 'Assistant'}
                    </p>

                    {turn.streaming && (
                      <div
                        role="status"
                        aria-live="polite"
                        className="space-y-1.5 text-[length:var(--text-sm)] text-[var(--text-muted)]"
                      >
                        {turn.toolCalls && turn.toolCalls.length > 0 && (
                          <ul className="space-y-1 pl-3 border-l border-[var(--border)]">
                            {turn.toolCalls.map((call, idx) => (
                              <li key={`${turn.id}-live-tool-${idx}`}>
                                <span className="font-medium text-[var(--text)]">
                                  {formatToolLabel(call.name)}
                                </span>
                                {' — '}
                                <span>{call.summary}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        {(turn.activeTool || !turn.content) && (
                          <p className="flex items-center gap-2">
                            <span
                              aria-hidden="true"
                              className="inline-block h-2 w-2 rounded-full bg-[var(--accent)] animate-pulse"
                            />
                            <span>
                              {turn.activeTool
                                ? `${formatToolLabel(turn.activeTool)}...`
                                : 'Searching your atlas...'}
                            </span>
                          </p>
                        )}
                      </div>
                    )}

                    {(turn.content || !turn.streaming) && (
                      <p
                        className={`max-w-[65ch] whitespace-pre-wrap text-[length:var(--text-body)] leading-relaxed ${
                          turn.error ? 'text-[var(--danger)]' : 'text-[var(--text)]'
                        }`}
                      >
                        {turn.content}
                      </p>
                    )}

                    {turn.degraded && (
                      <p className="text-[length:var(--text-sm)] text-[var(--text-muted)]">
                        Generated in fallback mode from your saved atlas data.
                      </p>
                    )}

                    {turn.highlightPlaceIds && turn.highlightPlaceIds.length > 0 && (
                      <div className="flex flex-wrap items-center gap-2">
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => handleShowOnMap(turn.highlightPlaceIds!)}
                        >
                          Show on map ({turn.highlightPlaceIds.length})
                        </Button>
                        {highlightedPlaceIds.length > 0 && (
                          <Button variant="ghost" size="sm" onClick={onClearHighlights}>
                            Clear highlight
                          </Button>
                        )}
                      </div>
                    )}

                    {turn.proposals && turn.proposals.length > 0 && (
                      <div className="space-y-3 pt-1">
                        {turn.proposals.map((proposal) =>
                          proposal.kind === 'create_place' ? (
                            <CreatePlaceProposalCard
                              key={proposal.id}
                              proposal={proposal}
                              onSaved={(createdId) => {
                                void Promise.resolve(onMutated()).then(() => {
                                  onHighlightPlaces([createdId]);
                                });
                              }}
                              onDismiss={() => undefined}
                            />
                          ) : (
                            <AddVisitProposalCard
                              key={proposal.id}
                              proposal={proposal}
                              onSaved={() => {
                                onMutated();
                              }}
                              onDismiss={() => undefined}
                            />
                          ),
                        )}
                      </div>
                    )}

                    {!turn.streaming && turn.toolCalls && turn.toolCalls.length > 0 && (
                      <details className="group border-t border-[var(--border)] pt-2.5 text-[length:var(--text-sm)]">
                        <summary className="cursor-pointer list-none font-medium text-[var(--text-muted)] hover:text-[var(--text)]">
                          Tool trace ({turn.toolCalls.length})
                        </summary>
                        <ul className="mt-2 space-y-2 pl-3 border-l border-[var(--border)]">
                          {turn.toolCalls.map((call, idx) => (
                            <li key={`${turn.id}-tool-${idx}`} className="text-[var(--text-muted)]">
                              <div className="flex items-baseline justify-between gap-2">
                                <span className="font-medium text-[var(--text)]">{call.name}</span>
                                {call.result_count !== null && (
                                  <span className="tabular-nums">
                                    {call.result_count} result{call.result_count === 1 ? '' : 's'}
                                  </span>
                                )}
                              </div>
                              <p className="mt-0.5 leading-snug">{call.summary}</p>
                            </li>
                          ))}
                        </ul>
                      </details>
                    )}
                  </article>
                ))}
              </div>
            )}

            <div ref={scrollEndRef} />
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              void submitPrompt(input);
            }}
            className="shrink-0 border-t border-[var(--border)] bg-[var(--surface-solid)] px-5 py-3.5 space-y-2"
          >
            <Textarea
              rows={2}
              value={input}
              onChange={(event) => setInput(event.target.value)}
              onKeyDown={(event) => {
                if (
                  event.key === 'Enter' &&
                  !event.shiftKey &&
                  !event.nativeEvent.isComposing &&
                  event.keyCode !== 229
                ) {
                  event.preventDefault();
                  void submitPrompt(input);
                }
              }}
              placeholder="Ask about places, trips, or log a visit..."
              aria-label="Message assistant"
            />
            <div className="flex items-center justify-between gap-2">
              <span className="text-[length:var(--text-sm)] text-[var(--text-muted)]">
                {aiStatus?.model ? aiStatus.model : 'Press Enter to send'}
              </span>
              <div className="flex items-center gap-2">
                {sending && (
                  <Button variant="secondary" size="sm" onClick={stopStreaming}>
                    Stop
                  </Button>
                )}
                <Button type="submit" disabled={sending || !input.trim()}>
                  {sending ? 'Streaming...' : 'Send'}
                </Button>
              </div>
            </div>
          </form>
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 space-y-5">
          <form onSubmit={handleGenerateRecap} className="space-y-4 border-b border-[var(--border)] pb-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <span className="text-[length:var(--text-sm)] font-medium text-[var(--text-muted)]">
                Language
              </span>
              <SegmentedControl
                ariaLabel="Recap language"
                value={recapLanguage}
                options={LANGUAGE_OPTIONS}
                onChange={setRecapLanguage}
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldLabel>
                Year (optional)
                <Input
                  type="number"
                  min={1900}
                  max={2100}
                  placeholder="All years"
                  value={recapYear}
                  onChange={(event) => setRecapYear(event.target.value)}
                  className="tabular-nums"
                />
              </FieldLabel>
              <FieldLabel>
                Country (optional)
                <Select
                  value={recapCountry}
                  onChange={(event) => setRecapCountry(event.target.value)}
                >
                  <option value="">Worldwide</option>
                  {countries.map((item) => (
                    <option key={item.iso} value={item.iso}>
                      {item.name}
                    </option>
                  ))}
                </Select>
              </FieldLabel>
            </div>

            {recapError && (
              <p role="alert" className="text-[length:var(--text-sm)] text-[var(--danger)]">
                {recapError}
              </p>
            )}

            <Button type="submit" disabled={recapLoading}>
              {recapLoading ? 'Generating...' : 'Generate recap'}
            </Button>
          </form>

          {recap && (
            <article className="space-y-4">
              <h3 className="font-[family-name:var(--font-display)] text-[1.375rem] font-semibold leading-tight tracking-[-0.02em] text-[var(--text)]">
                {recap.title}
              </h3>

              <dl className="flex flex-wrap gap-x-6 gap-y-2 border-y border-[var(--border)] py-3">
                <div>
                  <dt className="text-[length:var(--text-sm)] text-[var(--text-muted)]">Places</dt>
                  <dd className="tabular-nums text-[length:var(--text-heading)] font-semibold text-[var(--text)]">
                    {recap.stats.places}
                  </dd>
                </div>
                <div className="border-l border-[var(--border)] pl-6">
                  <dt className="text-[length:var(--text-sm)] text-[var(--text-muted)]">Visits</dt>
                  <dd className="tabular-nums text-[length:var(--text-heading)] font-semibold text-[var(--text)]">
                    {recap.stats.visits}
                  </dd>
                </div>
                <div className="border-l border-[var(--border)] pl-6">
                  <dt className="text-[length:var(--text-sm)] text-[var(--text-muted)]">
                    Countries
                  </dt>
                  <dd className="tabular-nums text-[length:var(--text-heading)] font-semibold text-[var(--text)]">
                    {recap.stats.countries}
                  </dd>
                </div>
              </dl>

              <p className="max-w-[65ch] whitespace-pre-wrap text-[length:var(--text-body)] leading-relaxed text-[var(--text)]">
                {recap.body}
              </p>

              {recap.degraded && (
                <p className="text-[length:var(--text-sm)] text-[var(--text-muted)]">
                  Summary generated directly from your recorded visits without a live language model.
                </p>
              )}

              {recap.highlight_place_ids.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => handleShowOnMap(recap.highlight_place_ids)}
                  >
                    Show on map ({recap.highlight_place_ids.length})
                  </Button>
                  {highlightedPlaceIds.length > 0 && (
                    <Button variant="ghost" size="sm" onClick={onClearHighlights}>
                      Clear highlight
                    </Button>
                  )}
                </div>
              )}
            </article>
          )}
        </div>
      )}
    </section>
  );
}
