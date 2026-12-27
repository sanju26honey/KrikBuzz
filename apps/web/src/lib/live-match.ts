/** One open match: the on-device copy first, then the socket, with REST filling history and gaps. */
import type {
  Ball,
  ChatHistoryResponse,
  ChatMessage,
  ClientMessage,
  InningsSummary,
  MatchState,
  MatchSummary,
  PredictionBucket,
  ReactionCounts,
  ReactionEmoji,
  ServerMessage,
  TeamRef,
} from '@krikbuzz/contracts';
import { createStore } from 'zustand/vanilla';
import { fetchBalls, fetchMatches } from './api';
import { addMessage, type ChatState, emptyChat, latestPage, olderPage, retract } from './chat';
import {
  loadMatch,
  loadMatchList,
  loadSummaries,
  saveMatch,
  saveMatchList,
  saveSummaries,
  wipeMatch,
} from './db';
import { overKey } from './predict';
import { type Connection, openSocket, type SocketOptions } from './socket';

/** An innings is at most 120 legal balls; this comfortably covers a whole edition. */
const HISTORY = 400;
/** Past this age a cached copy is not worth replaying from: fetch afresh instead. */
const RESUME_MS = 15 * 60 * 1000;
const MAX_IN_MEMORY = 900;
/** Rewritten commentary lines remembered, so a later refetch does not bring the template back. */
const MAX_LINES = 200;
/** Balls whose reaction totals are remembered. */
const MAX_REACTED = 200;

export interface LiveState {
  matchId: string;
  connection: Connection;
  /** Ascending by `seq`, without duplicates. */
  balls: Ball[];
  snapshot: MatchState | null;
  teams: { a: TeamRef; b: TeamRef } | null;
  battingFirst: Record<string, string>;
  /** When data last arrived from the server. */
  updatedAt: number | null;
  historyFailed: boolean;
  /** Share of picks per bucket of locked overs, by `overKey`. */
  crowd: Record<string, Partial<Record<PredictionBucket, number>>>;
  /** Counts settlements announced, so the picks and the board are fetched again. */
  results: number;
  chat: ChatState;
  /** Fans' emoji taps, by `seq`; only what arrived while the page was open. */
  reactions: Record<number, ReactionCounts>;
  /** Innings summaries, by `{editionId}/{innings}`. */
  summaries: Record<string, InningsSummary>;
  /** The wait between two chat messages; 0 when slow mode is off. */
  slowSeconds: number;
  /** Counts hub connections: messages sent while disconnected have to be fetched again. */
  connects: number;
}

export function mergeBalls(current: Ball[], incoming: readonly Ball[]): Ball[] {
  const last = current.at(-1)?.seq ?? -1;
  const [first] = incoming;
  if (incoming.length === 1 && first && first.seq > last) return [...current, first].slice(-MAX_IN_MEMORY);
  const bySeq = new Map(current.map((b) => [b.seq, b]));
  for (const ball of incoming) bySeq.set(ball.seq, ball);
  return [...bySeq.values()].sort((x, y) => x.seq - y.seq).slice(-MAX_IN_MEMORY);
}

export interface Deps {
  fetchBalls: typeof fetchBalls;
  fetchMatches: typeof fetchMatches;
  openSocket: (options: SocketOptions) => () => void;
  now: () => number;
}

const defaults: Deps = { fetchBalls, fetchMatches, openSocket, now: Date.now };

