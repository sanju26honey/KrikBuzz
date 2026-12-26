'use client';

import { LIMITS } from '@krikbuzz/contracts';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { ApiFailure } from '@/lib/api';
import { askMatch } from '@/lib/ask';
import { setSession, useSession } from '@/lib/session';
import type { MatchView } from '@/lib/view';
import { SignIn } from './sign-in';

/** Questions fans keep to hand. All but the last are answered from the score, without a model. */
function chips(view: MatchView): string[] {
  return view.score.target === undefined
    ? ["What's the score?", "Who's batting?", "What's the run rate?", 'How is this innings going?']
    : ['How many do they need?', 'Required run rate?', "Who's bowling?", 'Who is winning this?'];
}

interface Entry {
  id: number;
  question: string;
  answer: string;
  failed?: boolean;
}

/** The newest first; older ones are dropped. */
const KEEP = 20;

function Conversation({ matchId, token, view }: { matchId: string; token: string; view: MatchView }) {
  const [text, setText] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);

  const ask = async (words: string) => {
    const question = words.trim();
    if (busy || !question) return;
    setBusy(true);
    const id = Date.now();
    const show = (answer: string, failed = false) => {
      setEntries((all) => all.map((e) => (e.id === id ? { ...e, answer, failed } : e)));
    };
    setEntries((all) => [{ id, question, answer: '' }, ...all].slice(0, KEEP));
    setText((current) => (current === words ? '' : current));
    try {
      show(await askMatch(matchId, token, question, show));
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.status === 401) setSession(null);
      else show(failure instanceof ApiFailure ? failure.message : 'No connection. Try again.', true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        {chips(view).map((chip) => (
          <Button
            key={chip}
            variant="secondary"
            className="h-auto min-h-11 py-2 whitespace-normal"
            disabled={busy}
            onClick={() => {
              void ask(chip);
            }}
          >
            {chip}
          </Button>
        ))}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void ask(text);
        }}
      >
        <input
          aria-label="Your question"
          placeholder="Ask about this match"
          maxLength={LIMITS.askQuestion}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
          className="bg-background border-input focus-visible:ring-ring/50 h-11 min-w-0 flex-1 rounded-lg border px-3 text-base outline-none focus-visible:ring-[3px]"
        />
        <Button type="submit" className="h-11 min-w-20" disabled={busy || !text.trim()}>
          Ask
        </Button>
      </form>
      {/* Read out when an answer is whole, not token by token. */}
      <ul aria-live="polite" aria-busy={busy}>
        {entries.map((entry) => (
          <li key={entry.id} className="border-b py-3 last:border-b-0">
            <p className="font-semibold break-words">{entry.question}</p>
            <p className={entry.failed ? 'text-destructive mt-1 break-words' : 'mt-1 break-words'}>
              {entry.answer || <span className="text-muted-foreground">Thinking.</span>}
            </p>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Ask({ matchId, view }: { matchId: string; view: MatchView }) {
  const session = useSession();
  if (!session) return <SignIn purpose="ask" />;
  return (
    <section className="bg-card space-y-3 rounded-xl border p-3">
      <h2 className="text-lg font-bold">Ask the match</h2>
      {/* Keyed by user, so one fan's questions are never shown to the next. */}
      <Conversation key={session.user.id} matchId={matchId} token={session.token} view={view} />
    </section>
  );
}
