import { LlmChain } from '@krikbuzz/core';
import { AskService } from '../src/llm/ask-service.js';
import { SummaryService } from '../src/llm/summary-service.js';
import type { MatchService } from '../src/match-service.js';
import type { Store } from '../src/store.js';
import { VoiceService } from '../src/voice-service.js';

/** Ask and summaries with no model behind them, for tests of other routes. */
export function llmServices(matches: MatchService, store: Store, now?: () => number) {
  const chain = new LlmChain([]);
  const clock = now ? { now } : {};
  const summaries = new SummaryService({ matches, store, chain, ...clock });
  const ask = new AskService({ matches, summaries, chain, ...clock });
  return { summaries, ask, voice: new VoiceService({ matches, ask, ...clock }) };
}