export function createLiveMatch(matchId: string, deps: Deps = defaults) {
  const store = createStore<LiveState>(() => ({
    matchId,
    connection: 'connecting',
    balls: [],
    snapshot: null,
    teams: null,
    battingFirst: {},
    updatedAt: null,
    historyFailed: false,
    crowd: {},
    results: 0,
    chat: emptyChat,
    reactions: {},
    summaries: {},
    slowSeconds: 0,
    connects: 0,
  }));

  let epochId: number | undefined;
  let stopSocket: (() => void) | undefined;
  let write: ((message: ClientMessage) => boolean) | undefined;
  let stopped = false;
  /** Counts starts and stops, so a start that was overtaken opens no socket. */
  let run = 0;
  let fetching = false;
  /** A gap found while a fetch was running; fetched next so it is not forgotten. */
  let queued: number | undefined;
  /** Where a failed fetch started; only a fetch reaching back that far makes up for it. */
  let failedFrom: number | undefined;
  let asking = false;
  let unsaved: Ball[] = [];
  const lines = new Map<number, string>();
  let saveTimer: ReturnType<typeof setTimeout> | undefined;

  const save = (): void => {
    saveTimer = undefined;
    const { updatedAt, battingFirst } = store.getState();
    if (epochId === undefined || updatedAt === null) return;
    const balls = unsaved;
    unsaved = [];
    void saveMatch({ matchId, epochId, savedAt: updatedAt, openedAt: deps.now(), battingFirst }, balls);
  };

  const add = (balls: Ball[]): void => {
    if (balls.length === 0) return;
    const incoming = balls.map((ball) => {
      const line = lines.get(ball.seq);
      return line === undefined ? ball : { ...ball, commentary: line };
    });
    store.setState((s) => ({ balls: mergeBalls(s.balls, incoming), updatedAt: deps.now() }));
    unsaved.push(...incoming);
    saveTimer ??= setTimeout(save, 1000);
  };

  const learnTeams = (matches: MatchSummary[]): void => {
    const match = matches.find((m) => m.id === matchId);
    if (!match) return;
    store.setState({ teams: { a: match.teamA, b: match.teamB } });
    if (match.state) learnToss(match.state);
  };

  const learnToss = ({ editionId, innings, battingTeam, bowlingTeam }: MatchState): void => {
    const first = innings === 1 ? battingTeam.id : bowlingTeam.id;
    store.setState((s) => ({ battingFirst: { ...s.battingFirst, [editionId]: first } }));
  };

  const askTeams = async (): Promise<void> => {
    if (asking) return;
    asking = true;
    try {
      const matches = await deps.fetchMatches();
      void saveMatchList(matches);
      if (!stopped) learnTeams(matches);
    } catch {
      // Offline or the API is down: the next new ball asks again.
    } finally {
      asking = false;
    }
  };

  const backfill = async (from: number): Promise<void> => {
    const since = Math.max(0, from);
    if (fetching) {
      queued = Math.min(queued ?? since, since);
      return;
    }
    fetching = true;
    try {
      const balls = await deps.fetchBalls(matchId, since);
      if (!stopped) {
        add(balls);
        if (failedFrom !== undefined && since <= failedFrom) failedFrom = undefined;
        store.setState({ historyFailed: failedFrom !== undefined });
      }
    } catch {
      failedFrom = Math.min(failedFrom ?? since, since);
      if (!stopped) store.setState({ historyFailed: true });
    } finally {
      fetching = false;
      const next = queued;
      queued = undefined;
      if (next !== undefined && !stopped) void backfill(next);
    }
  };

  const reset = (): void => {
    unsaved = [];
    failedFrom = undefined;
    lines.clear();
    store.setState({ balls: [], battingFirst: {}, historyFailed: false, summaries: {}, reactions: {} });
    void wipeMatch(matchId);
  };

  const keyed = (summaries: readonly InningsSummary[]) =>
    Object.fromEntries(summaries.map((one) => [`${one.editionId}/${one.innings}`, one]));

  const addSummaries = (summaries: readonly InningsSummary[]): void => {
    if (summaries.length === 0) return;
    store.setState((s) => ({ summaries: { ...s.summaries, ...keyed(summaries) } }));
    void saveSummaries(matchId, Object.values(store.getState().summaries));
  };

  const onMessage = (message: ServerMessage): void => {
    switch (message.type) {
      case 'snapshot': {
        const { state } = message;
        const head = store.getState().balls.at(-1)?.seq ?? -1;
        // A new seeding restarts `seq`, so the old copy would collide with it.
        if ((epochId !== undefined && epochId !== message.epochId) || head > state.seq + 5) reset();
        epochId = message.epochId;
        store.setState((s) => ({ snapshot: state, updatedAt: deps.now(), connects: s.connects + 1 }));
        learnToss(state);
        if (!store.getState().teams) void askTeams();
        void backfill(state.seq - HISTORY);
        break;
      }
      case 'ball': {
        const head = store.getState().balls.at(-1)?.seq;
        if (head !== undefined && message.seq > head + 1)
          void backfill(Math.max(head, message.seq - HISTORY));
        add([message]);
        if (!(message.editionId in store.getState().battingFirst)) void askTeams();
        break;
      }
      case 'commentary': {
        // May arrive just before its ball: the line is then applied when the ball does.
        lines.set(message.seq, message.text);
        const [oldest] = lines.keys();
        if (lines.size > MAX_LINES && oldest !== undefined) lines.delete(oldest);
        const ball = store.getState().balls.find((b) => b.seq === message.seq);
        if (ball) add([ball]);
        break;
      }
      case 'innings_summary': {
        const { editionId, innings, summary, highlights } = message;
        addSummaries([{ editionId, innings, summary, highlights }]);
        break;
      }
      case 'prediction_window': {
        const { crowdSplit } = message;
        if (crowdSplit) store.setState((s) => ({ crowd: { ...s.crowd, [overKey(message)]: crowdSplit } }));
        break;
      }
      // Sent once after the results of a settlement, so one refetch covers them all.
      case 'leaderboard':
        store.setState((s) => ({ results: s.results + 1 }));
        break;
      case 'chat':
        store.setState((s) => ({ chat: addMessage(s.chat, message.message) }));
        break;
      case 'chat_retract':
        store.setState((s) => ({ chat: retract(s.chat, message.id) }));
        break;
      case 'slow_mode':
        store.setState({ slowSeconds: message.seconds });
        break;
      case 'reactions':
        store.setState((s) => {
          // Number keys come out in ascending order, so the last ones are the newest balls.
          const kept = Object.entries({ ...s.reactions, [message.seq]: message.counts }).slice(-MAX_REACTED);
          return { reactions: Object.fromEntries(kept) };
        });
        break;
      default:
        break;
    }
  };

  const start = async (): Promise<void> => {
    const mine = ++run;
    stopped = false;
    const [cached, list, summaries] = await Promise.all([
      loadMatch(matchId),
      loadMatchList(),
      loadSummaries(matchId),
    ]);
    if (mine !== run) return;
    // Anything the server has sent meanwhile is newer than the saved copy.
    store.setState((s) => ({ summaries: { ...keyed(summaries), ...s.summaries } }));
    const { record, balls } = cached;
    if (record) {
      epochId = record.epochId;
      store.setState({ balls, battingFirst: record.battingFirst, updatedAt: record.savedAt });
    }
    if (list.length > 0) learnTeams(list.map((match) => ({ ...match, state: undefined })));
    void askTeams();
    stopSocket = deps.openSocket({
      matchId,
      since: () => {
        const { balls: held, updatedAt } = store.getState();
        const fresh = updatedAt !== null && deps.now() - updatedAt < RESUME_MS;
        return fresh ? held.at(-1)?.seq : undefined;
      },
      onMessage,
      onStatus: (connection) => {
        store.setState({ connection });
      },
      bind: (send) => {
        write = send;
      },
    });
  };

  /** What the Chat section learns over REST. */
  const chat = {
    /** What is on screen now; taken before fetching the newest page. */
    held: (): ReadonlySet<string> => new Set(store.getState().chat.messages.map((m) => m.id)),
    latest: ({ messages, slowSeconds }: ChatHistoryResponse, heldBefore: ReadonlySet<string>) => {
      store.setState((s) => ({ chat: latestPage(s.chat, messages, heldBefore), slowSeconds }));
    },
    older: (messages: ChatMessage[]) => {
      store.setState((s) => ({ chat: olderPage(s.chat, messages) }));
    },
    /** The on-device copy, shown only until something newer is here. */
    saved: (messages: ChatMessage[]) => {
      store.setState((s) => (s.chat.messages.length ? {} : { chat: olderPage(s.chat, messages) }));
    },
    sent: (message: ChatMessage) => {
      store.setState((s) => ({ chat: addMessage(s.chat, message) }));
    },
  };

  return {
    store,
    chat,
    addSummaries,
    react: (seq: number, emoji: ReactionEmoji) => write?.({ type: 'react', seq, emoji }),
    start: () => void start(),
    /** Fetches the edition's earlier balls again after a failure. */
    retry: () => {
      const { snapshot } = store.getState();
      if (snapshot) {
        const head = store.getState().balls.at(-1)?.seq ?? snapshot.seq;
        void backfill(Math.min(head - HISTORY, failedFrom ?? head));
      }
    },
    stop: () => {
      stopped = true;
      run += 1;
      stopSocket?.();
      clearTimeout(saveTimer);
      save();
    },
  };
}
