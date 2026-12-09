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
  it('renders completion donut counts and accessible label for filtered sessions', () => {
    render(
      <Dashboard
        {...props}
        dateLabel="October 1"
        statusLabel="Open"
        sessions={[
          session('2026-10-01T00:00:00Z', 'progress', null, true),
          session('2026-10-01T01:00:00Z'),
        ]}
      />,
    );

    expect(
      screen.getByRole('img', { name: 'Completion: 1 complete, 1 incomplete, 2 total' }),
    ).toBeInTheDocument();
    expect(screen.getByText('Complete: 1')).toBeInTheDocument();
    expect(screen.getByText('Incomplete: 1')).toBeInTheDocument();
    expect(screen.getByText('1 / 2 complete')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Visible scope: October 1 · status: Open. Metrics use filtered sessions; sort order does not affect them.',
      ),
    ).toBeInTheDocument();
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
      screen.getByRole('img', { name: 'Completion: 0 complete, 2 incomplete, 2 total' }),
    ).toBeInTheDocument();
    expect(screen.getByText('0%')).toBeInTheDocument();
    expect(screen.getByText('0 / 2 complete')).toBeInTheDocument();
    expect(screen.getByText('Complete: 0')).toBeInTheDocument();
    expect(screen.getByText('Incomplete: 2')).toBeInTheDocument();
  });

  it('handles all-complete and empty completion states without invalid values', () => {
    const { rerender } = render(
      <Dashboard {...props} sessions={[session('2026-10-01T00:00:00Z', 'progress', null, true)]} />,
    );
    expect(
      screen.getByRole('img', { name: 'Completion: 1 complete, 0 incomplete, 1 total' }),
    ).toBeInTheDocument();
    expect(screen.getByText('100%')).toBeInTheDocument();

    rerender(<Dashboard {...props} sessions={[]} />);
    expect(
      screen.getByRole('img', { name: 'Completion: 0 complete, 0 incomplete, 0 total' }),
    ).toBeInTheDocument();
    expect(screen.getByText('0/0')).toBeInTheDocument();
    expect(screen.getByText('0 / 0 complete')).toBeInTheDocument();
    expect(screen.queryByText(/NaN|Infinity/)).not.toBeInTheDocument();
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
    expect(screen.getByText('url: example.test/docs')).toBeInTheDocument();
    expect(screen.getByText('path: secret/worklog.txt')).toBeInTheDocument();
    expect(screen.queryByText(/token=secret|private/)).not.toBeInTheDocument();
  });

  it('keeps empty and single/equal-value cases safe', () => {
    const { rerender } = render(<Dashboard {...props} sessions={[]} />);
    expect(screen.getByText('No valid createdAt values in visible sessions.')).toBeInTheDocument();
    expect(screen.getByText('No tags in visible sessions.')).toBeInTheDocument();
    expect(screen.getByText('No structured sources in visible sessions.')).toBeInTheDocument();

    rerender(
      <Dashboard
        {...props}
        sessions={[
          session('2026-10-01T00:00:00Z', 'same'),
          session('2026-10-02T00:00:00Z', 'same'),
        ]}
      />,
    );
    expect(screen.getAllByRole('meter')).toHaveLength(3);
    expect(screen.getAllByRole('meter')[0]).toHaveAttribute('aria-valuemax', '2');
  });
});
