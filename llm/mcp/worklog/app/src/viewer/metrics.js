const TERMINAL_STATUSES = new Set(['closed', 'force-closed']);
const UNKNOWN_ACTOR = '(Unknown)';
const EMPTY_DURATION = () => ({ count: 0, totalMs: 0, meanMs: null, minMs: null, maxMs: null });

function asArray(value) {
  return Array.isArray(value) ? value : [];
}

function parseTime(value) {
  const time = typeof value === 'number' ? value : Date.parse(value ?? '');
  return Number.isFinite(time) ? time : null;
}

/** Canonical status wins; legacy records use the UI's complete ? closed : open rule. */
export function sessionStatus(session) {
  if (
    session?.status === 'open' ||
    session?.status === 'closed' ||
    session?.status === 'force-closed'
  ) {
    return session.status;
  }
  return session?.complete === true ? 'closed' : 'open';
}

function completion(session, status) {
  if (status === 'force-closed') return true;
  if (typeof session?.complete === 'boolean') return session.complete;
  return status === 'closed';
}

function addDuration(bucket, startValue, endValue) {
  const start = parseTime(startValue);
  const end = parseTime(endValue);
  if (start === null || end === null || end < start) return;
  bucket.push(end - start);
}

function durationSummary(values) {
  if (!values.length) return { ...EMPTY_DURATION(), medianMs: null };
  const totalMs = values.reduce((sum, value) => sum + value, 0);
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const medianMs = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  return {
    count: values.length,
    totalMs,
    meanMs: totalMs / values.length,
    medianMs,
    minMs: Math.min(...values),
    maxMs: Math.max(...values),
  };
}

function entryTimeValue(value, createdAt) {
  if (typeof value !== 'string') return null;
  const absolute = Date.parse(value);
  if (Number.isFinite(absolute)) return absolute;
  const match = value.match(/^(\d{2}):(\d{2}):(\d{2})$/);
  if (!match || !createdAt) return null;
  const [, hours, minutes, seconds] = match;
  if (Number(hours) > 23 || Number(minutes) > 59 || Number(seconds) > 59) return null;
  const started = new Date(createdAt);
  if (!Number.isFinite(started.getTime())) return null;
  const entryClock = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
  const startedClock =
    started.getUTCHours() * 3600 + started.getUTCMinutes() * 60 + started.getUTCSeconds();
  const rollover = entryClock < startedClock ? 1 : 0;
  return Date.UTC(
    started.getUTCFullYear(),
    started.getUTCMonth(),
    started.getUTCDate() + rollover,
    Number(hours),
    Number(minutes),
    Number(seconds),
  );
}

function latestEntryTime(session) {
  const createdAt = session?.createdAt;
  const values = entriesOf(session)
    .map((entry) => entryTimeValue(entry?.time, createdAt))
    .filter((value) => value !== null);
  return values.length ? Math.max(...values) : null;
}

function terminalTime(session, forceClosed) {
  if (forceClosed) return session?.forceClosed?.at;
  const candidates = [
    session?.completedAt,
    session?.closedAt,
    session?.timing?.closed_at,
    latestEntryTime(session),
  ]
    .map((value) => parseTime(value))
    .filter((value) => value !== null);
  return candidates.length ? Math.max(...candidates) : null;
}

function entriesOf(record) {
  return asArray(record?.entries ?? record?.log?.entries);
}

function normalizeActor(actor) {
  if (typeof actor !== 'string' || !actor.trim()) return UNKNOWN_ACTOR;
  return actor.trim();
}

function allEntries(session) {
  return [...entriesOf(session), ...asArray(session?.peers).flatMap((peer) => entriesOf(peer))];
}

/** Normalize URLs to origin+path and paths to their final two segments for safe labels. */
export function normalizeSource(source) {
  if (!source || typeof source.value !== 'string' || typeof source.kind !== 'string') return null;
  const value = source.value.trim();
  const kind = source.kind.trim().toLowerCase();
  if (!value || !kind) return null;
  if (kind === 'url') {
    try {
      const url = new URL(value);
      if (!['http:', 'https:'].includes(url.protocol)) return null;
      return {
        key: `url:${url.origin}${url.pathname}`,
        label: `${url.host}${url.pathname || '/'}`,
        kind: 'url',
      };
    } catch {
      return null;
    }
  }
  if (kind === 'path') {
    const segments = value.split(/[\\/]+/).filter(Boolean);
    if (!segments.length) return null;
    const label = segments.slice(-2).join('/');
    return { key: `path:${value}`, label, kind: 'path' };
  }
  return { key: `${kind}:${value}`, label: value, kind };
}

