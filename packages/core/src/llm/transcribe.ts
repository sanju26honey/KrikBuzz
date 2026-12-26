import { checkStatus, type Fetch } from './http.js';

const URL = 'https://api.groq.com/openai/v1/audio/transcriptions';

/** File name endings Groq accepts, by the media type a browser records. */
const EXTENSIONS: Record<string, string> = {
  'audio/webm': 'webm',
  'audio/mp4': 'mp4',
  'audio/ogg': 'ogg',
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
};

export interface Recording {
  data: Uint8Array;
  /** e.g. `audio/webm;codecs=opus` */
  type: string;
}

export interface Transcriber {
  /** `{provider}:{model}`; the governor counts under it. */
  readonly name: string;
  /** What was said. Throws `LlmError` on a refusal, and whatever `fetch` throws when aborted. */
  transcribe(recording: Recording, signal: AbortSignal): Promise<string>;
}

/** Speech to text with Groq Whisper (decision 31). */
export function groqTranscriber(apiKey: string, model: string, fetcher: Fetch = fetch): Transcriber {
  const name = `groq:${model}`;
  return {
    name,
    async transcribe({ data, type }, signal) {
      const media = type.split(';')[0]?.trim().toLowerCase() ?? '';
      const form = new FormData();
      // Groq tells the format from the file name.
      form.set(
        'file',
        new Blob([new Uint8Array(data)], { type: media }),
        `question.${EXTENSIONS[media] ?? 'webm'}`,
      );
      form.set('model', model);
      form.set('language', 'en');
      form.set('response_format', 'json');
      const response = await fetcher(URL, {
        method: 'POST',
        signal,
        headers: { authorization: `Bearer ${apiKey}` },
        body: form,
      });
      checkStatus(name, response);
      const body = (await response.json()) as { text?: string };
      return body.text ?? '';
    },
  };
}

/** Hears the same question in every recording; development and tests (decision 63). */
export function fakeTranscriber(heard = "What's the score?"): Transcriber {
  return { name: 'fake:whisper', transcribe: () => Promise.resolve(heard) };
}
