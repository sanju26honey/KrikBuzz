/** The chat held on screen: ascending by id, without duplicates or retracted messages. */
import type { ChatMessage } from '@krikbuzz/contracts';

/** A long evening of chat must not grow without bound. */
export const MAX_CHAT = 500;

export interface ChatState {
  messages: ChatMessage[];
  /** Remembered so that a page fetched just before a retraction cannot bring the message back. */
  retracted: string[];
}

export const emptyChat: ChatState = { messages: [], retracted: [] };

function tidy(messages: ChatMessage[], retracted: string[]): ChatState {
  const byId = new Map(messages.map((m) => [m.id, m]));
  for (const id of retracted) byId.delete(id);
  return { messages: [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id)), retracted };
}

export function addMessage({ messages, retracted }: ChatState, message: ChatMessage): ChatState {
  const next = tidy([...messages, message], retracted);
  return { ...next, messages: next.messages.slice(-MAX_CHAT) };
}

export function retract({ messages, retracted }: ChatState, id: string): ChatState {
  return tidy(messages, [...retracted, id].slice(-MAX_CHAT));
}

/**
 * The newest page replaces what was held, so a retraction missed while disconnected takes effect. Only
 * messages that arrived after the page was read are kept.
 */
export function latestPage({ messages, retracted }: ChatState, page: ChatMessage[]): ChatState {
  const last = page.at(-1);
  const newer = last ? messages.filter((m) => Number(m.id) > Number(last.id)) : [];
  return tidy([...page, ...newer], retracted);
}

export function olderPage({ messages, retracted }: ChatState, page: ChatMessage[]): ChatState {
  return tidy([...page, ...messages], retracted);
}
