/** Which overs can still be picked, judged from the latest ball; the API has the final say. */
import type { Ball, PredictionRequest } from '@krikbuzz/contracts';

export type OverChoice = Pick<PredictionRequest, 'innings' | 'over'>;

export const overKey = (o: OverChoice & { editionId: string }): string =>
  `${o.editionId}/${o.innings}/${o.over}`;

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
