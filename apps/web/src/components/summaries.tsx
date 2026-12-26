import type { InningsSummary } from '@krikbuzz/contracts';

export function SummaryCard({ title, summary }: { title: string; summary: InningsSummary }) {
  return (
    <section className="bg-card rounded-xl border p-3">
      <h2 className="text-lg font-bold">{title}</h2>
      <p className="mt-1">{summary.summary}</p>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        {summary.highlights.map((highlight, i) => (
          <li key={i}>{highlight}</li>
        ))}
      </ul>
    </section>
  );
}

const editionNumber = (id: string) => Number(id.slice(id.lastIndexOf(':') + 1));

/** The summaries of this match and the one before it, newest first. */
export function recentSummaries(
  all: Record<string, InningsSummary>,
  editionId: string,
): { title: string; summary: InningsSummary }[] {
  const current = editionNumber(editionId);
  return Object.values(all)
    .map((summary) => ({ summary, n: editionNumber(summary.editionId) }))
    .filter(({ n }) => n === current || n === current - 1)
    .sort((a, b) => b.n - a.n || b.summary.innings - a.summary.innings)
    .map(({ summary, n }) => ({
      summary,
      title: `${n === current ? '' : 'Last match, '}${summary.innings === 1 ? 'First' : 'Second'} innings summary`,
    }));
}
