const DEFAULT_CHARACTERS = 140;
const DEFAULT_NEWLINES = 3;

function positiveInteger(value: number, fallback: number): number {
  return Number.isFinite(value) && Number.isInteger(value) && value >= 1 ? value : fallback;
}

/**
 * Exact-text TV pagination. Limits count Unicode code points, never UTF-16 halves.
 * Empty input has one empty page. Whitespace stays on its original side of a cut;
 * callers can therefore always recover the source with pages.join('').
 */
export function paginateLetter(text: string, maxCharacters = DEFAULT_CHARACTERS, maxNewlines = DEFAULT_NEWLINES): string[] {
  const characters = Array.from(text);
  if (!characters.length) return [''];
  const characterLimit = positiveInteger(maxCharacters, DEFAULT_CHARACTERS);
  const newlineLimit = positiveInteger(maxNewlines, DEFAULT_NEWLINES);
  const pages: string[] = [];
  let offset = 0;
  while (offset < characters.length) {
    let end = Math.min(characters.length, offset + characterLimit);
    let newlines = 0;
    let lineLimited = false;
    for (let index = offset; index < end; index++) {
      // Count CRLF once, while preserving the original characters exactly.
      const isNewline = characters[index] === '\n' || (characters[index] === '\r' && characters[index + 1] !== '\n');
      if (isNewline && ++newlines >= newlineLimit) {
        end = index + 1;
        lineLimited = true;
        break;
      }
    }
    if (end < characters.length && !lineLimited) {
      // Favor a recent word boundary without producing a tiny first page.
      const earliestBoundary = offset + Math.ceil((end - offset) / 2);
      for (let index = end - 1; index >= earliestBoundary - 1; index--) {
        if (/\s/u.test(characters[index]) && !(characters[index] === '\r' && characters[index + 1] === '\n')) {
          end = index + 1;
          break;
        }
      }
    }
    pages.push(characters.slice(offset, end).join(''));
    offset = end; // end is always at least offset + 1, including newline-only text.
  }
  return pages;
}

export interface PresentationMeasurements {
  /** Available text content box in CSS pixels, after padding and surrounding UI. */
  width: number;
  height: number;
  fontSize: number;
  lineHeight: number;
}

/** Conservative text budgets from the measured content box, independent of aspect ratio. */
export function getPresentationLimits({ width, height, fontSize, lineHeight }: PresentationMeasurements): { maxCharacters: number; maxNewlines: number } {
  if (![width, height, fontSize, lineHeight].every(value => Number.isFinite(value) && value > 0)) {
    return { maxCharacters: 1, maxNewlines: 1 };
  }
  // Full-width Korean/emoji can use about one em; leave additional width slack.
  const columns = Math.max(1, Math.floor(width / fontSize * .85));
  // Reserve one line for rounding/font variation, and never assume a line shorter than its glyphs.
  const lines = Math.max(1, Math.floor(height / Math.max(lineHeight, fontSize)) - 1);
  if (lines === 1) return { maxCharacters: 1, maxNewlines: 1 };
  // Explicit line breaks consume room in addition to automatically wrapped text.
  const maxNewlines = Math.min(DEFAULT_NEWLINES, Math.max(1, Math.floor(lines / 3)));
  const textLines = Math.max(1, lines - maxNewlines);
  return { maxCharacters: Math.max(1, Math.min(DEFAULT_CHARACTERS, columns * textLines)), maxNewlines };
}

export interface DrawPresentationTransition {
  hasLoaded: boolean;
  previousDrawnAt: string | null;
  currentDrawnAt: string | null;
  expired: boolean;
}

/** Only live draw transitions autoplay; explicit replay is handled by the UI. */
export function shouldAutoPresentDraw({ hasLoaded, previousDrawnAt, currentDrawnAt, expired }: DrawPresentationTransition): boolean {
  return hasLoaded && !expired && Boolean(currentDrawnAt) && currentDrawnAt !== previousDrawnAt;
}
