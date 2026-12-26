/**
 * Hearing a question (decision 31): the browser's speech recognition where it works, otherwise a recording of
 * at most 15 s for the server to transcribe.
 */
export const MAX_RECORDING_MS = 15_000;
const BITS_PER_SECOND = 32_000;
const TYPES = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'];

/** The part of the Web Speech API used here; it is missing from TypeScript's DOM types. */
interface Recognition {
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionClass = new () => Recognition;

/** Set once the browser's recognition has failed for a reason that will not pass, as in some installed apps. */
let recognitionBroken = false;
/** Network failures in a row; one can be a passing fault. */
let networkFailures = 0;
const PASSING = new Set(['network', 'audio-capture']);

function recognitionClass(): RecognitionClass | undefined {
  const found = window as {
    SpeechRecognition?: RecognitionClass;
    webkitSpeechRecognition?: RecognitionClass;
  };
  return recognitionBroken ? undefined : (found.SpeechRecognition ?? found.webkitSpeechRecognition);
}

const canRecord = () => 'MediaRecorder' in window && 'mediaDevices' in navigator;

export const canHear = (): boolean => recognitionClass() !== undefined || canRecord();

export interface Hearing {
  /** Words the browser recognised itself. */
  onWords: (words: string) => void;
  /** A recording for the server to transcribe. */
  onClip: (clip: Blob) => void;
  /** Why nothing was heard; empty when the fan stopped it. */
  onFail: (message: string) => void;
  /** Recording has begun: it is sent when stopped. */
  onRecording: () => void;
}

export interface Listener {
  /** Finishes: what was said so far is used. */
  stop: () => void;
  /** Gives up: nothing is reported. */
  cancel: () => void;
}

const BLOCKED = 'The microphone is blocked. Allow it in your browser settings.';
const SILENCE = "Didn't hear anything. Try again.";

function record(hearing: Hearing): Listener {
  let recorder: MediaRecorder | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let cancelled = false;
  let stopped = false;

  const run = async (): Promise<void> => {
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      if (!cancelled) hearing.onFail(BLOCKED);
      return;
    }
    const release = (): void => {
      for (const track of stream.getTracks()) track.stop();
    };
    if (cancelled || stopped) {
      release();
      if (!cancelled) hearing.onFail('');
      return;
    }
    const type = TYPES.find((t) => MediaRecorder.isTypeSupported(t));
    recorder = new MediaRecorder(stream, {
      ...(type === undefined ? {} : { mimeType: type }),
      audioBitsPerSecond: BITS_PER_SECOND,
    });
    const parts: Blob[] = [];
    recorder.ondataavailable = (event) => parts.push(event.data);
    recorder.onstop = () => {
      clearTimeout(timer);
      release();
      if (cancelled) return;
      const clip = new Blob(parts, { type: recorder?.mimeType || type || 'audio/webm' });
      if (clip.size === 0) hearing.onFail(SILENCE);
      else hearing.onClip(clip);
    };
    recorder.start();
    hearing.onRecording();
    timer = setTimeout(() => recorder?.stop(), MAX_RECORDING_MS);
  };
  void run();

  const stop = (): void => {
    stopped = true;
    if (recorder?.state === 'recording') recorder.stop();
  };
  return {
    stop,
    cancel: () => {
      cancelled = true;
      stop();
    },
  };
}

/** Starts listening; call from a tap, as the microphone needs one. */
export function listen(hearing: Hearing): Listener {
  const Speech = recognitionClass();
  if (!Speech) return record(hearing);

  const recognition = new Speech();
  let current: Listener | undefined;
  let settled = false;
  const settle = (report: () => void): void => {
    if (settled) return;
    settled = true;
    report();
  };
  recognition.lang = 'en-IN';
  recognition.onresult = (event) => {
    const words = event.results[0]?.[0]?.transcript.trim() ?? '';
    networkFailures = 0;
    settle(() => {
      if (words) hearing.onWords(words);
      else hearing.onFail(SILENCE);
    });
  };
  recognition.onerror = ({ error }) => {
    if (error === 'aborted') return;
    if (error === 'not-allowed')
      settle(() => {
        hearing.onFail(BLOCKED);
      });
    else if (error === 'no-speech')
      settle(() => {
        hearing.onFail(SILENCE);
      });
    else {
      // Record instead: this once for a passing fault, from now on if there is no service here.
      if (error === 'network') networkFailures += 1;
      recognitionBroken = !PASSING.has(error) || networkFailures > 1;
      settle(() => {
        if (canRecord()) current = record(hearing);
        else hearing.onFail("Voice isn't working in this browser. Type your question.");
      });
    }
  };
  recognition.onend = () => {
    settle(() => {
      hearing.onFail(SILENCE);
    });
  };
  recognition.start();

  return {
    stop: () => {
      if (current) current.stop();
      else recognition.stop();
    },
    cancel: () => {
      settled = true;
      current?.cancel();
      recognition.abort();
    },
  };
}
