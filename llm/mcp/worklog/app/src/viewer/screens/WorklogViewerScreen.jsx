import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { SessionList } from '../components/SessionList.jsx';
import { SessionDetail } from '../components/SessionDetail.jsx';
import { Dashboard } from '../components/Dashboard.jsx';

const DATE_FILTERS = [
  { key: '24h', label: 'Last 24 hours', hours: 24 },
  { key: '3', label: 'Last 3 days', hours: 72 },
  { key: '7', label: 'Last 7 days', hours: 168 },
  { key: '30', label: 'Last 30 days', hours: 720 },
  { key: 'all', label: 'All-time' },
];
const STATUS_FILTERS = [
  { key: 'all', label: 'All' },
  { key: 'open', label: 'Open' },
  { key: 'closed', label: 'Closed' },
  { key: 'force-closed', label: 'Force-closed' },
];
const DURATION_FILTERS = [
  { key: 'all', label: 'Any duration' },
  { key: 'over-2h', label: 'Over 2 hours' },
];
const SORT_OPTIONS = [
  { key: 'created', label: 'Creation time' },
  { key: 'updated', label: 'Last updated' },
];

function fixedDuration(createdAt, closedAt) {
  const started = Date.parse(createdAt);
  const ended = Date.parse(closedAt);
  if (!Number.isFinite(started) || !Number.isFinite(ended)) return null;
  const seconds = Math.max(0, Math.floor((ended - started) / 1000));
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m ${seconds % 60}s`;
}

function forceClosedProjection(session, forceClosed) {
  if (!session || !forceClosed) return session;
  const closedAt = forceClosed.at;
  return {
    ...session,
    status: 'force-closed',
    closedAt,
    forceClosed,
    duration: fixedDuration(session.createdAt, closedAt) ?? session.duration ?? 'unavailable',
    peers: (session.peers ?? []).map((peer) => {
      const status = peer.status ?? (peer.complete ? 'closed' : 'open');
      const unresolved = status === 'open';
      return {
        ...peer,
        status: unresolved ? 'force-closed' : status,
        closedAt: unresolved ? closedAt : peer.closedAt,
        duration: unresolved
          ? (fixedDuration(peer.createdAt, closedAt) ?? 'unavailable')
          : (peer.duration ?? fixedDuration(peer.createdAt, peer.closedAt) ?? 'unavailable'),
      };
    }),
  };
}

function parseTimestamp(value) {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

function latestEntryTimestamp(session) {
  return (session.entries ?? [])
    .map((entry) => parseTimestamp(entry?.time ?? entry?.timestamp ?? entry?.createdAt))
    .filter((timestamp) => timestamp !== null)
    .reduce((latest, timestamp) => Math.max(latest, timestamp), -Infinity);
}

function durationEndpoint(session, status, now) {
  if (status === 'force-closed') return parseTimestamp(session.forceClosed?.at);
  if (status === 'open') return now;
  if (status !== 'closed') return null;
  const completedAt = parseTimestamp(session.completedAt);
  const latestEntry = latestEntryTimestamp(session);
  const endpoint = Math.max(completedAt ?? -Infinity, latestEntry);
  return Number.isFinite(endpoint) ? endpoint : null;
}

function durationMs(session, now) {
  const started = parseTimestamp(session.createdAt);
  if (started === null) return null;
  const status = session.status ?? (session.complete ? 'closed' : 'open');
  const ended = durationEndpoint(session, status, now);
  return ended === null ? null : Math.max(0, ended - started);
}

export function filterSessions(
  sessions,
  dateFilter,
  statusFilter,
  now = Date.now(),
  forceClosedSessions = {},
  durationFilter = 'all',
) {
  const dateOption = DATE_FILTERS.find((filter) => filter.key === dateFilter);
  const cutoff = dateOption?.hours ? now - dateOption.hours * 60 * 60 * 1000 : null;
  return sessions
    .map((session) => forceClosedProjection(session, forceClosedSessions[session.orchestrationId]))
    .filter((session) => {
      const status = session.status ?? (session.complete ? 'closed' : 'open');
      const statusMatches = statusFilter === 'all' || status === statusFilter;
      if (!statusMatches) return false;
      if (cutoff) {
        const createdAt = Date.parse(session.createdAt);
        if (!Number.isFinite(createdAt) || createdAt < cutoff) return false;
      }
      if (durationFilter === 'over-2h') {
        const duration = durationMs(session, now);
        if (duration === null || duration <= 7_200_000) return false;
      }
      return true;
    });
}

export function sortSessions(sessions, sortFilter) {
  if (sortFilter === 'default') return sessions;
  const field = sortFilter === 'created' ? 'createdAt' : 'updatedAt';
  return [...sessions].sort((a, b) => {
    const aTime = Date.parse(a[field]);
    const bTime = Date.parse(b[field]);
    const aValid = Number.isFinite(aTime);
    const bValid = Number.isFinite(bTime);
    if (aValid !== bValid) return aValid ? -1 : 1;
    if (aValid && aTime !== bTime) return bTime - aTime;
    return a.orchestrationId.localeCompare(b.orchestrationId);
  });
}

function DisclosureSelector({ id, label, value, options, onChange }) {
  const [open, setOpen] = useState(false);
  const menuId = `${id}-menu`;
  return (
    <div className="relative">
      <button
        type="button"
        className="rounded-full border border-slate-300 bg-white px-3 py-1 text-sm font-medium text-slate-700 hover:border-slate-500"
        aria-label={`${label}: ${value.label}`}
        aria-expanded={open}
        aria-controls={menuId}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{value.label}</span>
        <span aria-hidden="true" className="ml-1">
          ▾
        </span>
      </button>
      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label={`${label} options`}
          className="absolute z-10 mt-1 min-w-full rounded-md border border-slate-300 bg-white p-1 shadow-lg"
        >
          <div className="px-2 py-1 text-xs font-semibold text-slate-500">
            {label === 'Sort' ? 'Sort By' : label}
          </div>
          {options.map((option) => (
            <button
              key={option.key}
              type="button"
              role="menuitemradio"
              aria-checked={option.key === value.key}
              className="block w-full whitespace-nowrap rounded px-2 py-1 text-left text-sm hover:bg-slate-100"
              onClick={() => {
                onChange(option.key);
                setOpen(false);
              }}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function WorklogViewerScreen({ client, refreshInterval = 3000 }) {
  const dataFetcher = useMemo(() => () => client.listSessions(), [client]);
  const [state, setState] = useState({
    loading: true,
    error: null,
    data: { sessions: [] },
    selectedId: null,
  });
  const [dateFilter, setDateFilter] = useState('24h');
  const [statusFilter, setStatusFilter] = useState('all');
  const [durationFilter, setDurationFilter] = useState('all');
  const [sortFilter, setSortFilter] = useState('created');
  const [view, setView] = useState('viewer');
  const [details, setDetails] = useState({});
  const [forceClosedSessions, setForceClosedSessions] = useState({});
  const [forceClosing, setForceClosing] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const inFlight = useRef(false);
  const queuedRefresh = useRef(false);
  const refresh = useCallback(
    async (initial = false) => {
      if (inFlight.current) {
        queuedRefresh.current = true;
        return;
      }
      inFlight.current = true;
      setState((current) => ({ ...current, loading: initial, error: null }));
      try {
        const data = await dataFetcher();
        setState((current) => ({
          loading: false,
          error: null,
          data,
          selectedId: data.sessions.some((s) => s.orchestrationId === current.selectedId)
            ? current.selectedId
            : (data.sessions[0]?.orchestrationId ?? null),
        }));
      } catch (error) {
        setState((current) => ({ ...current, loading: false, error: error.message }));
      } finally {
        inFlight.current = false;
        if (queuedRefresh.current) {
          queuedRefresh.current = false;
          refresh();
        }
      }
    },
    [dataFetcher],
  );
  useEffect(() => {
    refresh(true);
  }, [refresh]);
  useEffect(() => {
    const timer = setInterval(() => refresh(), refreshInterval);
    return () => clearInterval(timer);
  }, [refresh, refreshInterval]);
  useEffect(() => {
    if (dateFilter === 'all') return undefined;
    const cutoffWindow = DATE_FILTERS.find((filter) => filter.key === dateFilter)?.hours;
    if (!cutoffWindow) return undefined;
    const nowValue = Date.now();
    const expirationTimes = state.data.sessions
      .map((session) => Date.parse(session.createdAt))
      .filter((createdAt) => Number.isFinite(createdAt))
      .map((createdAt) => createdAt + cutoffWindow * 60 * 60 * 1000);
    if (!expirationTimes.length) return undefined;
    const nextExpiration = expirationTimes
      .filter((expirationTime) => expirationTime > nowValue)
      .sort((a, b) => a - b)[0];
    if (!nextExpiration) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), nextExpiration - nowValue + 1);
    return () => clearTimeout(timer);
  }, [state.data.sessions, dateFilter, statusFilter, now]);

  useEffect(() => {
    if (durationFilter !== 'over-2h') return undefined;
    const thresholdTimes = state.data.sessions
      .map((session) => {
        const started = parseTimestamp(session.createdAt);
        const status = session.status ?? (session.complete ? 'closed' : 'open');
        return status === 'open' && started !== null ? started + 7_200_000 : null;
      })
      .filter((timestamp) => timestamp !== null && timestamp > now)
      .sort((a, b) => a - b);
    if (!thresholdTimes.length) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), thresholdTimes[0] - now + 1);
    return () => clearTimeout(timer);
  }, [state.data.sessions, durationFilter, now]);

  useEffect(() => {
    const resync = () => setNow(Date.now());
    window.addEventListener('focus', resync);
    document.addEventListener('visibilitychange', resync);
    return () => {
      window.removeEventListener('focus', resync);
      document.removeEventListener('visibilitychange', resync);
    };
  }, []);

  const filteredSessions = useMemo(
    () =>
      filterSessions(
        state.data.sessions,
        dateFilter,
        statusFilter,
        now,
        forceClosedSessions,
        durationFilter,
      ),
    [state.data.sessions, dateFilter, statusFilter, now, forceClosedSessions, durationFilter],
  );
  const visibleSessions = useMemo(
    () => sortSessions(filteredSessions, sortFilter),
    [filteredSessions, sortFilter],
  );
  const selectedVisible = visibleSessions.some(
    (session) => session.orchestrationId === state.selectedId,
  );
  useEffect(() => {
    if (!selectedVisible) {
      setState((current) => ({
        ...current,
        selectedId: visibleSessions[0]?.orchestrationId ?? null,
      }));
    }
  }, [selectedVisible, visibleSessions]);
  useEffect(() => {
    const session = visibleSessions.find((item) => item.orchestrationId === state.selectedId);
    if (!client || !session || typeof client.getSession !== 'function') return undefined;
    let disposed = false;
    client
      .getSession(session.orchestrationId)
      .then((detail) => {
        if (!disposed) setDetails((current) => ({ ...current, [session.orchestrationId]: detail }));
      })
      .catch((error) => {
        if (!disposed) setState((current) => ({ ...current, error: error.message }));
      });
    return () => {
      disposed = true;
    };
  }, [client, state.selectedId, visibleSessions]);
  const selectedBase =
    details[state.selectedId] ??
    visibleSessions.find((session) => session.orchestrationId === state.selectedId);
  const selected = forceClosedProjection(selectedBase, forceClosedSessions[state.selectedId]);
  const forceCloseCapability =
    state.data.capabilities?.forceClose ??
    state.data.capabilities?.force_close ??
    client.capabilities?.forceClose ??
    client.capabilities?.force_close;
  const selectedStatus = selected?.status ?? (selected?.complete ? 'closed' : 'open');
  const canForceClose = Boolean(selected && selectedStatus === 'open' && forceCloseCapability);
  const forceClose = async () => {
    if (!canForceClose || typeof client.forceClose !== 'function') return;
    if (!window.confirm('Force-close this worklog? Unresolved work will remain visible.')) return;
    setForceClosing(true);
    try {
      const result = await client.forceClose(selected.orchestrationId);
      const forceClosed = result?.forceClosed ?? result?.forcedClosed;
      if (forceClosed?.at) {
        setForceClosedSessions((current) => ({
          ...current,
          [selected.orchestrationId]: forceClosed,
        }));
      }
      await refresh();
    } catch (error) {
      setState((current) => ({ ...current, error: error.message }));
    } finally {
      setForceClosing(false);
    }
  };
  return (
    <main className="mx-auto max-w-6xl p-8">
      <header className="flex items-center justify-between">
        <div>
          <h1 className="text-3xl font-bold tracking-tight">Worklogs</h1>
          <div className="mt-3 mb-4 flex flex-wrap gap-2" role="group" aria-label="View switcher">
            <button
              type="button"
              aria-pressed={view === 'viewer'}
              onClick={() => setView('viewer')}
              className="rounded border border-slate-300 px-3 py-1 text-sm"
            >
              Viewer
            </button>
            <button
              type="button"
              aria-pressed={view === 'dashboard'}
              onClick={() => setView('dashboard')}
              className="rounded border border-slate-300 px-3 py-1 text-sm"
            >
              Dashboard
            </button>
          </div>
          <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Worklog controls">
            <DisclosureSelector
              id="date-selector"
              label="Date"
              value={DATE_FILTERS.find((filter) => filter.key === dateFilter)}
              options={DATE_FILTERS}
              onChange={setDateFilter}
            />
            <DisclosureSelector
              id="status-selector"
              label="Status"
              value={STATUS_FILTERS.find((filter) => filter.key === statusFilter)}
              options={STATUS_FILTERS}
              onChange={setStatusFilter}
            />
            <DisclosureSelector
              id="duration-selector"
              label="Duration"
              value={DURATION_FILTERS.find((filter) => filter.key === durationFilter)}
              options={DURATION_FILTERS}
              onChange={setDurationFilter}
            />
            <DisclosureSelector
              id="sort-selector"
              label="Sort"
              value={SORT_OPTIONS.find((filter) => filter.key === sortFilter)}
              options={SORT_OPTIONS}
              onChange={setSortFilter}
            />
          </div>
        </div>
      </header>
      {canForceClose && (
        <section
          aria-label="Session actions"
          className="mt-6 rounded border border-slate-200 bg-slate-50 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-slate-700">Session actions</h2>
              <p className="text-xs text-slate-500">
                Force-close only when the selected session has unresolved work.
              </p>
            </div>
            <button
              type="button"
              onClick={forceClose}
              disabled={forceClosing}
              className="rounded border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-700 hover:border-slate-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {forceClosing ? 'Force-closing…' : 'Force close'}
            </button>
          </div>
        </section>
      )}
      {state.loading && <p role="status">Loading…</p>}
      {state.error && <p role="alert">{state.error}</p>}
      {!state.loading && !state.error && view === 'dashboard' && (
        <Dashboard
          sessions={filteredSessions}
          dateLabel={DATE_FILTERS.find((filter) => filter.key === dateFilter).label}
          statusLabel={STATUS_FILTERS.find((filter) => filter.key === statusFilter).label}
        />
      )}
      {!state.loading && !state.error && view === 'viewer' && (
        <div className="grid gap-8 md:grid-cols-[20rem_1fr]">
          <nav>
            <SessionList
              sessions={visibleSessions}
              selectedId={state.selectedId}
              onSelect={(selectedId) => setState((current) => ({ ...current, selectedId }))}
            />
          </nav>
          <SessionDetail session={selected} />
        </div>
      )}
    </main>
  );
}
