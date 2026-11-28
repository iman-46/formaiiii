import type { DocumentChunk } from '../types';

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'in', 'on', 'at', 'to', 'for', 'of', 'with',
  'by', 'from', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had',
  'do', 'does', 'did', 'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might',
  'must', 'this', 'that', 'these', 'those', 'it', 'its', 'they', 'their', 'them', 'we',
  'our', 'you', 'your', 'i', 'me', 'my', 'what', 'when', 'where', 'which', 'who', 'whom',
  'how', 'why', 'as', 'into', 'about', 'after', 'before', 'between', 'during', 'under',
  'above', 'below', 'all', 'any', 'both', 'each', 'few', 'more', 'most', 'other', 'some',
  'such', 'no', 'nor', 'not', 'only', 'own', 'same', 'so', 'than', 'too', 'very',
]);

function normalizeToken(word: string): string {
  const lower = word.toLowerCase().replace(/^[^a-z0-9$%]+|[^a-z0-9$%]+$/g, '');
  if (lower.length > 4 && lower.endsWith('ing')) return lower.slice(0, -3);
  if (lower.length > 4 && lower.endsWith('ed')) return lower.slice(0, -2);
  if (lower.length > 3 && lower.endsWith('es')) return lower.slice(0, -2);
  if (lower.length > 3 && lower.endsWith('s')) return lower.slice(0, -1);
  return lower;
}

export function tokenizeForSearch(text: string): string[] {
  const raw = text.match(/[a-zA-Z0-9$%./-]+/g) || [];
  const out: string[] = [];
  for (const token of raw) {
    const norm = normalizeToken(token);
    if (norm.length >= 2 && !STOP_WORDS.has(norm)) {
      out.push(norm);
    }
  }
  return out;
}

