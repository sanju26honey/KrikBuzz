'use client';

import type { ChatMessage } from '@krikbuzz/contracts';
import { FlagIcon } from '@phosphor-icons/react';
import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { ApiFailure, fetchChat, reportChat, sendChat } from '@/lib/api';
import { chatSection, overBall } from '@/lib/chat';
import { loadChat, saveChat } from '@/lib/db';
import type { createLiveMatch, LiveState } from '@/lib/live-match';
import { setSession, useSession } from '@/lib/session';
import { useWhileVisible } from '@/lib/use-while-visible';
import { SignIn } from './sign-in';

type Actions = ReturnType<typeof createLiveMatch>['chat'];

const QUICK = ['SIXXX 🔥', 'OUT!', 'What a shot 👏', 'No way 😱'];
/** How close to an end of the list counts as being there. */
const EDGE_PX = 40;
/** The messages kept for reading offline. */
const SAVED = 50;
const RETRY_MS = 10_000;

const reason = (failure: unknown) =>
  failure instanceof ApiFailure ? failure.message : 'No connection. Try again.';

function Messages({
  state,
  more,
  empty,
  onTop,
  onReport,
}: {
  state: LiveState;
  more: boolean;
  empty: string;
  onTop: () => void;
  onReport: (message: ChatMessage) => void;
}) {
  const session = useSession();
  const { messages } = state.chat;
  const edition = state.snapshot?.editionId;
  const latest = state.balls.at(-1);
  // The snapshot is from the last connection; balls carry on into the next replay.
  const current = latest && latest.seq > (state.snapshot?.seq ?? -1) ? latest.editionId : edition;
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  /** At the newest message, so new ones should scroll into view. */
  const stuck = useRef(true);
  const before = useRef({ first: '', height: 0 });

  useLayoutEffect(() => {
    const node = box.current;
    if (!node) return;
    const first = messages[0]?.id ?? '';
    // An older page lands above: the message being read stays where it was.
    if (!stuck.current && first !== before.current.first) {
      node.scrollTop += node.scrollHeight - before.current.height;
    }
    if (stuck.current) node.scrollTop = node.scrollHeight;
    before.current = { first, height: node.scrollHeight };
  }, [messages]);

  // A hidden tab has no size, so the list is scrolled again when it appears.
  useEffect(() => {
    const node = box.current;
    if (!node) return;
    const observer = new ResizeObserver(() => {
      if (stuck.current) node.scrollTop = node.scrollHeight;
    });
    observer.observe(node);
    if (list.current) observer.observe(list.current);
    return () => {
      observer.disconnect();
    };
  }, []);

  return (
    <div
      ref={box}
      role="log"
      aria-live="off"
      aria-label="Chat messages"
      tabIndex={0}
      className="h-[45dvh] min-h-56 overflow-y-auto overscroll-contain [overflow-anchor:none] max-lg:h-auto max-lg:min-h-0 max-lg:flex-1"
      onScroll={(e) => {
        const node = e.currentTarget;
        stuck.current = node.scrollHeight - node.scrollTop - node.clientHeight < EDGE_PX;
        before.current.height = node.scrollHeight;
        if (more && node.scrollTop < EDGE_PX) onTop();
      }}
    >
      {messages.length === 0 && <p className="text-muted-foreground py-8 text-center">{empty}</p>}
      <ul ref={list}>
        {messages.map((m, i) => {
          const section = chatSection(m.at, current);
          const starts = section !== undefined && section !== chatSection(messages[i - 1]?.at, current);
          return (
            <Fragment key={m.id}>
              {starts && (
                <li className="flex items-center gap-2 py-2 text-xs font-bold">
                  <span aria-hidden className="bg-input h-px flex-1" />
                  {section}
                  <span aria-hidden className="bg-input h-px flex-1" />
                </li>
              )}
              <li className="flex items-start gap-1 border-b py-1.5 last:border-b-0">
                <div className="min-w-0 flex-1 py-1">
                  <p className="flex flex-wrap items-baseline gap-x-2">
                    <b className={m.userId === session?.user.id ? 'text-primary' : ''}>{m.name}</b>
                    <span className="text-muted-foreground text-xs">
                      <time dateTime={new Date(m.ts).toISOString()}>
                        {new Date(m.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
                      </time>
                      {m.at && ` · over ${overBall(m.at)}`}
                    </span>
                  </p>
                  <p className="break-words">{m.text}</p>
                </div>
                {session && m.userId !== session.user.id && (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="text-muted-foreground size-11 shrink-0"
                    aria-label={`Report message from ${m.name}: ${m.text}`}
                    disabled={state.connection === 'offline'}
                    title="Report"
                    onClick={() => {
                      onReport(m);
                    }}
                  >
                    <FlagIcon className="size-4" />
                  </Button>
                )}
              </li>
            </Fragment>
          );
        })}
      </ul>
    </div>
  );
}

/** Seconds left before this fan may write again. */
function useCooldown() {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return;
    const timer = setTimeout(() => {
      setLeft(left - 1);
    }, 1000);
    return () => {
      clearTimeout(timer);
    };
  }, [left]);
  return [left, setLeft] as const;
}

