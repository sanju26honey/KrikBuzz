import type { ChatMessage } from '@krikbuzz/contracts';
import { describe, expect, it } from 'vitest';
import {
  addMessage,
  emptyChat,
  latestPage,
  olderPage,
  retract,
  chatSection,
  overBall,
} from '../src/lib/chat';

const say = (id: number): ChatMessage => ({
  id: String(id),
  matchId: 'demo',
  userId: 'u',
  name: 'Fan',
  text: `message ${id}`,
  ts: id,
});
const ids = (chat: { messages: ChatMessage[] }) => chat.messages.map((m) => Number(m.id));

describe('the chat on screen', () => {
  it('stays in id order without duplicates', () => {
    const chat = [10, 9, 10].reduce((c, id) => addMessage(c, say(id)), emptyChat);
    expect(ids(chat)).toEqual([9, 10]);
    expect(ids(olderPage(chat, [say(2), say(9)]))).toEqual([2, 9, 10]);
  });

  it('never brings a retracted message back', () => {
    const chat = retract(addMessage(emptyChat, say(1)), '1');
    expect(ids(latestPage(chat, [say(1), say(2)], new Set()))).toEqual([2]);
    expect(ids(addMessage(chat, say(1)))).toEqual([]);
  });

  it('takes the newest page as the truth, keeping only what arrived during the fetch', () => {
    const held = [1, 2, 3, 4].reduce((c, id) => addMessage(c, say(id)), emptyChat);
    const before = new Set(held.messages.map((m) => m.id));
    const during = addMessage(held, say(6));
    // 2 and the newest, 4, were retracted while this phone was disconnected.
    expect(ids(latestPage(during, [say(1), say(3), say(5)], before))).toEqual([1, 3, 5, 6]);
    expect(ids(latestPage(during, [], before))).toEqual([6]);
  });
});

describe('where a message was written', () => {
  const at = { editionId: 'demo:1:4', innings: 2 as const, over: 10, ball: 5 };

  it('gives the over and ball as the feed does', () => {
    expect(overBall(at)).toBe('9.5');
  });

  it('tells replays of the match apart', () => {
    expect(chatSection(at, 'demo:1:4')).toBe('This match, 2nd innings');
    expect(chatSection(at, 'demo:1:5')).toBe('Last match, 2nd innings');
    expect(chatSection(at, 'demo:1:7')).toBe('3 matches ago, 2nd innings');
    expect(chatSection(undefined, 'demo:1:4')).toBeUndefined();
  });
});
