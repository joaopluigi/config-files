import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Dashboard } from './Dashboard.jsx';

const props = { dateLabel: 'All time', statusLabel: 'All' };

const session = (createdAt, tag = 'progress', source = null, complete = false) => ({
  createdAt,
  complete,
  entries: [
    {
      tag,
      ...(source ? { sources: [source] } : {}),
    },
  ],
});

describe('Dashboard visual metrics', () => {
  it('renders one accessible lifecycle donut with visible status and completion labels', () => {
    render(
      <Dashboard
        {...props}
        dateLabel="October 1"
        statusLabel="Open"
        sessions={[
          { ...session('2026-10-01T00:00:00Z'), status: 'open' },
          { ...session('2026-10-01T01:00:00Z', 'progress', null, true), status: 'closed' },
          { ...session('2026-10-01T02:00:00Z'), status: 'force-closed' },
        ]}
      />,
    );

    expect(screen.getAllByRole('img')).toHaveLength(1);
    expect(
      screen.getByRole('img', {
        name: 'Lifecycle: 1 open, 1 closed, 1 force-closed; 2 complete, 1 incomplete, 3 total',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('open sessions')).toBeInTheDocument();
    expect(screen.getByText('closed sessions')).toBeInTheDocument();
    expect(screen.getByText('force-closed sessions')).toBeInTheDocument();
    expect(screen.getByText('Complete: 2')).toBeInTheDocument();
    expect(screen.getByText('Incomplete: 1')).toBeInTheDocument();
    expect(screen.getByText('2 / 3 complete')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Visible scope: October 1 · status: Open. Metrics use filtered sessions; sort order does not affect them.',
      ),
    ).toBeInTheDocument();
  });

  it('drives the donut from completion for all-complete force-closed sessions', () => {
    render(
      <Dashboard
        {...props}
        sessions={Array.from({ length: 15 }, (_, index) => ({
          ...session(`2026-10-01T${String(index).padStart(2, '0')}:00:00Z`, 'progress', null, true),
          status: 'force-closed',
        }))}
      />,
    );

    const donut = screen.getByRole('img', { name: /Lifecycle:/ });
    const arcs = [...donut.querySelectorAll('circle')].filter(
      (circle) => circle.getAttribute('stroke') !== '#e2e8f0',
    );
    expect(arcs).toHaveLength(1);
    expect(arcs[0]).toHaveAttribute('stroke', '#22c55e');
    expect(arcs[0]).toHaveAttribute('stroke-dasharray', '100 0');
    expect(donut.querySelector('circle[stroke="#ef4444"]')).toBeNull();
    expect(screen.getByText('force-closed sessions')).toBeInTheDocument();
    expect(screen.getByText('force-closed sessions').parentElement).toHaveTextContent('15');
  });

  it('keeps completion arcs proportional independently of status counts', () => {
    render(
      <Dashboard
        {...props}
        sessions={[
          { ...session('2026-10-01T00:00:00Z', 'progress', null, true), status: 'open' },
          { ...session('2026-10-01T01:00:00Z', 'progress', null, true), status: 'closed' },
          { ...session('2026-10-01T02:00:00Z', 'progress', null, true), status: 'force-closed' },
          { ...session('2026-10-01T03:00:00Z'), status: 'open' },
        ]}
      />,
    );

    const donut = screen.getByRole('img', { name: /Lifecycle:/ });
    const arcs = [...donut.querySelectorAll('circle')].filter(
      (circle) => circle.getAttribute('stroke') !== '#e2e8f0',
    );
    expect(arcs[0]).toHaveAttribute('stroke-dasharray', '75 25');
    expect(arcs[1]).toHaveAttribute('stroke-dasharray', '25 75');
    expect(screen.getByText('open sessions').parentElement).toHaveTextContent('2');
    expect(screen.getByText('closed sessions').parentElement).toHaveTextContent('1');
    expect(screen.getByText('force-closed sessions').parentElement).toHaveTextContent('1');
  });

  it('keeps the zero-session donut valid without non-finite arc values', () => {
    render(<Dashboard {...props} sessions={[]} />);

    const donut = screen.getByRole('img', { name: /Lifecycle:/ });
    expect(donut).not.toHaveTextContent(/NaN|Infinity/);
    expect([...donut.querySelectorAll('circle')]).toHaveLength(1);
  });

  it('renders zero complete and all incomplete sessions in the donut legend', () => {
    render(
      <Dashboard
        {...props}
        dateLabel="October 1"
        statusLabel="Open"
        sessions={[session('2026-10-01T00:00:00Z'), session('2026-10-01T01:00:00Z')]}
      />,
    );

    expect(
      screen.getByRole('img', {
        name: 'Lifecycle: 2 open, 0 closed, 0 force-closed; 0 complete, 2 incomplete, 2 total',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('0%')).toBeInTheDocument();
    expect(screen.getByText('0 / 2 complete')).toBeInTheDocument();
    expect(screen.getByText('Complete: 0')).toBeInTheDocument();
    expect(screen.getByText('Incomplete: 2')).toBeInTheDocument();
  });

  it('uses status slices and completion counts independently', () => {
    render(
      <Dashboard
        {...props}
        sessions={[
          { ...session('2026-10-01T00:00:00Z', 'progress', null, true), status: 'open' },
          { ...session('2026-10-01T01:00:00Z'), status: 'closed' },
        ]}
      />,
    );

    expect(
      screen.getByRole('img', {
        name: 'Lifecycle: 1 open, 1 closed, 0 force-closed; 1 complete, 1 incomplete, 2 total',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('1 / 2 complete')).toBeInTheDocument();
  });

  it('handles empty and all-one-status states without invalid values', () => {
    const { rerender } = render(
      <Dashboard
        {...props}
        sessions={[{ ...session('2026-10-01T00:00:00Z'), complete: true, status: 'closed' }]}
      />,
    );
    expect(
      screen.getByRole('img', {
        name: 'Lifecycle: 0 open, 1 closed, 0 force-closed; 1 complete, 0 incomplete, 1 total',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('100%')).toBeInTheDocument();
    expect(screen.getByText('closed sessions')).toBeInTheDocument();

    rerender(<Dashboard {...props} sessions={[]} />);
    expect(
      screen.getByRole('img', {
        name: 'Lifecycle: 0 open, 0 closed, 0 force-closed; 0 complete, 0 incomplete, 0 total',
      }),
    ).toBeInTheDocument();
    expect(screen.getByText('0%')).toBeInTheDocument();
    expect(screen.getByText('0 / 0 complete')).toBeInTheDocument();
    expect(
      screen.getByText('No normally closed duration samples in this view.'),
    ).toBeInTheDocument();
    expect(screen.getByText('No force-closed duration samples in this view.')).toBeInTheDocument();
    expect(screen.getByText('Sample size: 0 terminal sessions')).toBeInTheDocument();
    expect(screen.getByText('Sample size: 0 force-closed sessions')).toBeInTheDocument();
    expect(screen.queryByText(/Average: —|Median: —/)).not.toBeInTheDocument();
    expect(screen.queryByText(/NaN|Infinity/)).not.toBeInTheDocument();

    const normalDuration = screen.getByRole('heading', { name: 'Closed duration (normal)' });
    const forceClosedDuration = screen.getByRole('heading', { name: 'Force-closed duration' });
    expect(normalDuration.parentElement).toHaveClass('rounded', 'border', 'bg-white', 'p-4');
    expect(forceClosedDuration.parentElement).toHaveClass('rounded', 'border', 'bg-white', 'p-4');
  });

  it('renders zero-millisecond duration samples instead of treating them as empty', () => {
    render(
      <Dashboard
        {...props}
        sessions={[
          {
            ...session('2026-10-01T00:00:00Z'),
            status: 'closed',
            complete: true,
            completedAt: '2026-10-01T00:00:00Z',
          },
        ]}
      />,
    );

    expect(screen.getByText('Average: 0.0 min · Median: 0.0 min')).toBeInTheDocument();
    expect(
      screen.queryByText('No normally closed duration samples in this view.'),
    ).not.toBeInTheDocument();
    expect(screen.getByText('Sample size: 1 terminal sessions')).toBeInTheDocument();
  });

  it('renders UTC daily bars with explicit labels, counts, and accessible values', () => {
    render(
      <Dashboard
        {...props}
        sessions={[
          session('2026-09-30T23:30:00Z'),
          session('2026-10-01T00:30:00Z'),
          session('2026-10-01T12:00:00Z'),
        ]}
      />,
    );

    expect(screen.getByRole('list', { name: 'Worklog volume by UTC day' })).toBeInTheDocument();
    expect(screen.getByText('2026-09-30 UTC')).toBeInTheDocument();
    expect(screen.getByText('2026-10-01 UTC')).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: '2026-09-30 UTC: 1' })).toHaveAttribute(
      'aria-valuemax',
      '2',
    );
    expect(screen.getByRole('meter', { name: '2026-10-01 UTC: 2' })).toHaveAttribute(
      'aria-valuenow',
      '2',
    );
  });

  it('renders ranked tag and source bars with kind and safe normalized labels', () => {
    render(
      <Dashboard
        {...props}
        sessions={[
          session('2026-10-01T00:00:00Z', 'review', {
            kind: 'url',
            value: 'https://example.test/docs?token=secret#private',
          }),
          session('2026-10-01T01:00:00Z', 'review', {
            kind: 'path',
            value: '/private/secret/worklog.txt',
          }),
        ]}
      />,
    );

    expect(screen.getByRole('list', { name: 'Top entry tags' })).toBeInTheDocument();
    expect(screen.getByText('review')).toBeInTheDocument();
    expect(screen.getByText('URL sources')).toBeInTheDocument();
    expect(screen.getByText('Path sources')).toBeInTheDocument();
    expect(screen.getByText('example.test/docs')).toBeInTheDocument();
    expect(screen.getByText('secret/worklog.txt')).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: 'review: 2' })).toBeInTheDocument();
    expect(screen.getByRole('meter', { name: 'example.test/docs: 1' })).toHaveAttribute(
      'title',
      'example.test/docs',
    );
    expect(screen.getByRole('meter', { name: 'example.test/docs: 1' })).toHaveAttribute(
      'tabindex',
      '0',
    );
    expect(screen.getByRole('meter', { name: 'secret/worklog.txt: 1' })).toHaveAttribute(
      'aria-label',
      'secret/worklog.txt: 1',
    );
    expect(screen.queryByText(/token=secret|private/)).not.toBeInTheDocument();
  });

  it('combines mixed Path, URL, and Other sources with kind badges and top-eight ranking', () => {
    render(
      <Dashboard
        {...props}
        sessions={[
          {
            entries: [
              { sources: [{ kind: 'url', value: 'https://example.test/a' }] },
              { sources: [{ kind: 'path', value: '/tmp/report.md' }] },
              { sources: [{ kind: 'future', value: 'opaque-id' }] },
              { sources: [{ kind: 'ticket', value: 'INC-1' }] },
            ],
          },
        ]}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Sources' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'URL sources' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Path sources' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Other sources' })).toBeInTheDocument();
    expect(screen.getByText('opaque-id')).toBeInTheDocument();
    expect(screen.getByText('Future')).toBeInTheDocument();
    expect(screen.getByText('INC-1')).toBeInTheDocument();
    expect(screen.getByText('Ticket')).toBeInTheDocument();
    expect(screen.queryByText(/References:|Unique:/)).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Future sources' })).not.toBeInTheDocument();
  });

  it('limits combined Other sources to the deterministic top eight and hides it when absent', () => {
    const otherEntries = Array.from({ length: 9 }, (_, index) => ({
      sources: [{ kind: index % 2 ? 'ticket' : 'future', value: `item-${index}` }],
    }));
    const { rerender } = render(<Dashboard {...props} sessions={[{ entries: otherEntries }]} />);

    expect(screen.getByRole('heading', { name: 'Other sources' })).toBeInTheDocument();
    expect(screen.getAllByRole('meter', { name: /item-/ })).toHaveLength(8);
    expect(screen.queryByText('item-8')).not.toBeInTheDocument();

    rerender(<Dashboard {...props} sessions={[session('2026-10-01T00:00:00Z')]} />);
    expect(screen.queryByRole('heading', { name: 'Other sources' })).not.toBeInTheDocument();
  });

  it('renders a ranked accessible actor ownership list with totals and meters', () => {
    render(
      <Dashboard
        {...props}
        sessions={[
          { actor: 'beta', peers: [{ actor: 'alpha' }] },
          { actor: 'alpha', peers: [{ actor: 'beta' }, { actor: 'alpha' }] },
        ]}
      />,
    );

    const list = screen.getByRole('list', { name: 'Actor ownership' });
    expect(list).toBeInTheDocument();
    expect(screen.queryByRole('table', { name: 'Actor ownership' })).not.toBeInTheDocument();
    expect(screen.getByText('Actor')).toBeInTheDocument();
    expect(screen.getByText('Total')).toHaveClass('sm:text-right');
    expect(screen.getByText('Average duration')).toBeInTheDocument();
    expect([...list.querySelectorAll(':scope > li')].map((row) => row.textContent)).toEqual([
      'alpha3Average duration: —',
      'beta2Average duration: —',
    ]);
    expect(screen.getByRole('meter', { name: 'alpha total: 3' })).toHaveAttribute(
      'aria-valuenow',
      '3',
    );
    expect(screen.getByRole('meter', { name: 'alpha total: 3' })).toHaveAttribute(
      'aria-valuemax',
      '3',
    );
    expect(screen.getByRole('meter', { name: 'beta total: 2' })).toHaveAttribute(
      'aria-valuenow',
      '2',
    );
    expect(screen.getByRole('meter', { name: 'beta total: 2' })).toHaveAttribute(
      'aria-valuemax',
      '3',
    );
    expect(list).not.toHaveTextContent('Main worklogs');
    expect(list).not.toHaveTextContent('Peer worklogs');
  });

  it('renders completed actor numeric average duration and an empty value when unsampled', () => {
    render(
      <Dashboard
        {...props}
        sessions={[
          {
            actor: 'alpha',
            createdAt: '2026-10-01T00:00:00Z',
            status: 'closed',
            complete: true,
            completedAt: '2026-10-01T01:51:36Z',
            peers: [{ actor: 'beta' }],
          },
        ]}
      />,
    );

    const list = screen.getByRole('list', { name: 'Actor ownership' });
    const header = screen.getByText('Actor').parentElement;
    const row = list.querySelector(':scope > li');
    const gridTemplate = 'sm:grid-cols-[minmax(8rem,1fr)_minmax(10rem,2fr)_10rem]';

    expect(header).toHaveClass(gridTemplate);
    expect(row).toHaveClass(gridTemplate);
    expect(list).toHaveTextContent('alpha');
    expect(list).toHaveTextContent('111.6 min');
    expect(list).toHaveTextContent('beta');
    expect(list).toHaveTextContent('Average duration: —');
  });

  it('renders an actor ownership zero state', () => {
    render(<Dashboard {...props} sessions={[]} />);
    expect(screen.getByText('No actors in visible sessions.')).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Actor ownership' })).not.toBeInTheDocument();
  });

  it('keeps empty and single/equal-value cases safe', () => {
    const { rerender } = render(<Dashboard {...props} sessions={[]} />);
    expect(screen.getByText('No valid createdAt values in visible sessions.')).toBeInTheDocument();
    expect(screen.getByText('No tags in visible sessions.')).toBeInTheDocument();
    expect(screen.getByText('No Path sources in visible sessions.')).toBeInTheDocument();
    expect(screen.getByText('No URL sources in visible sessions.')).toBeInTheDocument();

    rerender(
      <Dashboard
        {...props}
        sessions={[
          session('2026-10-01T00:00:00Z', 'same'),
          session('2026-10-02T00:00:00Z', 'same'),
        ]}
      />,
    );
    expect(screen.getAllByRole('meter')).toHaveLength(4);
    expect(screen.getAllByRole('meter')[0]).toHaveAttribute('aria-valuemax', '2');
  });
});
