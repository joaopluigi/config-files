import { describe, expect, it } from 'vitest';
import { deriveDashboardMetrics, normalizeSource, sessionStatus } from './metrics.js';

const entry = (tag, sources = [], time) => ({
  tag,
  sources,
  ...(time === undefined ? {} : { time }),
});

const base = {
  createdAt: '2026-12-08T10:00:00Z',
  entries: [
    entry('progress', [{ kind: 'url', value: 'https://example.com/docs?a=1#top' }]),
    entry('find', [{ kind: 'path', value: '/one/two/report.md' }]),
  ],
};

describe('dashboard metric derivation', () => {
  it('prefers canonical status and uses complete fallback', () => {
    expect(sessionStatus({ status: 'open', complete: true })).toBe('open');
    expect(sessionStatus({ complete: true })).toBe('closed');
    expect(sessionStatus({ complete: false })).toBe('open');
    expect(
      deriveDashboardMetrics([
        { status: 'force-closed', complete: false },
        { complete: true },
        { complete: false },
      ]).statusCounts,
    ).toEqual({ open: 1, closed: 1, 'force-closed': 1 });
  });

  it('keeps completion counts separate from status counts', () => {
    expect(
      deriveDashboardMetrics([
        { status: 'closed', complete: false },
        { status: 'open', complete: true },
      ]).completionCounts,
    ).toEqual({ complete: 1, incomplete: 1 });
  });

  it('counts force-closed sessions complete once without mutating unresolved input', () => {
    const session = {
      status: 'force-closed',
      complete: false,
      forceClosed: { at: '2026-12-08T10:03:00Z' },
    };
    const input = [session];

    expect(deriveDashboardMetrics(input)).toMatchObject({
      statusCounts: { open: 0, closed: 0, 'force-closed': 1 },
      completionCounts: { complete: 1, incomplete: 0 },
      durations: { forceClosed: { count: 0 } },
    });
    expect(input).toEqual([
      {
        status: 'force-closed',
        complete: false,
        forceClosed: { at: '2026-12-08T10:03:00Z' },
      },
    ]);
  });

  it('derives normal and force-closed durations as milliseconds with counts', () => {
    const metrics = deriveDashboardMetrics([
      { ...base, status: 'closed', completedAt: '2026-12-08T10:01:30Z' },
      {
        ...base,
        status: 'force-closed',
        forceClosed: { at: '2026-12-08T10:03:00Z' },
        completedAt: '2026-12-08T10:99:00Z',
        duration: 'not used',
      },
      { ...base, status: 'open', duration: 'not used' },
    ]);
    expect(metrics.durations.normal).toMatchObject({
      count: 1,
      totalMs: 90_000,
      meanMs: 90_000,
      medianMs: 90_000,
    });
    expect(metrics.durations.forceClosed).toMatchObject({
      count: 1,
      totalMs: 180_000,
      meanMs: 180_000,
      medianMs: 180_000,
    });
    expect(metrics.dailyVolume).toEqual({ '2026-12-08': 3 });
  });

  it('uses valid entry times as the normal closed-session duration fallback and precedence', () => {
    const metrics = deriveDashboardMetrics([
      {
        createdAt: '2026-12-08T10:00:00Z',
        status: 'closed',
        entries: [entry('progress', [], '10:02:30')],
      },
      {
        createdAt: '2026-12-08T10:00:00Z',
        status: 'closed',
        completedAt: '2026-12-08T10:01:00Z',
        entries: [entry('progress', [], '2026-12-08T10:02:30Z')],
      },
      {
        createdAt: '2026-12-08T10:00:00Z',
        status: 'closed',
        completedAt: 'not-a-time',
        closedAt: 'also-not-a-time',
        timing: { closed_at: 'invalid' },
        entries: [entry('progress', [], '25:00:00'), entry('find', [], 'not-a-time')],
      },
      {
        createdAt: '2026-12-08T10:00:00Z',
        status: 'closed',
        entries: [entry('progress', [], '10:01:00')],
      },
      {
        createdAt: '2026-12-08T10:00:00Z',
        status: 'open',
        entries: [entry('progress', [], '10:05:00')],
      },
    ]);
    expect(metrics.durations.normal).toMatchObject({
      count: 3,
      totalMs: 360_000,
      meanMs: 120_000,
      medianMs: 150_000,
      minMs: 60_000,
      maxMs: 150_000,
    });
  });

  it('uses the latest normal terminal timestamp and preserves force-closed anchoring', () => {
    const metrics = deriveDashboardMetrics([
      {
        createdAt: '2026-12-08T10:00:00Z',
        status: 'closed',
        completedAt: '2026-12-08T10:01:00Z',
        closedAt: '2026-12-08T10:02:00Z',
        timing: { closed_at: '2026-12-08T10:03:00Z' },
        entries: [entry('progress', [], '10:04:00')],
      },
      {
        createdAt: '2026-12-08T10:00:00Z',
        status: 'force-closed',
        forceClosed: { at: '2026-12-08T10:03:00Z' },
        timing: { closed_at: '2026-12-08T10:05:00Z' },
        entries: [entry('progress', [], '10:06:00')],
      },
    ]);
    expect(metrics.durations.normal).toMatchObject({ count: 1, totalMs: 240_000 });
    expect(metrics.durations.forceClosed).toMatchObject({ count: 1, totalMs: 180_000 });
  });

  it('treats present empty peers as zero and absent peers as omitted from the mean sample', () => {
    const metrics = deriveDashboardMetrics([{ peers: [] }, { peers: [{ entries: [] }, {}] }, {}]);
    expect(metrics.peerLogs).toEqual({ sessionCount: 2, total: 2, mean: 1 });
  });

  it('counts main and peer actor ownership, including duplicate actors and unknown values', () => {
    expect(
      deriveDashboardMetrics([
        { actor: 'alice', peers: [{ actor: 'bob' }, { actor: 'alice' }] },
        { actor: ' alice ', peers: [{ actor: '' }, {}] },
        { peers: [null] },
      ]).actorOwnership,
    ).toEqual([
      {
        actor: '(Unknown)',
        main: 1,
        peer: 3,
        total: 4,
        averageDurationMs: null,
        durationSampleCount: 0,
      },
      {
        actor: 'alice',
        main: 2,
        peer: 1,
        total: 3,
        averageDurationMs: null,
        durationSampleCount: 0,
      },
      {
        actor: 'bob',
        main: 0,
        peer: 1,
        total: 1,
        averageDurationMs: null,
        durationSampleCount: 0,
      },
    ]);
  });

  it('averages one valid duration sample per completed main or peer worklog', () => {
    const metrics = deriveDashboardMetrics([
      {
        actor: 'alice',
        createdAt: '2026-12-08T10:00:00Z',
        status: 'closed',
        complete: true,
        completedAt: '2026-12-08T10:01:00Z',
        peers: [
          {
            actor: 'alice',
            createdAt: '2026-12-08T10:00:00Z',
            status: 'closed',
            complete: true,
            completedAt: '2026-12-08T10:03:00Z',
          },
          {
            actor: 'bob',
            createdAt: '2026-12-08T10:00:00Z',
            status: 'closed',
            complete: true,
            completedAt: '2026-12-08T10:02:00Z',
          },
        ],
      },
    ]);
    expect(metrics.actorOwnership).toEqual([
      {
        actor: 'alice',
        main: 1,
        peer: 1,
        total: 2,
        averageDurationMs: 120_000,
        durationSampleCount: 2,
      },
      {
        actor: 'bob',
        main: 0,
        peer: 1,
        total: 1,
        averageDurationMs: 120_000,
        durationSampleCount: 1,
      },
    ]);
  });

  it('excludes incomplete, open, force-closed without explicit completion, and invalid durations', () => {
    const metrics = deriveDashboardMetrics([
      {
        actor: 'alice',
        createdAt: '2026-12-08T10:00:00Z',
        status: 'closed',
        complete: false,
        completedAt: '2026-12-08T10:01:00Z',
        peers: [
          {
            actor: 'alice',
            createdAt: '2026-12-08T10:00:00Z',
            status: 'open',
            complete: true,
            completedAt: '2026-12-08T10:02:00Z',
          },
          {
            actor: 'alice',
            createdAt: '2026-12-08T10:00:00Z',
            status: 'force-closed',
            forceClosed: { at: '2026-12-08T10:03:00Z' },
          },
          {
            actor: 'alice',
            createdAt: 'not-a-time',
            status: 'closed',
            complete: true,
            completedAt: '2026-12-08T10:04:00Z',
          },
          {
            actor: 'alice',
            createdAt: '2026-12-08T10:00:00Z',
            status: 'force-closed',
            complete: true,
            forceClosed: { at: '2026-12-08T10:03:00Z' },
          },
        ],
      },
    ]);
    expect(metrics.actorOwnership).toEqual([
      {
        actor: 'alice',
        main: 1,
        peer: 4,
        total: 5,
        averageDurationMs: 180_000,
        durationSampleCount: 1,
      },
    ]);
  });

  it('returns empty actor ownership for empty filtered sessions', () => {
    expect(deriveDashboardMetrics([]).actorOwnership).toEqual([]);
  });

  it('keeps actor ownership counts invariant to session sort order', () => {
    const sessions = [
      { actor: 'z', peers: [{ actor: 'a' }] },
      { actor: 'a', peers: [{ actor: 'z' }] },
    ];
    expect(deriveDashboardMetrics([...sessions].reverse()).actorOwnership).toEqual(
      deriveDashboardMetrics(sessions).actorOwnership,
    );
  });

  it('uses only the supplied filtered session scope and ignores entry actors', () => {
    expect(
      deriveDashboardMetrics([{ actor: 'visible', entries: [{ actor: 'entry-only' }], peers: [] }])
        .actorOwnership,
    ).toEqual([
      {
        actor: 'visible',
        main: 1,
        peer: 0,
        total: 1,
        averageDurationMs: null,
        durationSampleCount: 0,
      },
    ]);
  });

  it('aggregates parent and peer tags and canonical structured sources by kind', () => {
    const metrics = deriveDashboardMetrics([
      {
        entries: [
          entry('progress', [{ kind: 'url', value: 'https://example.com/a?q=1' }]),
          entry('find', [{ kind: 'path', value: '/one/two/report.md' }]),
          entry('find', [{ kind: 'future', value: 'opaque-id' }]),
        ],
        peers: [
          { entries: [entry('progress', [{ kind: 'url', value: 'https://example.com/a#x' }])] },
        ],
      },
    ]);
    expect(metrics.tagFrequencies).toEqual({ progress: 2, find: 2 });
    expect(metrics.sources.referenceCount).toBe(4);
    expect(metrics.sources.uniqueCount).toBe(3);
    expect(metrics.sources.byType).toEqual({
      future: {
        referenceCount: 1,
        uniqueCount: 1,
        top: [{ key: 'future:opaque-id', kind: 'future', label: 'opaque-id', count: 1 }],
      },
      path: {
        referenceCount: 1,
        uniqueCount: 1,
        top: [{ key: 'path:/one/two/report.md', kind: 'path', label: 'two/report.md', count: 1 }],
      },
      url: {
        referenceCount: 2,
        uniqueCount: 1,
        top: [{ key: 'url:https://example.com/a', kind: 'url', label: 'example.com/a', count: 2 }],
      },
    });
    expect(metrics.sources.top).toEqual([
      { key: 'url:https://example.com/a', kind: 'url', label: 'example.com/a', count: 2 },
      { key: 'future:opaque-id', kind: 'future', label: 'opaque-id', count: 1 },
      { key: 'path:/one/two/report.md', kind: 'path', label: 'two/report.md', count: 1 },
    ]);
  });

  it('counts only references in the supplied filtered session scope', () => {
    const metrics = deriveDashboardMetrics([
      { entries: [entry('visible', [{ kind: 'url', value: 'https://example.com/visible' }])] },
    ]);
    expect(metrics.sources).toMatchObject({
      referenceCount: 1,
      uniqueCount: 1,
      byType: { url: { referenceCount: 1, uniqueCount: 1 } },
    });
    expect(metrics.sources.byType.path).toBeUndefined();
  });

  it('normalizes URL query and fragments and safely labels paths', () => {
    expect(
      normalizeSource({ kind: 'url', value: 'https://example.com/a/b?q=1#frag' }),
    ).toMatchObject({
      label: 'example.com/a/b',
    });
    expect(normalizeSource({ kind: 'path', value: '/a/b/c.txt?not-a-query' })).toMatchObject({
      label: 'b/c.txt?not-a-query',
    });
    expect(normalizeSource({ kind: 'url', value: 'javascript:alert(1)' })).toBeNull();
    expect(normalizeSource({ kind: 'path', value: '/' })).toBeNull();
  });

  it('normalizes padded uppercase kinds and ranks each kind independently with a key tiebreak', () => {
    const urlSources = Array.from({ length: 9 }, (_, index) => ({
      kind: ' URL ',
      value: `https://example.com/${String.fromCharCode(97 + index)}`,
    }));
    const pathSources = [
      { kind: ' PATH ', value: '/same/label/a' },
      { kind: ' path ', value: '/same/label/b' },
    ];
    const unknownSources = [
      { kind: ' Future ', value: 'z' },
      { kind: 'future', value: 'a' },
    ];
    const metrics = deriveDashboardMetrics([
      { entries: [{ sources: [...urlSources, ...pathSources, ...unknownSources] }] },
    ]);
    expect(metrics.sources.byType.url.top).toHaveLength(8);
    expect(metrics.sources.byType.path.top.map(({ key }) => key)).toEqual([
      'path:/same/label/a',
      'path:/same/label/b',
    ]);
    expect(metrics.sources.byType.future.top.map(({ key }) => key)).toEqual([
      'future:a',
      'future:z',
    ]);
    expect(metrics.sources.top[0].kind).toBe('future');
    expect(normalizeSource({ kind: ' URL ', value: '  HTTPS://EXAMPLE.COM/a  ' })).toEqual({
      key: 'url:https://example.com/a',
      label: 'example.com/a',
      kind: 'url',
    });
  });

  it('ranks Other sources across kinds using canonical keys and preserves kind identity', () => {
    const sources = [
      { kind: 'zeta', value: 'same' },
      { kind: 'alpha', value: 'same' },
      { kind: 'beta', value: 'same' },
      { kind: 'gamma', value: 'popular' },
      { kind: 'path', value: '/ignored/path' },
      { kind: 'url', value: 'https://example.com/ignored' },
      { kind: 'delta', value: 'same' },
      { kind: 'epsilon', value: 'same' },
      { kind: 'theta', value: 'same' },
      { kind: 'iota', value: 'same' },
      { kind: 'kappa', value: 'same' },
      { kind: 'lambda', value: 'same' },
    ];
    const metrics = deriveDashboardMetrics([
      { entries: [{ sources }] },
      { entries: [{ sources: [{ kind: 'gamma', value: 'popular' }] }] },
    ]);

    expect(metrics.sources.other.top).toEqual([
      { key: 'gamma:popular', kind: 'gamma', label: 'popular', count: 2 },
      { key: 'alpha:same', kind: 'alpha', label: 'same', count: 1 },
      { key: 'beta:same', kind: 'beta', label: 'same', count: 1 },
      { key: 'delta:same', kind: 'delta', label: 'same', count: 1 },
      { key: 'epsilon:same', kind: 'epsilon', label: 'same', count: 1 },
      { key: 'iota:same', kind: 'iota', label: 'same', count: 1 },
      { key: 'kappa:same', kind: 'kappa', label: 'same', count: 1 },
      { key: 'lambda:same', kind: 'lambda', label: 'same', count: 1 },
    ]);
    expect(metrics.sources.other.top).not.toContainEqual(expect.objectContaining({ kind: 'path' }));
    expect(metrics.sources.other.top).not.toContainEqual(expect.objectContaining({ kind: 'url' }));
  });

  it('returns no Other rows when all sources are paths or URLs', () => {
    const metrics = deriveDashboardMetrics([
      {
        entries: [
          entry('find', [{ kind: 'path', value: '/one/path' }]),
          entry('find', [{ kind: 'url', value: 'https://example.com/path' }]),
        ],
      },
    ]);
    expect(metrics.sources.other).toEqual({ top: [] });
  });

  it('keeps equal-label source ordering deterministic under reversed input', () => {
    const sources = [
      { kind: 'path', value: '/one/same' },
      { kind: 'path', value: '/two/same' },
    ];
    const derive = (values) => deriveDashboardMetrics([{ entries: [{ sources: values }] }]);
    expect(derive(sources).sources.byType.path.top).toEqual(
      derive([...sources].reverse()).sources.byType.path.top,
    );
  });

  it('ignores null and scalar session records while preserving valid object metrics', () => {
    const metrics = deriveDashboardMetrics([null, { entries: 'bad', peers: 'bad' }, 4]);
    expect(metrics.sessionCount).toBe(1);
    expect(metrics.statusCounts).toEqual({ open: 1, closed: 0, 'force-closed': 0 });
    expect(metrics.completionCounts).toEqual({ complete: 0, incomplete: 1 });
    expect(metrics).toMatchObject({
      durations: {
        normal: { count: 0 },
        forceClosed: { count: 0 },
      },
      peerLogs: { sessionCount: 0, total: 0, mean: null },
      actorOwnership: [
        {
          actor: '(Unknown)',
          main: 1,
          peer: 0,
          total: 1,
          averageDurationMs: null,
          durationSampleCount: 0,
        },
      ],
      tagFrequencies: {},
      dailyVolume: {},
    });
    expect(deriveDashboardMetrics([null, 4])).toMatchObject({
      sessionCount: 0,
      statusCounts: { open: 0, closed: 0, 'force-closed': 0 },
      completionCounts: { complete: 0, incomplete: 0 },
    });
    expect(metrics).toEqual({
      sessionCount: 1,
      statusCounts: { open: 1, closed: 0, 'force-closed': 0 },
      completionCounts: { complete: 0, incomplete: 1 },

      durations: {
        normal: { count: 0, totalMs: 0, meanMs: null, medianMs: null, minMs: null, maxMs: null },
        forceClosed: {
          count: 0,
          totalMs: 0,
          meanMs: null,
          medianMs: null,
          minMs: null,
          maxMs: null,
        },
      },
      peerLogs: { sessionCount: 0, total: 0, mean: null },
      actorOwnership: [
        {
          actor: '(Unknown)',
          main: 1,
          peer: 0,
          total: 1,
          averageDurationMs: null,
          durationSampleCount: 0,
        },
      ],
      tagFrequencies: {},
      sources: {
        referenceCount: 0,
        uniqueCount: 0,
        byType: {},
        top: [],
        other: { top: [] },
      },
      dailyVolume: {},
    });
  });
});
