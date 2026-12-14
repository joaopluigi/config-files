import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { LogEntry } from './LogEntry.jsx';

describe('LogEntry', () => {
  const entry = {
    item: 7,
    time: '14:26:32',
    actor: 'tester',
    tag: 'progress',
    message: 'message',
  };

  it('keeps the existing blue tag pill when no presentation color is supplied', () => {
    render(<LogEntry entry={entry} />);
    expect(screen.getByText('progress')).toHaveClass('bg-blue-100', 'text-blue-700');
  });

  it('merges a supplied presentation color with the base tag pill styling', () => {
    render(<LogEntry entry={entry} color="bg-emerald-100 text-emerald-700" />);
    expect(screen.getByText('progress')).toHaveClass(
      'rounded-full',
      'px-2',
      'py-1',
      'text-xs',
      'font-medium',
      'bg-emerald-100',
      'text-emerald-700',
    );
    expect(screen.getByText('progress')).not.toHaveClass('bg-blue-100', 'text-blue-700');
  });

  it('preserves the visible item number and tag text', () => {
    render(<LogEntry entry={entry} color="bg-emerald-100 text-emerald-700" />);
    expect(screen.getByText('#7')).toBeInTheDocument();
    expect(screen.getByText('progress')).toBeInTheDocument();
  });

  it('renders unlabeled structured sources with values in order', () => {
    render(
      <LogEntry
        entry={{
          ...entry,
          message: 'found sources',
          sources: [
            { kind: 'url', value: 'https://example.com/one' },
            { kind: 'path', value: 'app/package.json' },
          ],
        }}
        workingDirectory="/Users/tester/project"
      />,
    );

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', 'https://example.com/one');
    expect(links[0]).toHaveTextContent('https://example.com/one');
    expect(links[1]).toHaveAttribute('href', 'file:///Users/tester/project/app/package.json');
    expect(links[1]).toHaveTextContent('app/package.json');
    expect(screen.getByText('found sources')).toBeInTheDocument();
    expect(links[0]).toHaveAttribute('target', '_blank');
    expect(links[0]).toHaveAttribute('rel', 'noreferrer noopener');
  });

  it.each([
    '../secret.txt',
    'safe/../secret.txt',
    '..\\\\secret.txt',
    'safe\\\\..\\\\secret.txt',
    '/tmp/../secret.txt',
    'C:\\\\work\\\\..\\\\secret.txt',
    '\\\\server\\\\share\\\\..\\\\secret.txt',
    'file:///tmp/../secret.txt',
    'safe/%2e%2e/secret.txt',
    '/tmp/%2E%2E/secret.txt',
    'C:\\work\\%2e%2e\\secret.txt',
    '\\server\\share\\%2E%2E\\secret.txt',
    'file:///tmp/%2e%2e/secret.txt',
  ])('rejects path traversal before link construction: %s', (value) => {
    render(
      <LogEntry
        entry={{ ...entry, message: 'prose', sources: [{ kind: 'path', value }] }}
        workingDirectory="/Users/tester/project"
      />,
    );

    expect(screen.queryByText('Sources:')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('prose')).toBeInTheDocument();
  });

  it('rejects unsafe URL schemes while preserving benign path names', () => {
    render(
      <LogEntry
        entry={{
          ...entry,
          message: 'prose',
          sources: [
            { kind: 'url', value: 'javascript:alert(1)' },
            { kind: 'url', value: 'vbscript:msgbox(1)' },
            { kind: 'url', value: 'data:text/html,unsafe' },
            { kind: 'path', value: 'foo..bar.txt' },
          ],
        }}
        workingDirectory="/Users/tester/project"
      />,
    );

    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      'file:///Users/tester/project/foo..bar.txt',
    );
  });

  it('resolves relative paths against the working directory', () => {
    render(
      <LogEntry
        entry={{ ...entry, sources: [{ kind: 'path', value: './src/viewer/LogEntry.jsx' }] }}
        workingDirectory="/Users/tester/project"
      />,
    );

    expect(screen.getByRole('link')).toHaveAttribute(
      'href',
      'file:///Users/tester/project/src/viewer/LogEntry.jsx',
    );
  });

  it('renders safe encoded path characters without rewriting source values', () => {
    render(
      <LogEntry
        entry={{ ...entry, sources: [{ kind: 'path', value: 'docs/space%20name.txt' }] }}
        workingDirectory="/Users/tester/project"
      />,
    );

    const link = screen.getByRole('link', { name: 'docs/space%20name.txt' });
    expect(link).toHaveAttribute('href', 'file:///Users/tester/project/docs/space%2520name.txt');
  });

  it('renders unknown structured source kinds as visible text without a link', () => {
    render(
      <LogEntry
        entry={{
          ...entry,
          message: 'future source',
          sources: [{ kind: ' Citation ', value: 'citation-123' }],
        }}
      />,
    );

    expect(screen.getByText('citation-123')).toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('keeps ordinary message prose separate from sources', () => {
    const message = 'the message contains an unlinked reference to example.com';
    render(<LogEntry entry={{ ...entry, message, sources: [] }} />);

    expect(screen.getByText(message)).toBeInTheDocument();
    expect(screen.queryByText('Sources:')).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});
