'use client';

import type { HubStatus, LatencySummary, StatusResponse } from '@krikbuzz/contracts';
import Link from 'next/link';
import { type ReactNode, useEffect, useState } from 'react';
import { fetchStatus } from '@/lib/api';

const REFRESH_MS = 5000;

/** The last answer from `/api/status`, asked again while the page is showing and `active` holds. */
export function useStatus(active = true) {
  const [status, setStatus] = useState<StatusResponse>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!active) return;
    let stopped = false;
    const load = async () => {
      if (document.visibilityState === 'hidden') return;
      try {
        const fresh = await fetchStatus();
        if (stopped) return;
        setStatus(fresh);
        setFailed(false);
      } catch {
        if (!stopped) setFailed(true);
      }
    };
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [active]);
  return { status, failed };
}

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="bg-card rounded-2xl border p-4">
      <h2 className="text-base font-bold">{title}</h2>
      <dl className="mt-2 space-y-1 text-sm">{children}</dl>
    </section>
  );
}

function Row({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right font-medium tabular-nums">{value}</dd>
    </div>
  );
}

const latency = ({ count, p50, p99 }: LatencySummary): string =>
  count === 0 ? 'no samples yet' : `p50 ${p50} ms, p99 ${p99} ms (${count})`;

function Hub({ name, status }: { name: string; status: HubStatus | null }) {
  return (
    <Panel title={`Hub ${name}`}>
      {status ? (
        <>
          <Row label="State" value="Up" />
          <Row label="Up for" value={`${status.uptimeSeconds} s`} />
          <Row label="Sockets" value={status.connections} />
          <Row label="Events from the API" value={status.events} />
          <Row label="Balls sent" value={status.ballsPublished} />
          <Row label="Tick to publish" value={latency(status.latency.tick)} />
          <Row label="Network (half round trip)" value={latency(status.latency.network)} />
          <Row label="Receive to paint" value={latency(status.latency.paint)} />
          {status.matches.map((m) => (
            <Row key={m.id} label={m.id} value={`ball ${m.seq}, ${m.viewers} watching`} />
          ))}
        </>
      ) : (
        <Row label="State" value={<span className="text-destructive">Not answering</span>} />
      )}
    </Panel>
  );
}

function Api({ api }: { api: StatusResponse['api'] }) {
  const { push, upstash } = api;
  return (
    <Panel title="API">
      <Row label="Up for" value={`${api.uptimeSeconds} s`} />
      {api.matches.map((m) => (
        <Row key={m.id} label={m.id} value={`ball ${m.seq}`} />
      ))}
      {api.llm.map((p) => (
        <Row
          key={p.provider}
          label={p.provider}
          value={`${p.answered} answered, ${p.failed} failed, ${p.overBudget} over budget`}
        />
      ))}
      <Row
        label="Match alerts"
        value={push ? `${push.subscriptions} on, ${push.sent} sent, ${push.failed} failed` : 'off'}
      />
      <Row
        label="Upstash commands this month"
        value={upstash ? `${upstash.commands} of ${upstash.limit}` : 'not measured'}
      />
    </Panel>
  );
}

export function Status() {
  const { status, failed } = useStatus();
  return (
    <>
      <header className="mx-auto flex max-w-3xl items-center justify-between gap-2 px-4 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <h1 className="score-type text-3xl">Server status</h1>
        <Link href="/" className="inline-flex h-11 items-center text-sm underline">
          All matches
        </Link>
      </header>
      <main className="mx-auto max-w-3xl space-y-3 px-3 pt-3 pb-10">
        {failed && (
          <p role="status" className="bg-secondary rounded-xl px-3 py-2 text-sm font-medium">
            Can&apos;t reach the API.{status && ' Showing the last answer.'}
          </p>
        )}
        {!status && !failed && (
          <p role="status" className="text-muted-foreground text-sm">
            Loading
          </p>
        )}
        {status && (
          <>
            {status.hubs.map((hub) => (
              <Hub key={hub.name} {...hub} />
            ))}
            {status.hubs.length === 0 && <p className="text-sm">No hubs are listed (HUB_URLS).</p>}
            <Api api={status.api} />
          </>
        )}
      </main>
    </>
  );
}
