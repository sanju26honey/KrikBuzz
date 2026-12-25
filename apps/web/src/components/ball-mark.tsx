import { cn } from '@/lib/utils';

const NAMES: Record<string, string> = { '0': 'dot ball', W: 'wicket', wd: 'wide', nb: 'no ball' };

/** One delivery's mark. Fours, sixes and wickets differ by shape and letter, not only by colour. */
export function BallMark({ label, className }: { label: string; className?: string }) {
  const tone =
    label === 'W'
      ? 'rounded-sm bg-wicket text-white'
      : label === '4'
        ? 'rounded-xl bg-four text-white'
        : label === '6'
          ? 'rounded-full bg-six text-white'
          : 'rounded-full border bg-card text-foreground';
  return (
    <span
      role="img"
      aria-label={NAMES[label] ?? label}
      className={cn('score-type grid size-9 shrink-0 place-items-center text-lg', tone, className)}
    >
      {label === '0' ? '•' : label}
    </span>
  );
}
