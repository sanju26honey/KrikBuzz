import { z } from 'zod';
import { Seq } from './common.js';
import { InjectKind } from './rest.js';

/** One admin override, effective from `fromSeq`. Append-only, ordered by `fromSeq`. */
export const TimelineEntry = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('pause'), fromSeq: Seq }),
  /** `atMs` is the wall clock at which delivery `fromSeq` is now due. */
  z.object({ kind: z.literal('resume'), fromSeq: Seq, atMs: z.number().int() }),
  z.object({ kind: z.literal('speed'), fromSeq: Seq, intervalMs: z.number().int().positive() }),
  z.object({ kind: z.literal('reset'), fromSeq: Seq }),
  z.object({ kind: z.literal('inject'), fromSeq: Seq, inject: InjectKind }),
]);
export type TimelineEntry = z.infer<typeof TimelineEntry>;

/** Published on `ev:{matchId}` and stored at `tl:{matchId}`: always the whole list, so applying it is idempotent. */
export const TimelineMsg = z.object({
  type: z.literal('timeline'),
  epochId: z.number().int(),
  entries: z.array(TimelineEntry),
});
export type TimelineMsg = z.infer<typeof TimelineMsg>;
