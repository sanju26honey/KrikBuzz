import { type BatterLine, oversText } from '@/lib/innings';
import type { InningsView } from '@/lib/view';

function howOut({ out }: BatterLine): string {
  if (!out) return 'not out';
  switch (out.kind) {
    case 'bowled':
      return `b ${out.bowler}`;
    case 'lbw':
      return `lbw b ${out.bowler}`;
    case 'caught':
      return `c ${out.fielder ?? ''} b ${out.bowler}`;
    case 'runout':
      return `run out (${out.fielder ?? ''})`;
  }
}

const cell = 'py-2.5 pl-2 text-right';

function Head({ first, rest }: { first: string; rest: [short: string, long: string][] }) {
  return (
    <thead className="text-muted-foreground text-sm">
      <tr className="border-b">
        <th scope="col" className="py-2 text-left font-medium">
          {first}
        </th>
        {rest.map(([short, long]) => (
          <th key={short} scope="col" className="w-10 py-2 pl-2 text-right font-medium">
            <abbr title={long} className="no-underline">
              {short}
            </abbr>
          </th>
        ))}
      </tr>
    </thead>
  );
}

export function Scorecard({ innings }: { innings: InningsView[] }) {
  if (innings.length === 0) return <p className="text-muted-foreground py-8 text-center">No balls yet.</p>;
  return (
    <div className="space-y-4">
      {innings.toReversed().map((inn) => (
        <section key={inn.number} className="bg-card rounded-xl border px-3 py-3">
          <h2 className="flex items-baseline justify-between gap-3 text-lg font-bold">
            <span className="min-w-0 truncate">{inn.team?.name ?? `Innings ${inn.number}`}</span>
            <span className="score-type shrink-0 text-2xl">
              {inn.score.runs}/{inn.score.wickets} ({oversText(inn.score.legalBalls)})
            </span>
          </h2>
          {!inn.complete && (
            <p className="text-muted-foreground py-4">Figures appear once the earlier balls have loaded.</p>
          )}
          <table className="mt-2 w-full" hidden={!inn.complete}>
            <caption className="sr-only">Batting</caption>
            <Head
              first="Batter"
              rest={[
                ['R', 'Runs'],
                ['B', 'Balls'],
                ['4s', 'Fours'],
                ['6s', 'Sixes'],
              ]}
            />
            <tbody className="divide-y">
              {inn.batters.map((b) => (
                <tr key={b.name}>
                  <th scope="row" className="py-2.5 text-left font-semibold">
                    {b.name}
                    <span className="text-muted-foreground block text-sm font-normal">{howOut(b)}</span>
                  </th>
                  <td className={`${cell} font-bold`}>{b.runs}</td>
                  <td className={cell}>{b.balls}</td>
                  <td className={cell}>{b.fours}</td>
                  <td className={cell}>{b.sixes}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="border-t py-2 text-sm" hidden={!inn.complete}>
            Extras: {inn.extras}
          </p>
          <table className="w-full" hidden={!inn.complete}>
            <caption className="sr-only">Bowling</caption>
            <Head
              first="Bowler"
              rest={[
                ['O', 'Overs'],
                ['R', 'Runs'],
                ['W', 'Wickets'],
                ['Econ', 'Runs per over'],
              ]}
            />
            <tbody className="divide-y">
              {inn.bowlers.map((b) => (
                <tr key={b.name}>
                  <th scope="row" className="py-2.5 text-left font-semibold">
                    {b.name}
                  </th>
                  <td className={cell}>{oversText(b.legalBalls)}</td>
                  <td className={cell}>{b.runs}</td>
                  <td className={`${cell} font-bold`}>{b.wickets}</td>
                  <td className={cell}>{b.legalBalls ? ((b.runs * 6) / b.legalBalls).toFixed(1) : '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      ))}
    </div>
  );
}
