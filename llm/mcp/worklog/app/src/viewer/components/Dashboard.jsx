import { deriveDashboardMetrics } from '../metrics.js';

const duration = (ms) => (ms == null ? '—' : `${(ms / 60000).toFixed(1)} min`);
const entries = (object) =>
  Object.entries(object).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
const barWidth = (value, maximum) => `${Math.max(0, (value / Math.max(maximum, 1)) * 100)}%`;
const formatSourceKind = (kind) =>
  kind.toLowerCase() === 'url' ? 'URL' : `${kind[0].toUpperCase()}${kind.slice(1)}`;

export function Dashboard({ sessions, dateLabel, statusLabel }) {
  const metrics = deriveDashboardMetrics(sessions);
  const durations = metrics.durations;
  return (
    <section aria-label="Dashboard" className="space-y-6">
      <div>
        <h2 className="text-2xl font-semibold">Dashboard</h2>
        <p className="text-sm text-slate-600">
          Visible scope: {dateLabel} · status: {statusLabel}. Metrics use filtered sessions; sort
          order does not affect them.
        </p>
        <p className="text-sm text-slate-500">
          Some unsupported legacy records may not be represented.
        </p>
      </div>
      <dl className="grid items-stretch gap-4 sm:grid-cols-2">
        <LifecycleCard metrics={metrics} />
        <MetricCard
          label="Peer logs"
          value={`${metrics.peerLogs.total}`}
          detail={
            metrics.peerLogs.mean == null
              ? 'No peer-log samples'
              : `${metrics.peerLogs.mean.toFixed(1)} average across ${metrics.peerLogs.sessionCount} sessions`
          }
        />
      </dl>
      <div className="grid gap-4 md:grid-cols-2">
        <MetricPanel title="Closed duration (normal)">
          {durations.normal.count === 0 ? (
            <>
              <p>No normally closed duration samples in this view.</p>
              <p className="text-sm text-slate-600">Sample size: 0 terminal sessions</p>
            </>
          ) : (
            <>
              <p>
                Average: {duration(durations.normal.meanMs)} · Median:{' '}
                {duration(durations.normal.medianMs)}
              </p>
              <p className="text-sm text-slate-600">
                Sample size: {durations.normal.count} terminal sessions
              </p>
            </>
          )}
        </MetricPanel>
        <MetricPanel title="Force-closed duration">
          {durations.forceClosed.count === 0 ? (
            <>
              <p>No force-closed duration samples in this view.</p>
              <p className="text-sm text-slate-600">Sample size: 0 force-closed sessions</p>
            </>
          ) : (
            <>
              <p>
                Average: {duration(durations.forceClosed.meanMs)} · Median:{' '}
                {duration(durations.forceClosed.medianMs)}
              </p>
              <p className="text-sm text-slate-600">
                Sample size: {durations.forceClosed.count} force-closed sessions
              </p>
            </>
          )}
        </MetricPanel>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <MetricPanel title="Top entry tags">
          {entries(metrics.tagFrequencies).length ? (
            <RankedBars
              ariaLabel="Top entry tags"
              items={entries(metrics.tagFrequencies)
                .slice(0, 8)
                .map(([label, count]) => ({ label, count }))}
            />
          ) : (
            <p>No tags in visible sessions.</p>
          )}
        </MetricPanel>
      </div>
      <h2 className="text-xl font-semibold">Sources</h2>
      <div className="grid gap-4 md:grid-cols-2">
        <SourcePanel kind="path" summary={metrics.sources.byType.path} />
        <SourcePanel kind="url" summary={metrics.sources.byType.url} />
        {metrics.sources.other?.top?.length ? (
          <div className="md:col-span-2">
            <SourcePanel kind="other" summary={{ top: metrics.sources.other.top }} showKind />
          </div>
        ) : null}
      </div>
      <MetricPanel title="Actor ownership">
        {metrics.actorOwnership.length ? (
          <>
            <div className="sr-only sm:not-sr-only sm:grid sm:grid-cols-[minmax(8rem,1fr)_minmax(10rem,2fr)_10rem] sm:gap-4 sm:text-xs sm:font-semibold sm:text-slate-600">
              <span>Actor</span>
              <span className="sm:text-right">Total</span>
              <span>Average duration</span>
            </div>
            <ol aria-label="Actor ownership" className="space-y-3">
              {metrics.actorOwnership.map((row) => (
                <li
                  key={row.actor}
                  className="grid gap-1 sm:grid-cols-[minmax(8rem,1fr)_minmax(10rem,2fr)_10rem] sm:items-center sm:gap-4"
                >
                  <span className="min-w-0 break-words font-medium" title={row.actor}>
                    {row.actor}
                  </span>
                  <div className="flex min-w-0 items-center gap-2">
                    <div
                      aria-label={`${row.actor} total: ${row.total}`}
                      aria-valuemax={metrics.actorOwnership[0].total}
                      aria-valuemin="0"
                      aria-valuenow={row.total}
                      className="h-2 min-w-0 flex-1 overflow-hidden rounded bg-slate-100"
                      role="meter"
                    >
                      <div
                        aria-hidden="true"
                        className="h-full rounded bg-slate-500"
                        style={{ width: barWidth(row.total, metrics.actorOwnership[0].total) }}
                      />
                    </div>
                    <span className="shrink-0 text-sm font-semibold">{row.total}</span>
                  </div>
                  <span className="text-sm text-slate-600">
                    <span className="sr-only">Average duration: </span>
                    {duration(row.averageDurationMs)}
                  </span>
                </li>
              ))}
            </ol>
          </>
        ) : (
          <p>No actors in visible sessions.</p>
        )}
      </MetricPanel>
      <MetricPanel title="Worklog volume by UTC day">
        {Object.keys(metrics.dailyVolume).length ? (
          <RankedBars
            ariaLabel="Worklog volume by UTC day"
            items={Object.entries(metrics.dailyVolume).map(([day, count]) => ({
              key: day,
              label: `${day} UTC`,
              count,
            }))}
          />
        ) : (
          <p>No valid createdAt values in visible sessions.</p>
        )}
      </MetricPanel>
    </section>
  );
}

