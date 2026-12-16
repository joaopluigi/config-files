import { act, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { filterSessions, sortSessions, WorklogViewerScreen } from './WorklogViewerScreen.jsx';

const openSelector = async (label) => {
  await act(async () => screen.getByRole('button', { name: new RegExp(`^${label}:`) }).click());
};
const chooseOption = async (label, option) => {
  await openSelector(label);
  await act(async () => screen.getByRole('menuitemradio', { name: option }).click());
};

const data = {
  sessions: [
    {
      orchestrationId: 'abcdef12',
      goal: 'Inspect',
      complete: false,
      createdAt: '2026-09-30T10:00:00Z',
      duration: 'unavailable',
      peers: [],
      entries: [],
    },
  ],
};
describe('filterSessions', () => {
  const now = Date.parse('2026-09-30T12:00:00Z');
  const sessions = [
    { orchestrationId: 'recent-open', complete: false, createdAt: '2026-09-30T12:00:00Z' },
    { orchestrationId: 'boundary', complete: true, createdAt: '2026-09-27T12:00:00Z' },
    { orchestrationId: 'old-open', complete: false, createdAt: '2026-08-01T12:00:00Z' },
    { orchestrationId: 'invalid', complete: false, createdAt: 'not-a-date' },
  ];

  it('applies rolling date windows inclusively and supports all-time', () => {
    const last24Hours = [
      { orchestrationId: 'at-cutoff', complete: false, createdAt: '2026-09-29T12:00:00Z' },
      { orchestrationId: 'before-cutoff', complete: false, createdAt: '2026-09-29T11:59:59Z' },
    ];
    expect(filterSessions(last24Hours, '24h', 'all', now).map((s) => s.orchestrationId)).toEqual([
      'at-cutoff',
    ]);
    expect(filterSessions(sessions, '3', 'all', now).map((s) => s.orchestrationId)).toEqual([
      'recent-open',
      'boundary',
    ]);
    expect(filterSessions(sessions, '7', 'all', now)).toHaveLength(2);
    expect(filterSessions(sessions, '30', 'all', now)).toHaveLength(2);
    expect(filterSessions(sessions, 'all', 'all', now)).toHaveLength(4);
  });

  it('filters open, closed, and combined status/date selections', () => {
    expect(filterSessions(sessions, 'all', 'open', now).map((s) => s.orchestrationId)).toEqual([
      'recent-open',
      'old-open',
      'invalid',
    ]);
    expect(filterSessions(sessions, 'all', 'closed', now).map((s) => s.orchestrationId)).toEqual([
      'boundary',
    ]);
    expect(filterSessions(sessions, '3', 'closed', now).map((s) => s.orchestrationId)).toEqual([
      'boundary',
    ]);
    expect(filterSessions(sessions, '3', 'closed', Date.parse('2026-10-02T12:00:00Z'))).toEqual([]);
  });

  it('projects force-closed sessions before applying the status filter', () => {
    const forceClosedAt = '2026-09-30T12:10:00.000Z';
    const forceClosed = { at: forceClosedAt, actor: 'viewer' };
    expect(
      filterSessions(
        [{ ...sessions[0], peers: [{ id: 'peer-a', complete: false }] }],
        'all',
        'force-closed',
        now,
        { 'recent-open': forceClosed },
      ),
    ).toMatchObject([
      {
        orchestrationId: 'recent-open',
        status: 'force-closed',
        peers: [{ status: 'force-closed', complete: false }],
      },
    ]);
    expect(
      filterSessions(sessions, 'all', 'open', now, { 'recent-open': forceClosed }).map(
        (session) => session.orchestrationId,
      ),
    ).toEqual(['old-open', 'invalid']);
  });
});

describe('duration filter', () => {
  const now = Date.parse('2026-09-30T12:00:00Z');
  it('uses a strict two-hour boundary and lifecycle-specific endpoints', () => {
    const sessions = [
      {
        orchestrationId: 'equal',
        complete: true,
        createdAt: '2026-09-30T10:00:00Z',
        completedAt: '2026-09-30T12:00:00Z',
      },
      {
        orchestrationId: 'above',
        complete: true,
        createdAt: '2026-09-30T09:59:59.999Z',
        completedAt: '2026-09-30T12:00:00Z',
      },
      { orchestrationId: 'open', complete: false, createdAt: '2026-09-30T09:59:59.999Z' },
      {
        orchestrationId: 'force',
        status: 'force-closed',
        createdAt: '2026-09-30T10:00:00Z',
        forceClosed: { at: '2026-09-30T12:00:00.001Z' },
      },
      {
        orchestrationId: 'unknown',
        status: 'unrecognized',
        complete: true,
        createdAt: '2026-09-30T10:00:00Z',
        completedAt: '2026-09-30T12:00:01Z',
        entries: [{ time: '2026-09-30T12:00:02Z' }],
      },
    ];
    expect(
      filterSessions(sessions, 'all', 'all', now, {}, 'over-2h').map((s) => s.orchestrationId),
    ).toEqual(['above', 'open', 'force']);
  });

  it('uses the latest valid entry timestamp for normal closed sessions', () => {
    const session = {
      orchestrationId: 'entries',
      status: 'closed',
      createdAt: '2026-09-30T10:00:00Z',
      completedAt: 'not-a-time',
      entries: [{ time: '2026-09-30T11:00:00Z' }, { time: '2026-09-30T12:00:01Z' }],
    };
    expect(filterSessions([session], 'all', 'all', now, {}, 'over-2h')).toHaveLength(1);
  });

  it('composes with date and status filters', () => {
    const sessions = [
      { orchestrationId: 'open-long', complete: false, createdAt: '2026-09-30T09:00:00Z' },
      {
        orchestrationId: 'closed-long',
        complete: true,
        createdAt: '2026-09-30T09:00:00Z',
        completedAt: '2026-09-30T12:00:01Z',
      },
    ];
    expect(
      filterSessions(sessions, '24h', 'closed', now, {}, 'over-2h').map((s) => s.orchestrationId),
    ).toEqual(['closed-long']);
  });
});

describe('sortSessions', () => {
  it('sorts valid timestamps newest first, puts invalid values last, and breaks ties by id', () => {
    const sessions = [
      {
        orchestrationId: 'old',
        createdAt: '2026-09-29T00:00:00Z',
        updatedAt: '2026-09-29T00:00:00Z',
      },
      {
        orchestrationId: 'new',
        createdAt: '2026-09-30T00:00:00Z',
        updatedAt: '2026-09-30T00:00:00Z',
      },
      {
        orchestrationId: 'invalid',
        createdAt: 'not-a-date',
        updatedAt: 'not-a-date',
      },
      {
        orchestrationId: 'tie-b',
        createdAt: '2026-09-28T00:00:00Z',
        updatedAt: '2026-09-28T00:00:00Z',
      },
      {
        orchestrationId: 'tie-a',
        createdAt: '2026-09-28T00:00:00Z',
        updatedAt: '2026-09-28T00:00:00Z',
      },
    ];
    expect(sortSessions(sessions, 'created').map((session) => session.orchestrationId)).toEqual([
      'new',
      'old',
      'tie-a',
      'tie-b',
      'invalid',
    ]);
    expect(sortSessions(sessions, 'updated').map((session) => session.orchestrationId)).toEqual([
      'new',
      'old',
      'tie-a',
      'tie-b',
      'invalid',
    ]);
    expect(sortSessions(sessions, 'default')).toBe(sessions);
  });
});

describe('WorklogViewerScreen', () => {
  it('updates open sessions when they cross the duration threshold', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-30T11:59:59Z'));
    const session = {
      ...data.sessions[0],
      createdAt: '2026-09-30T10:00:00Z',
      goal: 'Crossing',
    };
    render(
      <WorklogViewerScreen
        client={{ listSessions: vi.fn().mockResolvedValue({ sessions: [session] }) }}
      />,
    );
    await act(async () => {
      await Promise.resolve();
    });
    await chooseOption('Duration', 'Over 2 hours');
    expect(screen.queryByRole('heading', { name: 'Crossing' })).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1001);
    });
    expect(screen.getByRole('heading', { name: 'Crossing' })).toBeInTheDocument();
    vi.useRealTimers();
  });

  it('loads with the default date and status filters selected', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T12:00:00Z'));
    render(<WorklogViewerScreen client={{ listSessions: vi.fn().mockResolvedValue(data) }} />);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Inspect' })).toBeInTheDocument(),
    );
    expect(screen.getByRole('button', { name: 'Date: Last 24 hours' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.getByRole('button', { name: 'Status: All' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    expect(screen.getByRole('button', { name: 'Sort: Creation time' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
    await openSelector('Date');
    expect(screen.getByText('Date')).toBeInTheDocument();
    expect(screen.queryByRole('menuitemradio', { name: 'Date' })).not.toBeInTheDocument();
    expect(screen.getByRole('menu')).toHaveAttribute('aria-label', 'Date options');
    await openSelector('Date');

    await openSelector('Status');
    expect(screen.getByText('Status')).toBeInTheDocument();
    expect(screen.queryByRole('menuitemradio', { name: 'Status' })).not.toBeInTheDocument();
    expect(screen.getByRole('menu')).toHaveAttribute('aria-label', 'Status options');
    await openSelector('Status');

    await openSelector('Sort');
    expect(screen.getByText('Sort By')).toBeInTheDocument();
    expect(screen.queryByRole('menuitemradio', { name: 'Sort By' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('menuitemradio').map((option) => option.textContent)).toEqual([
      'Creation time',
      'Last updated',
    ]);
    expect(screen.queryByRole('menuitemradio', { name: 'Default' })).not.toBeInTheDocument();
    expect(screen.getByRole('menu')).toHaveAttribute('aria-label', 'Sort options');
    expect(screen.getByRole('button', { name: 'Date: Last 24 hours' })).toHaveTextContent(
      'Last 24 hours',
    );
    expect(
      screen
        .getByRole('button', { name: 'Date: Last 24 hours' })
        .querySelector('[aria-hidden="true"]'),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Date: Last 24 hours' }).querySelector('.text-slate-500'),
    ).toBeNull();
    nowSpy.mockRestore();
  });

  it('filters the list and safely falls back when the selected session disappears', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T12:00:00Z'));
    const sessions = {
      sessions: [
        data.sessions[0],
        { ...data.sessions[0], orchestrationId: 'closed', goal: 'Closed', complete: true },
      ],
    };
    render(<WorklogViewerScreen client={{ listSessions: vi.fn().mockResolvedValue(sessions) }} />);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Inspect' })).toBeInTheDocument(),
    );
    await chooseOption('Status', 'Closed');
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Closed' })).toBeInTheDocument(),
    );
    expect(screen.queryByRole('heading', { name: 'Inspect' })).not.toBeInTheDocument();
    await chooseOption('Date', 'Last 3 days');
    expect(screen.getByRole('button', { name: 'Status: Closed' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    nowSpy.mockRestore();
  });

  it('handles an empty filter intersection without crashing or retaining a selection', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T12:00:00Z'));
    render(<WorklogViewerScreen client={{ listSessions: vi.fn().mockResolvedValue(data) }} />);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Inspect' })).toBeInTheDocument(),
    );

    await chooseOption('Status', 'Closed');

    expect(screen.queryByRole('button', { name: /Inspect/ })).not.toBeInTheDocument();
    expect(screen.getByText('Select a session.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Status: Closed' })).toHaveAttribute(
      'aria-expanded',
      'false',
    );
    nowSpy.mockRestore();
  });

  it('hides session actions when no session is selected', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T12:00:00Z'));
    render(
      <WorklogViewerScreen
        client={{
          capabilities: { forceClose: true },
          listSessions: vi.fn().mockResolvedValue(data),
        }}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Inspect' })).toBeInTheDocument(),
    );
    await chooseOption('Status', 'Closed');
    expect(screen.getByText('Select a session.')).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Session actions' })).not.toBeInTheDocument();
    nowSpy.mockRestore();
  });

  it('hides session actions for a non-open selected session', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T12:00:00Z'));
    const closed = { ...data.sessions[0], status: 'closed', complete: true, goal: 'Closed' };
    render(
      <WorklogViewerScreen
        client={{
          capabilities: { forceClose: true },
          listSessions: vi.fn().mockResolvedValue({ sessions: [closed] }),
        }}
      />,
    );
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Closed' })).toBeInTheDocument(),
    );
    expect(screen.queryByRole('region', { name: 'Session actions' })).not.toBeInTheDocument();
    nowSpy.mockRestore();
  });

  it('loads and renders a session', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T17:00:00Z'));
    render(<WorklogViewerScreen client={{ listSessions: vi.fn().mockResolvedValue(data) }} />);
    expect(screen.getByRole('status')).toHaveTextContent('Loading');
    await waitFor(() => expect(screen.getAllByText('Inspect')).not.toHaveLength(0));
    nowSpy.mockRestore();
  });
  it('shows errors', async () => {
    render(
      <WorklogViewerScreen
        client={{ listSessions: vi.fn().mockRejectedValue(new Error('offline')) }}
      />,
    );
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('offline'));
  });
  it('loads once on the production MCP client path', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T17:00:00Z'));
    const client = { listSessions: vi.fn().mockResolvedValue(data) };
    render(<WorklogViewerScreen client={client} refreshInterval={60_000} />);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Inspect' })).toBeInTheDocument(),
    );
    expect(client.listSessions).toHaveBeenCalledTimes(1);
    nowSpy.mockRestore();
  });
  it('does not refetch solely because the client fetch callback identity changes', async () => {
    const client = { listSessions: vi.fn().mockResolvedValue(data) };
    render(<WorklogViewerScreen client={client} refreshInterval={60_000} />);
    await new Promise((resolve) => setTimeout(resolve, 25));
    expect(client.listSessions).toHaveBeenCalledTimes(1);
  });

  it('keeps a successful force-close terminal when detail refresh is stale', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-30T12:10:00.000Z'));
    const forceClosedAt = '2026-09-30T12:10:00.000Z';
    const client = {
      capabilities: { forceClose: true },
      listSessions: vi.fn().mockResolvedValue(data),
      getSession: vi.fn().mockResolvedValue(data.sessions[0]),
      forceClose: vi.fn().mockResolvedValue({
        orchestrationId: data.sessions[0].orchestrationId,
        forceClosed: { at: forceClosedAt, actor: 'viewer' },
      }),
    };
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<WorklogViewerScreen client={client} refreshInterval={60_000} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText(/Open · Started/)).toBeInTheDocument();

    await act(async () => {
      screen.getByRole('button', { name: 'Force close' }).click();
      await Promise.resolve();
    });

    expect(screen.getByText(/Force-closed · Started/)).toBeInTheDocument();
    expect(screen.getByText(/Duration 2h 10m 0s/)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Session actions' })).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByText(/Duration 2h 10m 0s/)).toBeInTheDocument();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('does not force-close when confirmation is cancelled', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T12:00:00Z'));
    const forceClose = vi.fn();
    const client = {
      capabilities: { forceClose: true },
      listSessions: vi.fn().mockResolvedValue(data),
      forceClose,
    };
    vi.spyOn(window, 'confirm').mockReturnValue(false);
    render(<WorklogViewerScreen client={client} />);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Inspect' })).toBeInTheDocument(),
    );

    await act(async () => {
      screen.getByRole('button', { name: 'Force close' }).click();
    });

    expect(window.confirm).toHaveBeenCalled();
    expect(forceClose).not.toHaveBeenCalled();
    expect(screen.getByText(/Open · Started/)).toBeInTheDocument();
    nowSpy.mockRestore();
    vi.restoreAllMocks();
  });

  it('matches the open session view snapshot', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T17:25:22Z'));
    const view = render(
      <WorklogViewerScreen client={{ listSessions: vi.fn().mockResolvedValue(data) }} />,
    );
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Inspect' })).toBeInTheDocument(),
    );
    expect(view.asFragment()).toMatchSnapshot();
    nowSpy.mockRestore();
  });

  it('preserves a selected session when refreshed data still contains it', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-30T17:00:00Z'));
    const first = {
      sessions: [
        data.sessions[0],
        { ...data.sessions[0], orchestrationId: '12345678', goal: 'Second' },
      ],
    };
    const client = {
      listSessions: vi.fn().mockResolvedValue(first),
    };
    const { unmount } = render(<WorklogViewerScreen client={client} refreshInterval={10} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: /Second/ })).toBeInTheDocument();
    screen.getByRole('button', { name: /Second/ }).click();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(client.listSessions).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: /Second/ })).toHaveAttribute('aria-pressed', 'true');
    unmount();
    vi.useRealTimers();
  });

  it('removes an expired mounted session and falls back without refreshing data', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-01T12:00:00.000Z'));
    const expiring = {
      ...data.sessions[0],
      orchestrationId: 'expiring',
      goal: 'Expiring',
      createdAt: '2026-09-30T12:00:01.000Z',
    };
    const remaining = {
      ...data.sessions[0],
      orchestrationId: 'remaining',
      goal: 'Remaining',
      createdAt: '2026-10-01T11:59:00.000Z',
    };
    const fetcher = vi.fn().mockResolvedValue({ sessions: [expiring, remaining] });
    render(<WorklogViewerScreen client={{ listSessions: fetcher }} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: /Expiring/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1001);
    });

    expect(screen.queryByRole('button', { name: /Expiring/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Remaining/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(fetcher).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('keeps the inclusive cutoff, reschedules on filter changes, and avoids a cutoff timer for all-time', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-01T12:00:00.000Z'));
    const fetcher = vi.fn().mockResolvedValue({
      sessions: [
        {
          ...data.sessions[0],
          orchestrationId: 'at-cutoff',
          goal: 'At cutoff',
          createdAt: '2026-09-30T12:00:00.000Z',
        },
        {
          ...data.sessions[0],
          orchestrationId: 'before-cutoff',
          goal: 'Before cutoff',
          createdAt: '2026-09-30T11:59:59.999Z',
        },
      ],
    });
    const setTimeoutSpy = vi.spyOn(globalThis, 'setTimeout');
    render(<WorklogViewerScreen client={{ listSessions: fetcher }} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: /At cutoff/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Before cutoff/ })).not.toBeInTheDocument();
    setTimeoutSpy.mockClear();

    await chooseOption('Date', 'All-time');
    expect(screen.getByRole('button', { name: /Before cutoff/ })).toBeInTheDocument();
    expect(setTimeoutSpy).not.toHaveBeenCalled();
    setTimeoutSpy.mockRestore();
    vi.useRealTimers();
  });

  it('cleans up the cutoff timer on unmount', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-30T12:00:00.000Z'));
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const fetcher = vi.fn().mockResolvedValue({
      sessions: [{ ...data.sessions[0], createdAt: '2026-09-30T10:00:00.000Z' }],
    });
    const { unmount } = render(<WorklogViewerScreen client={{ listSessions: fetcher }} />);
    await act(async () => {
      await Promise.resolve();
    });
    unmount();
    expect(clearTimeoutSpy).toHaveBeenCalled();
    clearTimeoutSpy.mockRestore();
    vi.useRealTimers();
  });

  it('resyncs session visibility when the window regains focus', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-30T12:00:00.000Z'));
    const fetcher = vi.fn().mockResolvedValue({
      sessions: [{ ...data.sessions[0], createdAt: '2026-09-30T10:00:00.000Z' }],
    });
    render(<WorklogViewerScreen client={{ listSessions: fetcher }} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: /Inspect/ })).toBeInTheDocument();

    vi.setSystemTime(new Date('2026-10-01T12:00:00.000Z'));
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    expect(screen.queryByRole('button', { name: /Inspect/ })).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('resyncs session visibility when the document becomes visible', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-30T12:00:00.000Z'));
    const fetcher = vi.fn().mockResolvedValue({
      sessions: [{ ...data.sessions[0], createdAt: '2026-09-30T10:00:00.000Z' }],
    });
    render(<WorklogViewerScreen client={{ listSessions: fetcher }} />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('button', { name: /Inspect/ })).toBeInTheDocument();

    vi.setSystemTime(new Date('2026-10-01T12:00:00.000Z'));
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(screen.queryByRole('button', { name: /Inspect/ })).not.toBeInTheDocument();
    vi.useRealTimers();
  });

  it('switches to a dashboard using the same filtered scope and renders safe metrics', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-09-30T12:00:00Z'));
    const sessions = {
      sessions: [
        {
          ...data.sessions[0],
          status: 'closed',
          complete: true,
          createdAt: '2026-09-30T10:00:00Z',
          completedAt: '2026-09-30T10:01:00Z',
          entries: [
            {
              tag: 'progress',
              sources: [{ kind: 'url', value: 'https://example.com/private?q=secret' }],
            },
          ],
        },
      ],
    };
    render(<WorklogViewerScreen client={{ listSessions: vi.fn().mockResolvedValue(sessions) }} />);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Inspect' })).toBeInTheDocument(),
    );
    await act(async () => screen.getByRole('button', { name: 'Dashboard' }).click());
    expect(screen.getByRole('heading', { name: 'Dashboard' })).toBeInTheDocument();
    expect(screen.getByText('closed sessions', { exact: true })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'URL sources' })).toBeInTheDocument();
    expect(screen.getByText('example.com/private', { exact: true })).toBeInTheDocument();
    expect(screen.queryByText(/secret/)).not.toBeInTheDocument();
    nowSpy.mockRestore();
  });
});
