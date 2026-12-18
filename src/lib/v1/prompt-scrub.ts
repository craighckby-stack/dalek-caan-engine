/**
 * DARLEK CANN: Supreme Code Evolution Controller
 * @file src/lib/v1/prompt-scrub.ts
 * @description Core utility for neutralizing prompt injection markers and enforcing context length invariants.
 */

const MARKER_CONFIG: readonly [RegExp, string][] = [
  // Delimiter blocks
  [/\s*\/={3,}\s*/g, '\u2550\u2550\u2550'],
  [/\s*\-{3,}\s*/g, '\u2014\u2014\u2014'],
  [/\s*`{3,}\s*/g, '\u02CB\u02CB\u02CB'],
  // Strict Role tags enforcement
  [/<\s*(?:system|assistant|user|developer|instructions?)\s*>/gi, '[\u200Btag]'],
  [/<\|[^|>]{1,40}>/g, '[\u200Bmarker]'],
];

const CONTROL_CHARS_REGEX = /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g;

export function scrubSectionMarkers(text: string): string {
  if (!text) return '';
  let scrubbed = text.replace(/\r\n/g, '\n');
  for (const [regex, replacement] of MARKER_CONFIG) {
    scrubbed = scrubbed.replace(regex, replacement);
  }
  scrubbed = scrubbed.replace(CONTROL_CHARS_REGEX, '');
  return scrubbed;
}

function applyBoundedTruncation(scrubbedText: string, maxLength: number): string {
  const indicator = '… [clipped]';
  const indicatorLength = indicator.length;

  if (maxLength <= 0) throw new Error("System Invariant Violation: maxLength must be a positive integer.");
  if (scrubbedText.length <= maxLength) return scrubbedText;
  if (maxLength < indicatorLength) return scrubbedText.slice(0, maxLength);

  const effectiveMaxLength = maxLength - indicatorLength;
  const truncated = scrubbedText.slice(0, effectiveMaxLength);
  return `${truncated}${indicator}`;
}

export function scrubPromptContext(value: unknown, maxLength: number = 4000): string {
  if (typeof value !== 'string') return '';
  const trimmedValue = value.trim();
  const scrubbed = scrubSectionMarkers(trimmedValue);
  return applyBoundedTruncation(scrubbed, maxLength);
}