function SourcePanel({ kind, summary, showKind = false }) {
  const label = kind === 'other' ? 'Other sources' : `${formatSourceKind(kind)} sources`;
  return (
    <MetricPanel title={label}>
      {summary?.top?.length ? (
        <RankedBars
          ariaLabel={label}
          items={summary.top.map((source) => ({
            key: source.key,
            label: source.label,
            count: source.count,
            kind: showKind ? formatSourceKind(source.kind) : undefined,
          }))}
        />
      ) : (
        <p>No {formatSourceKind(kind)} sources in visible sessions.</p>
      )}
    </MetricPanel>
  );
}

function RankedBars({ ariaLabel, items }) {
  const maximum = Math.max(...items.map((item) => item.count), 1);
  return (
    <ul aria-label={ariaLabel} className="space-y-2">
      {items.map((item) => (
        <li key={item.key ?? item.label} className="space-y-1">
          <div className="flex items-start justify-between gap-3">
            <span className="min-w-0 break-words text-sm font-medium leading-5" title={item.label}>
              {item.label}
              {item.kind ? (
                <span className="ml-2 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">
                  {item.kind}
                </span>
              ) : null}
            </span>
            <span className="shrink-0 text-sm font-semibold">{item.count}</span>
          </div>
          <div
            aria-label={`${item.label}: ${item.count}`}
            aria-valuemax={maximum}
            aria-valuemin="0"
            aria-valuenow={item.count}
            className="h-2 overflow-hidden rounded bg-slate-100 focus:outline-none focus:ring-2 focus:ring-slate-500"
            role="meter"
            tabIndex={0}
            title={item.label}
          >
            <div
              aria-hidden="true"
              className="h-full rounded bg-slate-500"
              style={{ width: barWidth(item.count, maximum) }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function LifecycleCard({ metrics }) {
  const { statusCounts, completionCounts, sessionCount } = metrics;
  const statuses = [
    ['open', statusCounts.open],
    ['closed', statusCounts.closed],
    ['force-closed', statusCounts['force-closed']],
  ];
  const completionSegments = [
    ['complete', completionCounts.complete, '#22c55e'],
    ['incomplete', completionCounts.incomplete, '#ef4444'],
  ];
  const completionPercent = sessionCount
    ? Math.round((completionCounts.complete / sessionCount) * 100)
    : 0;
  const accessibleLabel = `Lifecycle: ${statuses
    .map(([status, count]) => `${count} ${status}`)
    .join(
      ', ',
    )}; ${completionCounts.complete} complete, ${completionCounts.incomplete} incomplete, ${sessionCount} total`;
  let offset = 0;

  return (
    <div className="rounded border border-slate-200 bg-white p-4" aria-label="Lifecycle">
      <dt className="text-sm text-slate-600">Lifecycle</dt>
      <dd className="mt-2 flex items-center gap-4">
        <svg
          aria-label={accessibleLabel}
          className="h-24 w-24 shrink-0 -rotate-90"
          role="img"
          viewBox="0 0 42 42"
        >
          <circle cx="21" cy="21" r="15.9" fill="none" stroke="#e2e8f0" strokeWidth="5" />
          {sessionCount > 0 &&
            completionSegments
              .filter(([, count]) => count > 0)
              .map(([completion, count, color]) => {
                const length = (count / sessionCount) * 100;
                const circle = (
                  <circle
                    key={completion}
                    cx="21"
                    cy="21"
                    r="15.9"
                    fill="none"
                    stroke={color}
                    strokeDasharray={`${length} ${100 - length}`}
                    strokeDashoffset={-offset}
                    strokeWidth="5"
                  />
                );
                offset += length;
                return circle;
              })}
          <text
            x="21"
            y="21"
            dominantBaseline="middle"
            fill="#0f172a"
            fontSize="7"
            fontWeight="600"
            textAnchor="middle"
            transform="rotate(90 21 21)"
          >
            {completionPercent}%
          </text>
        </svg>
        <div className="space-y-1 text-sm">
          <p className="font-semibold">
            {completionCounts.complete} / {sessionCount} complete
          </p>
          <p>Complete: {completionCounts.complete}</p>
          <p>Incomplete: {completionCounts.incomplete}</p>
          {statuses.map(([status, count]) => (
            <p key={status}>
              <span>{status} sessions</span> <span>{count}</span>
            </p>
          ))}
        </div>
      </dd>
    </div>
  );
}

function MetricCard({ label, value, detail }) {
  return (
    <div className="rounded border border-slate-200 bg-white p-4">
      <dt className="text-sm text-slate-600">{label}</dt>
      <dd className="text-xl font-semibold">{value}</dd>
      {detail && <p className="text-xs text-slate-500">{detail}</p>}
    </div>
  );
}
function MetricPanel({ title, children }) {
  return (
    <section className="rounded border border-slate-200 bg-white p-4">
      <h3 className="font-semibold">{title}</h3>
      <div className="mt-2 space-y-1 text-sm">{children}</div>
    </section>
  );
}
