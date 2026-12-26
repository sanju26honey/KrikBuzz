'use client';

import { LIMITS } from '@krikbuzz/contracts';
import { MicrophoneIcon, StopIcon } from '@phosphor-icons/react';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Button } from '@/components/ui/button';
import { ApiFailure, askByVoice } from '@/lib/api';
import { askMatch } from '@/lib/ask';
import { setSession, useSession } from '@/lib/session';
import type { MatchView } from '@/lib/view';
import { canHear, listen, type Listener } from '@/lib/voice';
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

/** What the server heard, or a note that it is still listening back. */
const HEARING = 'Your spoken question';

const never = () => () => undefined;

interface ConversationProps {
  matchId: string;
  token: string;
  view: MatchView;
  offline: boolean;
}

function Conversation({ matchId, token, view, offline }: ConversationProps) {
  const [text, setText] = useState('');
  const hears = useSyncExternalStore(never, canHear, () => false);
  const [mic, setMic] = useState<'idle' | 'listening' | 'recording'>('idle');
  const [micNote, setMicNote] = useState('');
  const listener = useRef<Listener>(undefined);
  useEffect(() => () => listener.current?.cancel(), []);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [busy, setBusy] = useState(false);

  /** Adds a question to the list and fills in its answer as `get` supplies it. */
  const answer = async (
    question: string,
    get: (show: (answer: string, question?: string) => void) => Promise<void>,
  ) => {
    setBusy(true);
    setMicNote('');
    const id = Date.now();
    const change = (next: Partial<Entry>) => {
      setEntries((all) => all.map((e) => (e.id === id ? { ...e, ...next } : e)));
    };
    setEntries((all) => [{ id, question, answer: '' }, ...all].slice(0, KEEP));
    try {
      await get((said, heard) => {
        change({ answer: said, ...(heard === undefined ? {} : { question: heard }) });
      });
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.status === 401) setSession(null);
      else {
        const why = failure instanceof ApiFailure ? failure.message : 'No connection. Try again.';
        change({ answer: why, failed: true });
      }
    } finally {
      setBusy(false);
    }
  };

  const ask = async (words: string) => {
    const question = words.trim();
    if (busy || offline || !question) return;
    setText((current) => (current === words ? '' : current));
    await answer(question, async (show) => {
      show(await askMatch(matchId, token, question, show));
    });
  };

  const speak = () => {
    if (mic !== 'idle') {
      listener.current?.stop();
      return;
    }
    setMic('listening');
    setMicNote('');
    listener.current = listen({
      onRecording: () => {
        setMic('recording');
      },
      onWords: (words) => {
        setMic('idle');
        void ask(words);
      },
      onClip: (clip) => {
        setMic('idle');
        void answer(HEARING, async (show) => {
          const heard = await askByVoice(matchId, token, clip);
          show(heard.answer, heard.question);
        });
      },
      onFail: (message) => {
        setMic('idle');
        setMicNote(message);
      },
    });
  };

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-2 gap-2">
        {chips(view).map((chip) => (
          <Button
            key={chip}
            variant="secondary"
            className="h-auto min-h-11 py-2 whitespace-normal"
            disabled={busy || offline}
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
          disabled={offline}
          className="bg-background border-input focus-visible:ring-ring/50 h-11 min-w-0 flex-1 rounded-lg border px-3 text-base outline-none focus-visible:ring-[3px] disabled:opacity-50"
        />
        {hears && (
          <Button
            type="button"
            variant={mic === 'idle' ? 'outline' : 'default'}
            size="icon"
            className="size-11 shrink-0"
            aria-label={mic === 'idle' ? 'Ask by voice' : 'Stop listening'}
            aria-pressed={mic !== 'idle'}
            disabled={mic === 'idle' && (busy || offline)}
            onClick={speak}
          >
            {mic === 'idle' ? <MicrophoneIcon className="size-5" /> : <StopIcon className="size-5" />}
          </Button>
        )}
        <Button type="submit" className="h-11 min-w-16" disabled={busy || offline || !text.trim()}>
          Ask
        </Button>
      </form>
      <p role="status" className="text-muted-foreground text-sm empty:hidden">
        {offline
          ? 'Ask needs a connection.'
          : mic === 'recording'
            ? 'Recording, 15 seconds at most. Tap stop to send it to be transcribed.'
            : mic === 'listening'
              ? 'Listening.'
              : micNote}
      </p>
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

export function Ask({ matchId, view, offline }: { matchId: string; view: MatchView; offline: boolean }) {
  const session = useSession();
  if (!session) return <SignIn purpose="ask" offline={offline} />;
  return (
    <section className="bg-card space-y-3 rounded-xl border p-3">
      <h2 className="text-lg font-bold">Ask the match</h2>
      {/* Keyed by user, so one fan's questions are never shown to the next. */}
      <Conversation
        key={session.user.id}
        matchId={matchId}
        token={session.token}
        view={view}
        offline={offline}
      />
    </section>
  );
}
