import { type ChainEntry, fakeProvider, geminiProvider, groqProvider } from '@krikbuzz/core';
import type { Env } from '../env.js';

/**
 * Groq models, then Gemini models, each with its own budget (decisions 19 and 46). Without any key a
 * development server answers from the fake provider, and production (it has an edge key) from templates only.
 */
export function providerChain(env: Env): ChainEntry[] {
  const { GROQ_API_KEY: groq, GEMINI_API_KEY: gemini } = env;
  const entries: ChainEntry[] = [
    ...(groq === undefined
      ? []
      : env.GROQ_MODELS.map((model) => ({
          provider: groqProvider(groq, model),
          limits: { rpm: env.GROQ_RPM, rpd: env.GROQ_RPD },
        }))),
    ...(gemini === undefined
      ? []
      : env.GEMINI_MODELS.map((model) => ({
          provider: geminiProvider(gemini, model),
          limits: { rpm: env.GEMINI_RPM, rpd: env.GEMINI_RPD },
        }))),
  ];
  if (entries.length > 0 || env.EDGE_KEY !== undefined) return entries;
  return [{ provider: fakeProvider(), limits: { rpm: Infinity, rpd: Infinity } }];
}