function detectHeading(line: string): string | undefined {
  const trimmed = line.trim();
  if (!trimmed || trimmed.length > 96) return undefined;
  if (/^\[Page\s+\d+\]$/i.test(trimmed)) return undefined;
  if (/^(section|chapter|part|article|clause|appendix|schedule)\s+[0-9a-zivx]+/i.test(trimmed)) {
    return trimmed;
  }
  if (/^(\d+(\.\d+)*|[IVX]+)[.)]\s+[A-Z]/.test(trimmed)) {
    return trimmed;
  }
  if (/^#{1,4}\s+/.test(trimmed)) {
    return trimmed.replace(/^#{1,4}\s+/, '');
  }
  if (trimmed.length >= 4 && trimmed.length <= 64 && /^[A-Z0-9\s:&/-]+$/.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

/**
 * Splits extracted PDF/DOCX/TXT text into overlapping chunks with page and section metadata
 * for local Retrieval-Augmented Generation (RAG).
 */
export function chunkDocumentText(
  docId: string,
  extractedText: string,
  options: { targetChars?: number; overlapChars?: number } = {}
): DocumentChunk[] {
  const targetChars = options.targetChars ?? 780;
  const overlapChars = options.overlapChars ?? 140;

  if (!extractedText || !extractedText.trim()) {
    return [];
  }

  const lines = extractedText.split(/\r?\n/);
  interface AnnotatedBlock {
    text: string;
    pageNumber?: number;
    sectionHeading?: string;
    startOffset: number;
  }

  const blocks: AnnotatedBlock[] = [];
  let currentPage: number | undefined = 1;
  let currentHeading: string | undefined;
  let offset = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    const pageMatch = trimmed.match(/^\[Page\s+(\d+)\]$/i);
    if (pageMatch) {
      currentPage = Number(pageMatch[1]);
      offset += line.length + 1;
      continue;
    }

    const heading = detectHeading(trimmed);
    if (heading) {
      currentHeading = heading;
    }

    if (trimmed.length > 0) {
      blocks.push({
        text: trimmed,
        pageNumber: currentPage,
        sectionHeading: currentHeading,
        startOffset: offset,
      });
    }
    offset += line.length + 1;
  }

  if (blocks.length === 0) {
    return [];
  }

  const chunks: DocumentChunk[] = [];
  let bufferLines: AnnotatedBlock[] = [];
  let bufferLen = 0;

  const flushBuffer = () => {
    if (bufferLines.length === 0) return;
    const joined = bufferLines.map((b) => b.text).join('\n');
    const first = bufferLines[0];
    const last = bufferLines[bufferLines.length - 1];
    chunks.push({
      id: `${docId}_chunk_${chunks.length}`,
      docId,
      chunkIndex: chunks.length,
      pageNumber: first.pageNumber,
      sectionHeading: first.sectionHeading || last.sectionHeading,
      text: joined,
      charStart: first.startOffset,
      charEnd: last.startOffset + last.text.length,
    });
  };

  for (const block of blocks) {
    // If a single block is huge, split it by sentences/words
    if (block.text.length > targetChars * 1.25) {
      flushBuffer();
      bufferLines = [];
      bufferLen = 0;

      let cursor = 0;
      while (cursor < block.text.length) {
        let end = Math.min(block.text.length, cursor + targetChars);
        if (end < block.text.length) {
          const lastSentence = block.text.lastIndexOf('. ', end);
          const lastSpace = block.text.lastIndexOf(' ', end);
          if (lastSentence > cursor + targetChars * 0.45) {
            end = lastSentence + 1;
          } else if (lastSpace > cursor + targetChars * 0.5) {
            end = lastSpace;
          }
        }
        const slice = block.text.slice(cursor, end).trim();
        if (slice) {
          chunks.push({
            id: `${docId}_chunk_${chunks.length}`,
            docId,
            chunkIndex: chunks.length,
            pageNumber: block.pageNumber,
            sectionHeading: block.sectionHeading,
            text: slice,
            charStart: block.startOffset + cursor,
            charEnd: block.startOffset + end,
          });
        }
        if (end >= block.text.length) break;
        cursor = Math.max(cursor + 1, end - overlapChars);
      }
      continue;
    }

    const addedLen = block.text.length + (bufferLines.length > 0 ? 1 : 0);
    if (bufferLen + addedLen > targetChars && bufferLines.length > 0) {
      flushBuffer();

      // Retain trailing overlap blocks up to overlapChars
      const carry: AnnotatedBlock[] = [];
      let carryLen = 0;
      for (let i = bufferLines.length - 1; i >= 0; i--) {
        const candidate = bufferLines[i];
        if (carryLen + candidate.text.length > overlapChars && carry.length > 0) break;
        carry.unshift(candidate);
        carryLen += candidate.text.length + 1;
      }
      bufferLines = carry;
      bufferLen = carryLen;
    }

    bufferLines.push(block);
    bufferLen += addedLen;
  }

  flushBuffer();
  return chunks;
}

export interface ScoredChunk {
  chunk: DocumentChunk;
  score: number;
  citationLabel: string;
}

export function formatChunkCitation(chunk: DocumentChunk): string {
  const parts: string[] = [];
  if (chunk.pageNumber) {
    parts.push(`Page ${chunk.pageNumber}`);
  }
  if (chunk.sectionHeading) {
    parts.push(chunk.sectionHeading);
  }
  if (parts.length === 0) {
    parts.push(`Section ${chunk.chunkIndex + 1}`);
  }
  return parts.join(' · ');
}

/**
 * Retrieves the top-K most relevant document chunks for a question using local BM25 +
 * section-heading + exact phrase/number matching. Zero network calls.
 */
export function retrieveRelevantChunks(
  chunks: DocumentChunk[],
  question: string,
  topK = 4
): ScoredChunk[] {
  if (chunks.length === 0) return [];

  const queryTokens = tokenizeForSearch(question);
  const queryLower = question.toLowerCase();
  const queryNumbers = question.match(/\$?\d[\d.,]*/g) || [];

  if (queryTokens.length === 0 && queryNumbers.length === 0) {
    return chunks.slice(0, topK).map((chunk) => ({
      chunk,
      score: 1,
      citationLabel: formatChunkCitation(chunk),
    }));
  }

  const docCount = chunks.length;
  const docFreq = new Map<string, number>();
  const chunkTokensList: string[][] = [];

  for (const chunk of chunks) {
    const combined = `${chunk.sectionHeading || ''} ${chunk.text}`;
    const tokens = tokenizeForSearch(combined);
    chunkTokensList.push(tokens);
    const seen = new Set(tokens);
    for (const t of seen) {
      docFreq.set(t, (docFreq.get(t) || 0) + 1);
    }
  }

  const avgLen =
    chunkTokensList.reduce((sum, arr) => sum + arr.length, 0) / Math.max(1, docCount);
  const k1 = 1.35;
  const b = 0.65;

  const scored: ScoredChunk[] = chunks.map((chunk, idx) => {
    const tokens = chunkTokensList[idx];
    const tfMap = new Map<string, number>();
    for (const t of tokens) {
      tfMap.set(t, (tfMap.get(t) || 0) + 1);
    }

    let score = 0;
    const dl = tokens.length || 1;

    for (const qt of new Set(queryTokens)) {
      const tf = tfMap.get(qt) || 0;
      if (tf === 0) continue;
      const df = docFreq.get(qt) || 0;
      const idf = Math.log(1 + (docCount - df + 0.5) / (df + 0.5));
      const normTf = (tf * (k1 + 1)) / (tf + k1 * (1 - b + (b * dl) / avgLen));
      score += idf * normTf;
    }

    // Boost exact heading or number/date matches
    const lowerText = chunk.text.toLowerCase();
    const lowerHeading = (chunk.sectionHeading || '').toLowerCase();
    for (const qt of queryTokens) {
      if (lowerHeading.includes(qt)) {
        score += 1.4;
      }
    }
    for (const num of queryNumbers) {
      if (lowerText.includes(num.toLowerCase())) {
        score += 2.0;
      }
    }

    // Substring bigram match boost
    const cleanWords = queryLower.split(/\s+/).filter((w) => w.length > 3 && !STOP_WORDS.has(w));
    for (let i = 0; i < cleanWords.length - 1; i++) {
      const phrase = `${cleanWords[i]} ${cleanWords[i + 1]}`;
      if (lowerText.includes(phrase)) {
        score += 1.8;
      }
    }

    return {
      chunk,
      score,
      citationLabel: formatChunkCitation(chunk),
    };
  });

  scored.sort((a, bScore) => {
    if (bScore.score !== a.score) return bScore.score - a.score;
    return a.chunk.chunkIndex - bScore.chunk.chunkIndex;
  });

  const nonZero = scored.filter((item) => item.score > 0);
  if (nonZero.length > 0) {
    return nonZero.slice(0, topK);
  }
  // If no lexical overlap at all, return first couple chunks so model can honestly inspect & mark uncertain
  return scored.slice(0, Math.min(2, topK));
}

/**
 * Splits long documents into section-aware segments (~1,600 chars) for sequential
 * offline LLM simplification without overflowing local model context.
 */
export function splitTextForSimplification(
  text: string,
  maxSegmentChars = 1650
): Array<{ index: number; heading: string; content: string }> {
  const cleaned = text.trim();
  if (!cleaned) return [];
  if (cleaned.length <= maxSegmentChars) {
    return [{ index: 0, heading: 'Document Overview', content: cleaned }];
  }

  const paragraphs = cleaned.split(/\n{2,}/);
  const segments: Array<{ index: number; heading: string; content: string }> = [];
  let currentParts: string[] = [];
  let currentLen = 0;
  let activeHeading = 'Section 1';

  const flush = () => {
    if (currentParts.length === 0) return;
    segments.push({
      index: segments.length,
      heading: activeHeading,
      content: currentParts.join('\n\n'),
    });
    currentParts = [];
    currentLen = 0;
  };

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;

    const firstLine = trimmed.split('\n')[0];
    const detected = detectHeading(firstLine);
    if (detected && currentLen > maxSegmentChars * 0.4) {
      flush();
      activeHeading = detected;
    } else if (detected && currentParts.length === 0) {
      activeHeading = detected;
    }

    if (trimmed.length > maxSegmentChars) {
      flush();
      let pos = 0;
      while (pos < trimmed.length) {
        let end = Math.min(trimmed.length, pos + maxSegmentChars);
        if (end < trimmed.length) {
          const breakPoint = trimmed.lastIndexOf('. ', end);
          if (breakPoint > pos + maxSegmentChars * 0.45) {
            end = breakPoint + 1;
          }
        }
        segments.push({
          index: segments.length,
          heading: activeHeading,
          content: trimmed.slice(pos, end).trim(),
        });
        pos = end;
      }
      continue;
    }

    if (currentLen + trimmed.length + 2 > maxSegmentChars && currentParts.length > 0) {
      flush();
      activeHeading = detected || `Section ${segments.length + 1}`;
    }

    currentParts.push(trimmed);
    currentLen += trimmed.length + 2;
  }

  flush();
  return segments;
}
