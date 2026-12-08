import { deriveDashboardMetrics } from '../metrics.js';

const duration = (ms) => (ms == null ? '—' : `${(ms / 60000).toFixed(1)} min`);
const entries = (object) =>
  Object.entries(object).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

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
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Object.entries(metrics.statusCounts).map(([status, count]) => (
          <MetricCard key={status} label={`${status} sessions`} value={count} />
        ))}
        <MetricCard
          label="Complete sessions"
          value={`${metrics.completionCounts.complete} / ${metrics.sessionCount}`}
        />
        <MetricCard
          label="Incomplete sessions"
          value={`${metrics.completionCounts.incomplete} / ${metrics.sessionCount}`}
        />
        <MetricCard
          label="Peer logs"
          value={`${metrics.peerLogs.total} total`}
          detail={
            metrics.peerLogs.mean == null
              ? 'No peer-log samples'
              : `${metrics.peerLogs.mean.toFixed(1)} average across ${metrics.peerLogs.sessionCount} sessions`
          }
        />
      </dl>
      <div className="grid gap-4 md:grid-cols-2">
        <MetricPanel title="Closed duration (normal)">
          <p>
            Average: {duration(durations.normal.meanMs)} · Median:{' '}
            {duration(durations.normal.medianMs)}
          </p>
          <p className="text-sm text-slate-600">
            Sample size: {durations.normal.count} terminal sessions
          </p>
        </MetricPanel>
        <MetricPanel title="Force-closed duration">
          <p>
            Average: {duration(durations.forceClosed.meanMs)} · Median:{' '}
            {duration(durations.forceClosed.medianMs)}
          </p>
          <p className="text-sm text-slate-600">
            Sample size: {durations.forceClosed.count} force-closed sessions
          </p>
        </MetricPanel>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <MetricPanel title="Top entry tags">
          {entries(metrics.tagFrequencies).length ? (
            <ul className="list-disc pl-5">
              {entries(metrics.tagFrequencies)
                .slice(0, 8)
                .map(([tag, count]) => (
                  <li key={tag}>
                    {tag}: {count}
                  </li>
                ))}
            </ul>
          ) : (
            <p>No tags in visible sessions.</p>
          )}
        </MetricPanel>
        <MetricPanel title="Structured sources">
          <p>
            References: {metrics.sources.referenceCount} · Unique: {metrics.sources.uniqueCount}
          </p>
          <p>
            URLs: {metrics.sources.byType.url.referenceCount} references /{' '}
            {metrics.sources.byType.url.uniqueCount} unique · Paths:{' '}
            {metrics.sources.byType.path.referenceCount} references /{' '}
            {metrics.sources.byType.path.uniqueCount} unique
          </p>
          {metrics.sources.top.length ? (
            <ul className="list-disc pl-5">
              {metrics.sources.top.slice(0, 8).map((source) => (
                <li key={source.key}>
                  {source.label}: {source.count}
                </li>
              ))}
            </ul>
          ) : (
            <p>No structured sources in visible sessions.</p>
          )}
        </MetricPanel>
      </div>
      <MetricPanel title="Worklog volume by UTC day">
        {Object.keys(metrics.dailyVolume).length ? (
          <ul className="grid gap-1 sm:grid-cols-2 lg:grid-cols-4">
            {Object.entries(metrics.dailyVolume).map(([day, count]) => (
              <li key={day} className="rounded border border-slate-200 px-2 py-1">
                {day} UTC: {count}
              </li>
            ))}
          </ul>
        ) : (
          <p>No valid createdAt values in visible sessions.</p>
        )}
      </MetricPanel>
    </section>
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
