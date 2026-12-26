/** The service worker's side of match alerts, kept free of worker globals so it can be tested. */
import { PushPayload } from '@krikbuzz/contracts';

export interface Page {
  url: string;
  visibilityState: DocumentVisibilityState;
}

export function readPayload(text: string | undefined): PushPayload | undefined {
  try {
    return PushPayload.parse(JSON.parse(text ?? ''));
  } catch {
    return undefined;
  }
}

export const showsMatch = (page: Page, matchId: string): boolean =>
  new URL(page.url).pathname === `/match/${matchId}`;

/** A fan looking at the match needs no notification of it (decision 30). */
export function onScreen(payload: PushPayload, pages: readonly Page[]): boolean {
  if (payload.always) return false;
  return pages.some((page) => page.visibilityState === 'visible' && showsMatch(page, payload.matchId));
}
