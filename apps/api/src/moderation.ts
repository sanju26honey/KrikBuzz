/**
 * The two word filters of chat (decision 22). `blockedReason` runs on every send and must be instant.
 * `isAbusive` judges a reported message: it stands in for the LLM review until the provider chain exists.
 */

const LOOKALIKES: Record<string, string> = { '@': 'a', $: 's', '0': 'o', '1': 'i', '3': 'e', '!': 'i' };

/** Whole words only, each letter repeatable, so "fuuuck" is caught and "Scunthorpe" is not. */
const words = (list: string[], endings = '(?:s|es|ed|er|ers|ing)?'): RegExp => {
  const stems = list.map((word) => word.replace(/[a-z]/g, '$&+')).join('|');
  return new RegExp(`(?<![a-z])(?:${stems})${endings}(?![a-z])`);
};

const PROFANITY = words([
  'fuck',
  'motherfuck',
  'shit',
  'bitch',
  'bastard',
  'asshole',
  'cunt',
  'nigger',
  'nigga',
  'faggot',
  'retard',
  'slut',
  'whore',
  'chutiya',
  'madarchod',
  'bhenchod',
  'bhosdike',
  'gandu',
  'randi',
]);
/** ".in" and ".me" alone are left out: "shot.In the gap" is only a missing space. */
const LINK = /https?:\/\/|www\.|[a-z0-9-]\.(?:(?:com|net|org|xyz|co\.in)(?![a-z])|[a-z]{2,}\/\S)/;
const ABUSE = [
  words(['idiot', 'moron', 'loser', 'scum', 'trash', 'garbage'], 's?'),
  /(?<![a-z])(?:kill|hang) (?:yourself|urself)(?![a-z])/,
  /(?<![a-z])(?:go (?:and )?die|you suck|hate you|shut up)(?![a-z])/,
  // Phone numbers: personal details do not belong in a public chat.
  /(?<!\d)(?:\+?\d[ -]?){10,13}(?!\d)/,
];

const plain = (text: string): string => text.normalize('NFKC').toLowerCase();
/** Undoes the usual letter swaps, only where a letter is next to them so scores stay numbers. A closing "!" stays. */
const unmasked = (text: string): string =>
  plain(text).replace(/(?<=[a-z])[@$013]|[@$013!](?=[a-z])/g, (c) => LOOKALIKES[c] ?? c);

export function blockedReason(text: string): string | undefined {
  if (LINK.test(plain(text))) return 'links are not allowed in chat';
  if (PROFANITY.test(plain(text)) || PROFANITY.test(unmasked(text))) return 'keep it clean, please';
  return undefined;
}

export type Reviewer = (text: string) => Promise<boolean>;

export const isAbusive: Reviewer = (text) =>
  Promise.resolve(ABUSE.some((rule) => rule.test(plain(text)) || rule.test(unmasked(text))));
