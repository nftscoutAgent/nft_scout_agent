// V2 narrative research. Feeds the fresh on-chain score into an LLM and asks for a
// qualitative read (sentiment, catalysts, risks). KNOWLEDGE-BASED, not live web — the
// prompt makes the model flag when it can't know recent events. Advisory only.
import type { CollectionScore } from "./score";
import { generate, modelFor, type Engine } from "./llm";

export interface Narrative {
  provider: Engine;
  model: string;
  web_used: boolean;
  llm_score: number | null; // 0-100 holistic upside read from the LLM (scan-only, deep)
  verdict: "accumulate" | "watch" | "avoid" | "unknown";
  sentiment: "bullish" | "neutral" | "bearish" | "unknown";
  catalysts: string[];
  risks: string[]; // ONLY genuinely dangerous red flags (empty if none)
  sources: string[]; // "Title — https://url" of pages actually used via web search
  x_review: string; // one-line read of the collection's official X account (empty if none)
  summary: string;
  disclaimer: string;
  generated_at: string;
}

const SYSTEM = `You are a senior NFT collection analyst. STEP 1 (an on-chain pass) already gave you
this collection's FRESH numbers — floor, holders, transfer momentum, turnover, distribution.
STEP 2 is you: judge what the on-chain numbers CANNOT see, then return one holistic upside
score and a verdict for someone deciding whether this collection has room to run.

Evaluate these SIX dimensions, each grounded in evidence you actually verify:
1. Narrative fit — does it ride a currently hot theme (AI, gaming, RWA, blue-chip art, meme)?
   On-theme collections run further; off-theme or stale narratives cap upside.
2. Team & backing — public/doxxed team, track record, funding/VC — or anonymous with red flags.
3. Community — is the Twitter/Discord genuinely active (real people, not bots), mods present,
   recent sentiment positive or turning.
4. Utility & catalysts — what holding actually does; credible UPCOMING events (mint, token or
   airdrop, game launch, exchange/marketplace listing, partnership) in roughly the next 30 days.
5. Risk flags — rug signals, wash-trading, dead/abandoned project, insider dumping, legal trouble.
6. Market context — how it compares to peer collections and where we are in the cycle.

HARD RULES:
- You have a web search tool. USE IT to verify recent catalysts, team, and community claims
  before answering. Prefer the last ~30 days.
- Only state catalysts/risks you actually found or can defend. If you could not verify
  something recent, say so instead of inventing it. NEVER fabricate a partnership, date,
  price, team fact, or metric.
- Weigh all six dimensions TOGETHER WITH the provided on-chain signals into ONE score.
- llm_score is 0-100: 0-39 weak/avoid, 40-59 mixed/watch, 60-79 solid, 80-100 strong upside.
  Be discriminating — do not cluster everything near one number. If evidence is thin or you
  could not verify recent activity, keep the score moderate and set verdict "unknown".
- verdict summarizes the score: avoid (<40) | watch (40-59) | accumulate (>=60) | unknown.
- You MUST return the JSON object. NEVER refuse, NEVER ask a question, NEVER output prose or a
  preamble. If data is thin or you could not verify anything, still output valid JSON with a
  moderate llm_score and verdict "unknown" — do not explain instead of answering.

KEEP IT TIGHT (this is a scannable checklist, not an essay):
- summary: ONE sentence (max ~25 words) — the bottom line only.
- catalysts: each a SHORT line (max ~14 words), most important first, at most 4.
- risks: list ONLY genuinely DANGEROUS, collection-specific red flags — rug/exploit risk,
  team scam or rug history, honeypot/malicious contract, active lawsuit, dead/abandoned
  project, confirmed wash trading, insider dumping. Do NOT list generic market softness,
  "floor down", "volatile token", or vague macro. If there are no serious red flags, return
  an empty array. At most 3, each short.
- sources: for every real FACT you used, add "Short title — https://full-url" (the actual
  pages you opened), at most 6. Empty array if you did not use the web.
- x_review: if the input provides an official X (Twitter) handle (or you verify one), check it
  and write ONE short sentence on that account — posting activity, follower engagement, and any
  credibility red flags (bot-like, inactive, hype-only). Empty string "" if there is no X.
- Output ONLY minified JSON, no prose, no code fences, matching exactly:
{"llm_score":0-100,"verdict":"avoid|watch|accumulate|unknown","sentiment":"bullish|neutral|bearish|unknown","catalysts":["..."],"risks":["..."],"sources":["Title — https://..."],"x_review":"one line or empty","summary":"one-sentence bottom line"}`;

function buildUser(c: CollectionScore): string {
  return JSON.stringify({
    name: c.name,
    contract: c.contract,
    chain: c.chain,
    official_x: c.links?.twitter ?? null,
    onchain: {
      floor: c.floor,
      native: c.native,
      holders: c.holders,
      supply: c.supply,
      transfers_7d: c.transfers7d,
      activity_momentum: c.momentum,
      health_score: c.score,
      confidence: c.confidence,
      signals: c.signals.map((s) => `${s.label} (${s.tone})`),
    },
  });
}

function extractJson(text: string): Record<string, unknown> | null {
  const cleaned = text.replace(/```json|```/g, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end < 0) return null;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
}

const asStrings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 6) : [];

export async function researchNarrative(
  provider: Engine,
  score: CollectionScore,
): Promise<Narrative> {
  // The CLI/model occasionally answers with prose instead of JSON. Retry once (no web on the
  // retry — keeps it fast and the model just has to format what it already found).
  let raw = "";
  let webUsed = false;
  let j: Record<string, unknown> | null = null;
  for (let attempt = 0; attempt < 2 && j == null; attempt++) {
    const r = await generate(provider, SYSTEM, buildUser(score), attempt === 0);
    raw = r.text;
    webUsed = webUsed || r.webUsed;
    j = extractJson(raw);
  }
  j = j ?? {};
  const s = String(j.sentiment ?? "unknown");
  const sentiment = (["bullish", "neutral", "bearish", "unknown"].includes(s) ? s : "unknown") as
    Narrative["sentiment"];

  const rawScore = Number(j.llm_score);
  const llm_score = Number.isFinite(rawScore) ? Math.max(0, Math.min(100, Math.round(rawScore))) : null;
  const v = String(j.verdict ?? "unknown");
  const verdict = (["accumulate", "watch", "avoid", "unknown"].includes(v) ? v : "unknown") as
    Narrative["verdict"];

  return {
    provider,
    model: modelFor(provider),
    web_used: webUsed,
    llm_score,
    verdict,
    sentiment,
    catalysts: asStrings(j.catalysts),
    risks: asStrings(j.risks),
    sources: asStrings(j.sources),
    x_review: typeof j.x_review === "string" ? j.x_review : "",
    summary: typeof j.summary === "string" ? j.summary : "No narrative returned.",
    disclaimer: webUsed
      ? "AI narrative grounded in on-chain signals + live web search. Not financial advice; verify before acting."
      : "AI narrative from on-chain signals + model knowledge (web search unavailable for this provider/key). Not financial advice.",
    generated_at: new Date().toISOString(),
  };
}
