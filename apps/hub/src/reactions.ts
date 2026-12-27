import { type ReactionCounts, REACTION_EMOJIS, type ReactionEmoji } from '@krikbuzz/contracts';

/** Balls of a match whose taps are still held and accepted. */
export const REACTION_BALLS = 24;

type BySeq = Map<number, ReactionCounts>;

interface Board {
  /** Taps made on this hub. */
  local: BySeq;
  /** Each other hub's own taps, replaced by whatever it last reported. */
  peers: Map<string, BySeq>;
  /** Balls whose total the fans have not been told. */
  unsent: Set<number>;
  /** Balls whose local taps the other hubs have not been told. */
  unshared: Set<number>;
}

const zero = (): ReactionCounts =>
  Object.fromEntries(REACTION_EMOJIS.map((emoji) => [emoji, 0])) as ReactionCounts;

/** Emoji taps in memory (decision 43): summed per ball, never stored. */
export class Reactions {
  private readonly boards = new Map<string, Board>();

  add(matchId: string, seq: number, emoji: ReactionEmoji): void {
    const board = this.board(matchId);
    const counts = board.local.get(seq) ?? zero();
    counts[emoji] += 1;
    board.local.set(seq, counts);
    board.unsent.add(seq);
    board.unshared.add(seq);
  }

  merge(matchId: string, hubId: string, balls: readonly { seq: number; counts: ReactionCounts }[]): void {
    const board = this.board(matchId);
    const peer: BySeq = board.peers.get(hubId) ?? new Map<number, ReactionCounts>();
    board.peers.set(hubId, peer);
    for (const { seq, counts } of balls) {
      peer.set(seq, counts);
      board.unsent.add(seq);
    }
  }

  /** The totals that changed since the last call. */
  totals(matchId: string): { seq: number; counts: ReactionCounts }[] {
    const board = this.boards.get(matchId);
    if (!board) return [];
    const out = [...board.unsent].map((seq) => {
      const counts = zero();
      for (const source of [board.local, ...board.peers.values()]) {
        for (const emoji of REACTION_EMOJIS) counts[emoji] += source.get(seq)?.[emoji] ?? 0;
      }
      return { seq, counts };
    });
    board.unsent.clear();
    return out;
  }

  /** This hub's taps that changed since the last call, for the other hubs. */
  changes(): { matchId: string; balls: { seq: number; counts: ReactionCounts }[] }[] {
    const out = [];
    for (const [matchId, board] of this.boards) {
      const balls = [...board.unshared].flatMap((seq) => {
        const counts = board.local.get(seq);
        return counts ? [{ seq, counts: { ...counts } }] : [];
      });
      board.unshared.clear();
      if (balls.length > 0) out.push({ matchId, balls });
    }
    return out;
  }

  /** Forgets balls older than `REACTION_BALLS` behind `head`. */
  prune(matchId: string, head: number): void {
    const board = this.boards.get(matchId);
    if (!board) return;
    const oldest = head - REACTION_BALLS;
    for (const source of [board.local, ...board.peers.values()]) {
      for (const seq of source.keys()) if (seq <= oldest) source.delete(seq);
    }
  }

  private board(matchId: string): Board {
    let board = this.boards.get(matchId);
    if (!board) {
      board = { local: new Map(), peers: new Map(), unsent: new Set(), unshared: new Set() };
      this.boards.set(matchId, board);
    }
    return board;
  }
}
