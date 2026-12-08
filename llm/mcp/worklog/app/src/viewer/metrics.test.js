import { describe, expect, it } from 'vitest';
import { deriveDashboardMetrics, normalizeSource, sessionStatus } from './metrics.js';

const entry = (tag, sources = []) => ({ tag, sources });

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

  it('treats present empty peers as zero and absent peers as omitted from the mean sample', () => {
    const metrics = deriveDashboardMetrics([{ peers: [] }, { peers: [{ entries: [] }, {}] }, {}]);
    expect(metrics.peerLogs).toEqual({ sessionCount: 2, total: 2, mean: 1 });
  });

  it('aggregates parent and peer tags and canonical structured sources by kind', () => {
    const metrics = deriveDashboardMetrics([
      {
        entries: [
          entry('progress', [{ kind: 'url', value: 'https://example.com/a?q=1' }]),
          entry('find', [{ kind: 'path', value: '/one/two/report.md' }]),
        ],
        peers: [
          { entries: [entry('progress', [{ kind: 'url', value: 'https://example.com/a#x' }])] },
        ],
      },
    ]);
    expect(metrics.tagFrequencies).toEqual({ progress: 2, find: 1 });
    expect(metrics.sources.referenceCount).toBe(3);
    expect(metrics.sources.uniqueCount).toBe(2);
    expect(metrics.sources.byType).toEqual({
      url: { referenceCount: 2, uniqueCount: 1 },
      path: { referenceCount: 1, uniqueCount: 1 },
    });
    expect(metrics.sources.top).toEqual([
      { key: 'url:https://example.com/a', kind: 'url', label: 'example.com/a', count: 2 },
      { key: 'path:/one/two/report.md', kind: 'path', label: 'two/report.md', count: 1 },
    ]);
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
      tagFrequencies: {},
      sources: {
        referenceCount: 0,
        uniqueCount: 0,
        byType: {
          url: { referenceCount: 0, uniqueCount: 0 },
          path: { referenceCount: 0, uniqueCount: 0 },
        },
        top: [],
      },
      dailyVolume: {},
    });
  });
});
