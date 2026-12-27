'use client';

import { type Ball, REACTION_EMOJIS, type ReactionCounts, type ReactionEmoji } from '@krikbuzz/contracts';
import { useState } from 'react';
import { Button } from '@/components/ui/button';

/** The hub counts one tap a second from each fan (decision 72). */
const GAP_MS = 1000;
/** A ball lands every few seconds, so the buttons count the last over's worth rather than flicker to zero. */
const SHOWN_BALLS = 6;
const NAMES: Record<ReactionEmoji, string> = { '🔥': 'Fire', '😱': 'Shock', '👏': 'Applause' };

export function ReactionBar({
  ball,
  reactions,
  disabled,
  onReact,
}: {
  ball: Ball | undefined;
  reactions: Record<number, ReactionCounts>;
  disabled: boolean;
  onReact: (seq: number, emoji: ReactionEmoji) => void;
}) {
  const [waiting, setWaiting] = useState(false);
  if (!ball) return null;
  const total = (emoji: ReactionEmoji) => {
    let sum = 0;
    for (let seq = ball.seq; seq > ball.seq - SHOWN_BALLS; seq--) sum += reactions[seq]?.[emoji] ?? 0;
    return sum;
  };
  return (
    <div role="group" aria-label="React to this ball" className="grid grid-cols-3 gap-2">
      {REACTION_EMOJIS.map((emoji) => (
        <Button
          key={emoji}
          variant="outline"
          className="h-11 text-base tabular-nums"
          aria-label={`${NAMES[emoji]}, ${total(emoji)}`}
          disabled={disabled || waiting}
          onClick={() => {
            onReact(ball.seq, emoji);
            setWaiting(true);
            setTimeout(() => {
              setWaiting(false);
            }, GAP_MS);
          }}
        >
          <span aria-hidden="true">{emoji}</span>
          {total(emoji) > 0 && total(emoji)}
        </Button>
      ))}
    </div>
  );
}
