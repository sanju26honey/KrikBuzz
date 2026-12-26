export interface LlmRequest {
  system: string;
  prompt: string;
  /** Upper bound for the answer itself; providers add their own room for reasoning. */
  maxTokens: number;
  /** Ask the model for a JSON object. */
  json?: boolean;
  /** What the template would say. Never sent to a real model; the fake provider answers with it. */
  draft: string;
}

export interface LlmCallOptions {
  signal: AbortSignal;
  /** Set to stream: called with each piece of the answer as it arrives. */
  onToken?: ((text: string) => void) | undefined;
}

export interface LlmProvider {
  /** `{provider}:{model}`; the governor counts under it. */
  readonly name: string;
  /** The whole answer. Throws `LlmError` on a refusal, and whatever `fetch` throws when aborted. */
  complete(request: LlmRequest, options: LlmCallOptions): Promise<string>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    /** How long a 429 asked us to stay away. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }
}
