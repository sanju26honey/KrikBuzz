import type { ChatMessage } from '@krikbuzz/contracts';
import { describe, expect, it } from 'vitest';
import { addMessage, emptyChat, latestPage, olderPage, retract } from '../src/lib/chat';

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
    expect(ids(latestPage(chat, [say(1), say(2)]))).toEqual([2]);
    expect(ids(addMessage(chat, say(1)))).toEqual([]);
  });

  it('takes the newest page as the truth, keeping only what arrived after it', () => {
    const held = [1, 2, 3, 6].reduce((c, id) => addMessage(c, say(id)), emptyChat);
    // 2 was retracted while this phone was disconnected; 6 arrived during the fetch.
    expect(ids(latestPage(held, [say(3), say(5)]))).toEqual([3, 5, 6]);
  });
});