function Composer({ state, actions }: { state: LiveState; actions: Actions }) {
  const session = useSession();
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [wait, setWait] = useCooldown();
  const [joining, setJoining] = useState(false);

  // The send that starts slow mode must see it, though it began before.
  const slowSeconds = useRef(state.slowSeconds);
  useEffect(() => {
    slowSeconds.current = state.slowSeconds;
  }, [state.slowSeconds]);

  // The form is tall, so it opens on request and the messages stay readable.
  if (!session) {
    return joining ? (
      <div className="max-lg:min-h-0 max-lg:overflow-y-auto">
        <SignIn purpose="chat" offline={state.connection === 'offline'} />
      </div>
    ) : (
      <Button
        className="h-11 w-full shrink-0"
        onClick={() => {
          setJoining(true);
        }}
      >
        Join to chat
      </Button>
    );
  }
  const blocked = busy || wait > 0 || state.connection === 'offline';

  const send = async (words: string) => {
    if (blocked || !words.trim()) return;
    setBusy(true);
    setError('');
    try {
      actions.sent(await sendChat(state.matchId, session.token, words));
      // A quick reply leaves a half-written message alone.
      setText((current) => (current === words ? '' : current));
      setWait(slowSeconds.current);
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.status === 401) setSession(null);
      else setError(reason(failure));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="shrink-0 space-y-2">
      {/* One swipeable row, which must not also swipe to the next section. */}
      <div
        className="flex gap-2 overflow-x-auto"
        onTouchStart={(e) => {
          e.stopPropagation();
        }}
        onTouchEnd={(e) => {
          e.stopPropagation();
        }}
      >
        {QUICK.map((words) => (
          <Button
            key={words}
            variant="secondary"
            className="h-11 grow"
            disabled={blocked}
            onClick={() => {
              void send(words);
            }}
          >
            {words}
          </Button>
        ))}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void send(text);
        }}
      >
        <input
          aria-label="Message"
          placeholder="Say something"
          maxLength={280}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
          }}
          className="bg-background border-input focus-visible:ring-ring/50 h-11 min-w-0 flex-1 rounded-lg border px-3 text-base outline-none focus-visible:ring-[3px]"
        />
        <Button type="submit" className="h-11 min-w-20" disabled={blocked || !text.trim()}>
          {wait > 0 ? `Wait ${wait} s` : 'Send'}
        </Button>
      </form>
      {state.slowSeconds > 0 && (
        <p role="status" className="text-muted-foreground text-sm">
          Slow mode: one message every {state.slowSeconds} s.
        </p>
      )}
      {error && (
        <p role="alert" className="text-destructive text-sm font-medium">
          {error}
        </p>
      )}
    </div>
  );
}

export function Chat({ state, actions }: { state: LiveState; actions: Actions }) {
  const session = useSession();
  const { matchId, chat } = state;
  // Fetched when first on screen, and again after each reconnect.
  const [ref, refresh] = useWhileVisible(String(state.connects));
  const [more, setMore] = useState(false);
  const [note, setNote] = useState('');
  const loading = useRef(false);
  /** Counts failed fetches, each of which is tried again. */
  const [failures, setFailures] = useState(0);
  /** The server has answered, so an empty list is real and may replace the saved copy. */
  const answered = useRef(false);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (refresh === undefined) return;
    const gone = new AbortController();
    let retry: ReturnType<typeof setTimeout> | undefined;
    void (async () => {
      const saved = await loadChat(matchId);
      if (!gone.signal.aborted) actions.saved(saved);
      const held = actions.held();
      try {
        const page = await fetchChat(matchId);
        if (gone.signal.aborted) return;
        answered.current = true;
        setLoaded(true);
        actions.latest(page, held);
        setMore(page.more);
      } catch {
        // Offline or the API is waking: the saved messages stay until it answers.
        if (!gone.signal.aborted) {
          retry = setTimeout(() => {
            setFailures((n) => n + 1);
          }, RETRY_MS);
        }
      }
    })();
    return () => {
      gone.abort();
      clearTimeout(retry);
    };
  }, [matchId, refresh, failures, actions]);

  useEffect(() => {
    const real = chat.messages.length > 0 || chat.retracted.length > 0 || answered.current;
    if (real) void saveChat(matchId, chat.messages.slice(-SAVED));
  }, [matchId, chat]);

  const loadOlder = useCallback(async () => {
    const first = chat.messages[0];
    if (!first || loading.current) return;
    loading.current = true;
    try {
      const page = await fetchChat(matchId, first.id);
      actions.older(page.messages);
      setMore(page.more);
    } catch {
      // The next scroll to the top tries again.
    } finally {
      loading.current = false;
    }
  }, [matchId, chat.messages, actions]);

  const report = async (message: ChatMessage) => {
    if (!session) return;
    try {
      await reportChat(matchId, session.token, message.id);
      setNote('Reported. Thank you.');
    } catch (failure) {
      if (failure instanceof ApiFailure && failure.status === 401) setSession(null);
      else setNote(reason(failure));
    }
  };

  return (
    <div ref={ref} className="max-lg:flex max-lg:min-h-0 max-lg:flex-1 max-lg:flex-col">
      <section className="bg-card space-y-3 rounded-xl border p-3 max-lg:flex max-lg:min-h-0 max-lg:flex-1 max-lg:flex-col">
        <h2 className="text-lg font-bold max-lg:sr-only">Chat</h2>
        <Messages
          state={state}
          more={more}
          empty={
            loaded
              ? 'No messages yet. Say something.'
              : failures > 0
                ? "Couldn't load chat. Trying again."
                : 'Loading chat.'
          }
          onTop={() => {
            void loadOlder();
          }}
          onReport={(message) => {
            void report(message);
          }}
        />
        <p role="status" className="text-muted-foreground text-sm empty:hidden">
          {note}
        </p>
        <Composer state={state} actions={actions} />
      </section>
    </div>
  );
}
