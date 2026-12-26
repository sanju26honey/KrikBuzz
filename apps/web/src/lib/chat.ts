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
 * messages that arrived while it was being fetched, those not in `heldBefore`, are kept beside it.
 */
export function latestPage(
  { messages, retracted }: ChatState,
  page: ChatMessage[],
  heldBefore: ReadonlySet<string>,
): ChatState {
  return tidy([...page, ...messages.filter((m) => !heldBefore.has(m.id))], retracted);
}

export function olderPage({ messages, retracted }: ChatState, page: ChatMessage[]): ChatState {
  return tidy([...page, ...messages], retracted);
}

const editionNumber = (id: string) => Number(id.slice(id.lastIndexOf(':') + 1));

/** "8.1", counted as the ball feed counts it. */
export const overBall = ({ over, ball }: NonNullable<ChatMessage['at']>): string => `${over - 1}.${ball}`;

/** The heading a message sits under; it changes with the innings, and with each replay of the match. */
export function chatSection(at: ChatMessage['at'], currentEdition: string | undefined): string | undefined {
  if (!at) return undefined;
  const back = currentEdition ? editionNumber(currentEdition) - editionNumber(at.editionId) : 0;
  const match = back <= 0 ? 'This match' : back === 1 ? 'Last match' : `${back} matches ago`;
  return `${match}, ${at.innings === 1 ? '1st' : '2nd'} innings`;
}
