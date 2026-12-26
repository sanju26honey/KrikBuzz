/** Which overs can still be picked, judged from the latest ball; the API has the final say. */
import type { Ball, PredictionRequest } from '@krikbuzz/contracts';

export type OverChoice = Pick<PredictionRequest, 'innings' | 'over'>;

export const overKey = (o: OverChoice & { editionId: string }): string =>
  `${o.editionId}/${o.innings}/${o.over}`;

/** Runs and legal balls of the over being bowled, from the balls held. */
export function currentOver(
  balls: readonly Ball[],
): { over: number; runs: number; balls: number } | undefined {
  const last = balls.at(-1);
  if (!last || last.inningsEnd) return undefined;
  const own = balls.filter(
    (b) => b.editionId === last.editionId && b.innings === last.innings && b.over === last.over,
  );
  return { over: last.over, runs: own.reduce((sum, b) => sum + b.runs + b.extras, 0), balls: last.ball };
}

/** Every over of the edition not yet started, the next one first. */
export function openOvers(last: Ball | undefined): OverChoice[] {
  const out: OverChoice[] = [];
  for (const innings of [1, 2] as const) {
    if (last && (innings < last.innings || (innings === last.innings && last.inningsEnd))) continue;
    const from = last && innings === last.innings ? last.over + 1 : 1;
    for (let over = from; over <= 20; over++) out.push({ innings, over });
  }
  return out;
}

/** Rough seconds until the next over locks: the balls left in this one, then one more. */
export function lockSeconds(last: Ball | undefined, intervalMs: number): number {
  const left = !last || last.inningsEnd ? 0 : 6 - last.ball;
  return Math.ceil(((left + 1) * intervalMs) / 1000);
}
