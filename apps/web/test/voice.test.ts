import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

class FakeRecognition {
  static last: FakeRecognition;
  lang = '';
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
  constructor() {
    FakeRecognition.last = this;
  }
}

class FakeRecorder {
  static isTypeSupported = (type: string) => type === 'audio/mp4';
  state = 'inactive';
  mimeType = 'audio/mp4';
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = 'recording';
  }
  stop() {
    this.state = 'inactive';
    this.ondataavailable?.({ data: new Blob(['sound']) });
    this.onstop?.();
  }
}

const track = { stop: vi.fn() };
const hearing = () => ({ onWords: vi.fn(), onClip: vi.fn(), onFail: vi.fn(), onRecording: vi.fn() });
/** A fresh module each time: it remembers a broken recogniser. */
const load = async () => import('../src/lib/voice');

beforeEach(() => {
  vi.resetModules();
  track.stop.mockClear();
  vi.stubGlobal('window', { webkitSpeechRecognition: FakeRecognition, MediaRecorder: FakeRecorder });
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: () => Promise.resolve({ getTracks: () => [track] }) },
  });
  vi.stubGlobal('MediaRecorder', FakeRecorder);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('voice input', () => {
  it('uses the browser’s recognition when it works', async () => {
    const h = hearing();
    (await load()).listen(h);
    FakeRecognition.last.onresult!({ results: [[{ transcript: ' what is the score ' }]] });
    FakeRecognition.last.onend!();
    expect(h.onWords).toHaveBeenCalledWith('what is the score');
    expect(h.onFail).not.toHaveBeenCalled();
  });

  it('records instead when recognition has no network', async () => {
    const voice = await load();
    const h = hearing();
    const listener = voice.listen(h);
    const recognition = FakeRecognition.last;
    recognition.onerror!({ error: 'network' });
    recognition.onend!();
    await vi.waitFor(() => {
      expect(h.onRecording).toHaveBeenCalled();
    });
    listener.stop();
    expect((h.onClip.mock.calls[0]![0] as Blob).type).toBe('audio/mp4');
    expect(track.stop).toHaveBeenCalled();
    expect(h.onFail).not.toHaveBeenCalled();
  });

  /** Whether the next question went to a recogniser again. */
  const usesRecognition = (voice: Awaited<ReturnType<typeof load>>) => {
    const before = FakeRecognition.last;
    voice.listen(hearing()).cancel();
    return FakeRecognition.last !== before;
  };

  it('tries recognition again after one network failure, not after two', async () => {
    const voice = await load();
    voice.listen(hearing());
    FakeRecognition.last.onerror!({ error: 'network' });
    expect(usesRecognition(voice)).toBe(true);
    voice.listen(hearing());
    FakeRecognition.last.onerror!({ error: 'network' });
    expect(usesRecognition(voice)).toBe(false);
  });

  it('gives recognition up at once where there is no service', async () => {
    const voice = await load();
    voice.listen(hearing());
    FakeRecognition.last.onerror!({ error: 'service-not-allowed' });
    expect(usesRecognition(voice)).toBe(false);
  });

  it('stops recording by itself after 15 s', async () => {
    vi.stubGlobal('window', { MediaRecorder: FakeRecorder });
    vi.useFakeTimers();
    const h = hearing();
    const voice = await load();
    voice.listen(h);
    await vi.advanceTimersByTimeAsync(voice.MAX_RECORDING_MS);
    expect(h.onClip).toHaveBeenCalledTimes(1);
  });

  it('says why nothing was heard', async () => {
    const h = hearing();
    const voice = await load();
    voice.listen(h);
    FakeRecognition.last.onerror!({ error: 'not-allowed' });
    expect(h.onFail).toHaveBeenCalledWith(expect.stringContaining('blocked'));
  });

  it('reports nothing once cancelled', async () => {
    vi.stubGlobal('window', { MediaRecorder: FakeRecorder });
    const h = hearing();
    (await load()).listen(h).cancel();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(h.onClip).not.toHaveBeenCalled();
    expect(h.onFail).not.toHaveBeenCalled();
    expect(track.stop).toHaveBeenCalled();
  });
});
