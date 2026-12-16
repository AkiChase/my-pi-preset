/**
 * Zero-dependency CJK + ASCII hybrid tokenizer and BM25 entry scorer for
 * `memory_search` and `/memory search`.
 */

const ASCII_TOKEN_RE = /[a-z0-9]+(?:[._/-][a-z0-9]+)*/g;
const CJK_RUN_RE = /[\u3400-\u9fff\uf900-\ufaff]+/g;

export interface ParsedSearchQuery {
  rawLower: string;
  phrases: string[];
  terms: string[];
  termWeights: Map<string, number>;
}

/** Tokenize text into lowercase ASCII words/sub-segments and overlapping CJK bigrams (or unigram for 1-char runs). */
export function tokenizeHybridText(text: string): string[] {
  const lower = String(text ?? "").toLowerCase();
  if (!lower.trim()) return [];
  const tokens: string[] = [];

  for (const m of lower.matchAll(ASCII_TOKEN_RE)) {
    const tok = m[0];
    if (tok) tokens.push(tok);
    if (/[._/-]/.test(tok)) {
      for (const part of tok.split(/[._/-]+/)) {
        if (part.length >= 2) tokens.push(part);
      }
    }
  }

  for (const m of lower.matchAll(CJK_RUN_RE)) {
    const run = m[0];
    if (run.length === 1) {
      tokens.push(run);
    } else {
      for (let i = 0; i < run.length - 1; i++) {
        tokens.push(run.slice(i, i + 2));
      }
    }
  }

  return tokens;
}

export function parseHybridSearchQuery(query: string): ParsedSearchQuery {
  const rawLower = String(query ?? "").trim().toLowerCase();
  if (!rawLower) {
    return { rawLower: "", phrases: [], terms: [], termWeights: new Map() };
  }
  const phrases = Array.from(new Set(rawLower.split(/\s+/).filter(Boolean)));
  const termWeights = new Map<string, number>();

  for (const tok of tokenizeHybridText(rawLower)) {
    const weight = /^[a-z0-9]/.test(tok) ? 1.2 : 1.0;
    termWeights.set(tok, Math.max(termWeights.get(tok) ?? 0, weight));
  }

  if (termWeights.size === 0) {
    for (const p of phrases) termWeights.set(p, 1.0);
  }

  return {
    rawLower,
    phrases,
    terms: Array.from(termWeights.keys()),
    termWeights,
  };
}

export interface SearchableMemoryDoc {
  id: string;
  text: string;
  headingText?: string;
  kindBonus: number;
  dateStr?: string;
}

export interface ScoredMemoryDoc {
  id: string;
  score: number;
  matchedTerms: number;
}

const BM25_K1 = 1.2;
const BM25_B = 0.75;

function parseRecencyBonus(dateStr: string | undefined, nowMs: number): number {
  if (!dateStr) return 0;
  const ts = Date.parse(dateStr);
  if (!Number.isFinite(ts)) return 0;
  const ageDays = Math.max(0, (nowMs - ts) / 86_400_000);
  return 1.5 / (1 + ageDays / 14);
}

/**
 * Score a corpus of memory entries against a parsed hybrid query using BM25 +
 * exact-phrase/heading bonuses + kind priority + mild recency decay.
 */
export function scoreMemoryDocsBm25(
  parsed: ParsedSearchQuery,
  docs: SearchableMemoryDoc[],
  nowMs = Date.now(),
): ScoredMemoryDoc[] {
  if (parsed.terms.length === 0 || docs.length === 0) return [];

  const docCount = docs.length;
  const docTokenCounts: Array<Map<string, number>> = [];
  const docLengths: number[] = [];
  const docFreq = new Map<string, number>();

  for (const doc of docs) {
    const toks = tokenizeHybridText(doc.text);
    const tf = new Map<string, number>();
    for (const t of toks) tf.set(t, (tf.get(t) ?? 0) + 1);
    docTokenCounts.push(tf);
    docLengths.push(Math.max(1, toks.length));

    for (const qTerm of parsed.terms) {
      if (tf.has(qTerm)) docFreq.set(qTerm, (docFreq.get(qTerm) ?? 0) + 1);
    }
  }

  const avgDocLen = docLengths.reduce((sum, len) => sum + len, 0) / Math.max(1, docCount);
  const results: ScoredMemoryDoc[] = [];

  for (let i = 0; i < docCount; i++) {
    const doc = docs[i]!;
    const tfMap = docTokenCounts[i]!;
    const docLen = docLengths[i]!;
    const lowerText = doc.text.toLowerCase();
    const lowerHeading = (doc.headingText ?? "").toLowerCase();

    let bm25 = 0;
    let matchedTerms = 0;

    for (const qTerm of parsed.terms) {
      const freq = tfMap.get(qTerm) ?? 0;
      const fallbackSubstr = freq === 0 && qTerm.length >= 2 && lowerText.includes(qTerm) ? 1 : 0;
      const effectiveFreq = freq || fallbackSubstr;
      if (effectiveFreq === 0) continue;

      matchedTerms++;
      const df = Math.max(1, docFreq.get(qTerm) ?? 1);
      const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
      const num = effectiveFreq * (BM25_K1 + 1);
      const den = effectiveFreq + BM25_K1 * (1 - BM25_B + BM25_B * (docLen / avgDocLen));
      const weight = parsed.termWeights.get(qTerm) ?? 1.0;
      bm25 += idf * (num / den) * weight;
    }

    let exactPhraseHits = 0;
    for (const phrase of parsed.phrases) {
      if (lowerText.includes(phrase)) exactPhraseHits++;
    }
    if (matchedTerms === 0 && exactPhraseHits === 0) continue;

    const coverageRatio = matchedTerms / Math.max(1, parsed.terms.length);
    if (parsed.terms.length >= 4 && exactPhraseHits === 0 && matchedTerms < 2) continue;

    let score = bm25 * 4;
    if (parsed.rawLower.length >= 2 && lowerText.includes(parsed.rawLower)) score += 8;
    if (exactPhraseHits > 0) score += exactPhraseHits === parsed.phrases.length ? 6 : exactPhraseHits * 2;
    score += coverageRatio * 5;
    if (lowerHeading) {
      if (parsed.rawLower.length >= 2 && lowerHeading.includes(parsed.rawLower)) score += 4;
      else {
        const headingHits = parsed.terms.filter(t => lowerHeading.includes(t)).length;
        score += (headingHits / Math.max(1, parsed.terms.length)) * 2.5;
      }
    }
    score += doc.kindBonus;
    score += parseRecencyBonus(doc.dateStr, nowMs);

    results.push({ id: doc.id, score: Number(score.toFixed(4)), matchedTerms });
  }

  return results;
}
