/** Voice Ask for browsers without speech recognition (decision 31): Whisper, then the usual Ask. */
import { LIMITS, type VoiceAskResponse } from '@krikbuzz/contracts';
import { Governor, type ProviderLimits, type Recording, type Transcriber } from '@krikbuzz/core';
import { ApiError } from './errors.js';
import type { AskService } from './llm/ask-service.js';
import type { MatchService } from './match-service.js';
import { RateLimiter } from './rate-limit.js';

const PER_MINUTE = 5;
/** So one fan cannot use up the day's transcriptions, which everyone shares. */
const PER_DAY = 20;
const DAY_MS = 24 * 60 * 60 * 1000;
const TIMEOUT_MS = 10_000;

export interface VoiceServiceOptions {
  matches: MatchService;
  ask: AskService;
  /** Unset when there is no key: voice is then only what the browser can do itself. */
  transcriber?: Transcriber | undefined;
  limits?: ProviderLimits;
  governor?: Governor;
  now?: () => number;
}

export class VoiceService {
  private readonly perFan: RateLimiter;
  private readonly perFanDaily: RateLimiter;
  private readonly governor: Governor;

  constructor(private readonly options: VoiceServiceOptions) {
    this.perFan = new RateLimiter(PER_MINUTE, 60_000, options.now);
    this.perFanDaily = new RateLimiter(PER_DAY, DAY_MS, options.now);
    this.governor = options.governor ?? new Governor(undefined, options.now);
  }

  async ask(matchId: string, userId: string, recording: Recording): Promise<VoiceAskResponse> {
    const { matches, ask, transcriber, limits = { rpm: Infinity, rpd: Infinity } } = this.options;
    matches.engine(matchId);
    if (!transcriber) throw new ApiError('not_found', 'voice questions are not available, type instead');
    if (!this.perFan.take(userId)) throw new ApiError('rate_limited', 'too many recordings, wait a minute');
    if (!this.perFanDaily.take(userId)) {
      throw new ApiError('rate_limited', 'that was your last recording for today, type instead');
    }
    if (!(await this.governor.take(transcriber.name, limits))) {
      throw new ApiError('rate_limited', 'voice is busy just now, type your question');
    }
    let heard = '';
    try {
      heard = await transcriber.transcribe(recording, AbortSignal.timeout(TIMEOUT_MS));
    } catch (error) {
      console.warn(`voice: ${transcriber.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
    const question = heard.trim().slice(0, LIMITS.askQuestion).trim();
    if (!question) throw new ApiError('bad_request', "couldn't make that out, try again or type it");
    return { question, answer: await ask.ask(matchId, userId, question) };
  }
}