export function deriveDashboardMetrics(input) {
  const sessions = asArray(input).filter(
    (session) => session !== null && typeof session === 'object' && !Array.isArray(session),
  );
  const statusCounts = { open: 0, closed: 0, 'force-closed': 0 };
  const completionCounts = { complete: 0, incomplete: 0 };
  const normalDurations = [];
  const forceClosedDurations = [];
  const peerLogCounts = [];
  const tagFrequencies = {};
  const sources = new Map();
  const dailyVolume = {};
  const actorCounts = new Map();

  const actorRow = (actor) => {
    const label = normalizeActor(actor);
    const existing = actorCounts.get(label) ?? {
      actor: label,
      main: 0,
      peer: 0,
      durationTotalMs: 0,
      durationSampleCount: 0,
    };
    actorCounts.set(label, existing);
    return existing;
  };

  const addActorDuration = (row, record, status) => {
    if (!TERMINAL_STATUSES.has(status) || !completion(record, status)) return;
    if (status === 'force-closed' && record?.complete !== true) return;
    const end = parseTime(terminalTime(record, status === 'force-closed'));
    const start = parseTime(record?.createdAt);
    if (start === null || end === null || end < start) return;
    row.durationTotalMs += end - start;
    row.durationSampleCount += 1;
  };

  for (const session of sessions) {
    if (session === null || typeof session !== 'object' || Array.isArray(session)) continue;
    const created = parseTime(session.createdAt);
    if (created !== null) {
      const day = new Date(created).toISOString().slice(0, 10);
      dailyVolume[day] = (dailyVolume[day] ?? 0) + 1;
    }
    const status = sessionStatus(session);
    if (status in statusCounts) statusCounts[status] += 1;
    if (completion(session, status)) completionCounts.complete += 1;
    else completionCounts.incomplete += 1;

    if (TERMINAL_STATUSES.has(status)) {
      const end = terminalTime(session, status === 'force-closed');
      const target = status === 'force-closed' ? forceClosedDurations : normalDurations;
      addDuration(target, session?.createdAt, end);
    }

    if (Array.isArray(session?.peers)) {
      peerLogCounts.push(session.peers.length);
    }

    const mainActor = actorRow(session.actor);
    mainActor.main += 1;
    addActorDuration(mainActor, session, status);
    for (const peer of asArray(session?.peers)) {
      const peerStatus = sessionStatus(peer);
      const peerActor = actorRow(peer?.actor);
      peerActor.peer += 1;
      addActorDuration(peerActor, peer, peerStatus);
    }

    for (const entry of allEntries(session)) {
      if (typeof entry?.tag === 'string' && entry.tag) {
        tagFrequencies[entry.tag] = (tagFrequencies[entry.tag] ?? 0) + 1;
      }
      for (const source of asArray(entry?.sources)) {
        const normalized = normalizeSource(source);
        if (!normalized) continue;
        const key = normalized.key;
        const existing = sources.get(key) ?? { ...normalized, count: 0 };
        existing.count += 1;
        sources.set(key, existing);
      }
    }
  }

  const peerLogs = peerLogCounts.length
    ? {
        sessionCount: peerLogCounts.length,
        total: peerLogCounts.reduce((sum, count) => sum + count, 0),
        mean: peerLogCounts.reduce((sum, count) => sum + count, 0) / peerLogCounts.length,
      }
    : { sessionCount: 0, total: 0, mean: null };

  const sourceSort = (a, b) =>
    b.count - a.count || a.label.localeCompare(b.label) || a.key.localeCompare(b.key);
  const allSources = [...sources.values()]
    .sort(sourceSort)
    .map(({ key, kind, label, count }) => ({ key, kind, label, count }));
  const topSources = allSources.slice(0, 8);
  const otherTopSources = allSources
    .filter((source) => source.kind !== 'path' && source.kind !== 'url')
    .slice(0, 8);
  const actorOwnership = [...actorCounts.values()]
    .map(({ durationTotalMs, durationSampleCount, ...row }) => ({
      ...row,
      total: row.main + row.peer,
      averageDurationMs: durationSampleCount ? durationTotalMs / durationSampleCount : null,
      durationSampleCount,
    }))
    .sort((a, b) => b.total - a.total || a.actor.localeCompare(b.actor));
  const byType = Object.fromEntries(
    [...new Set(allSources.map((source) => source.kind))]
      .sort((a, b) => a.localeCompare(b))
      .map((kind) => {
        const typed = allSources.filter((source) => source.kind === kind).sort(sourceSort);
        return [
          kind,
          {
            referenceCount: typed.reduce((sum, source) => sum + source.count, 0),
            uniqueCount: typed.length,
            top: typed.slice(0, 8),
          },
        ];
      }),
  );

  return {
    sessionCount: sessions.length,
    statusCounts,
    completionCounts,
    durations: {
      normal: durationSummary(normalDurations),
      forceClosed: durationSummary(forceClosedDurations),
    },
    peerLogs,
    actorOwnership,
    tagFrequencies,
    sources: {
      referenceCount: allSources.reduce((sum, source) => sum + source.count, 0),
      uniqueCount: allSources.length,
      byType,
      top: topSources,
      other: { top: otherTopSources },
    },
    dailyVolume: Object.fromEntries(
      Object.entries(dailyVolume).sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
}
