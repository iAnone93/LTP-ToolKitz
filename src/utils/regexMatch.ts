import { RegexMatchItem } from '../types/regex';

// Runs the user's pattern on the test text for the Regex Live Tester: the match list and the
// Substitution result. Kept free of React and the DOM so it can run in a Web Worker
// (regexMatch.worker.ts) and be tested on its own.

/** At most this many matches are listed and highlighted. */
export const MAX_MATCHES = 5000;

/** A job that runs longer than this is stopped (see useRegexJob.ts). */
export const REGEX_TIME_LIMIT_MS = 1000;

export interface RegexJob {
  pattern: string;
  flags: string;
  text: string;
  replacement: string;
}

export interface RegexJobResult {
  /** The text these matches belong to (so positions are never applied to newer text). */
  text: string;
  matches: RegexMatchItem[];
  /** True when there are more matches than MAX_MATCHES in the text. */
  truncated: boolean;
  /** The text after search & replace (or a "Replacement Error: ..." message). */
  substitution: string;
}

/**
 * The name of each capture group in pattern order (undefined for an unnamed group), so
 * names[0] belongs to group 1. Escapes and [...] classes are skipped; (?:...), (?=...),
 * (?!...), (?<=...) and (?<!...) do not capture and are not counted.
 */
export function captureGroupNames(pattern: string): (string | undefined)[] {
  const names: (string | undefined)[] = [];
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '\\') {
      i++; // skip the escaped character
      continue;
    }
    if (inClass) {
      if (c === ']') inClass = false;
      continue;
    }
    if (c === '[') {
      inClass = true;
      continue;
    }
    if (c !== '(') continue;
    if (pattern[i + 1] !== '?') {
      names.push(undefined);
    } else if (pattern[i + 2] === '<' && pattern[i + 3] !== '=' && pattern[i + 3] !== '!') {
      const close = pattern.indexOf('>', i + 3);
      names.push(close > i + 3 ? pattern.slice(i + 3, close) : undefined);
    }
  }
  return names;
}

/** RegExp with the `d` flag (real group positions), or null if this browser lacks it. */
function withIndices(pattern: string, flags: string): RegExp | null {
  try {
    return new RegExp(pattern, flags.includes('d') ? flags : flags + 'd');
  } catch {
    return null;
  }
}

/** Throws (SyntaxError) when the pattern or flags are invalid; check them first with new RegExp. */
export function runRegexJob(job: RegexJob): RegexJobResult {
  const { pattern, flags, text, replacement } = job;
  const plain = new RegExp(pattern, flags);
  const reg = withIndices(pattern, flags) ?? plain;
  const matches: RegexMatchItem[] = [];
  let truncated = false;

  // Group names, checked against what the engine reports (a mismatch means the simple
  // pattern scan above got it wrong: then show numbers only)
  let names = captureGroupNames(pattern);
  const toItem = (match: RegExpExecArray, matchIndex: number): RegexMatchItem => {
    const count = match.length - 1;
    if (names.length !== count || names.some((n) => n !== undefined && !(match.groups && n in match.groups))) {
      names = new Array(count).fill(undefined);
    }
    const indices = (match as RegExpExecArray & { indices?: ([number, number] | undefined)[] }).indices;
    return {
      matchIndex,
      fullMatch: match[0],
      start: match.index,
      end: match.index + match[0].length,
      groups: match.slice(1).map((grp, i) => {
        const pos = indices?.[i + 1];
        return {
          groupIndex: i + 1,
          groupName: names[i],
          match: grp ?? '',
          start: pos ? pos[0] : -1,
          end: pos ? pos[1] : -1,
          matched: grp !== undefined,
        };
      }),
    };
  };

  if (reg.global) {
    let match: RegExpExecArray | null;
    while ((match = reg.exec(text)) !== null) {
      if (matches.length >= MAX_MATCHES) {
        // One more match exists beyond the limit
        truncated = true;
        break;
      }
      matches.push(toItem(match, matches.length));

      // Prevent infinite zero-width match loop (e.g. `^`, `\b`)
      if (match[0].length === 0) {
        reg.lastIndex++;
      }
    }
  } else {
    const match = reg.exec(text);
    if (match) {
      matches.push(toItem(match, 0));
    }
  }

  let substitution: string;
  try {
    // A fresh RegExp, so the lastIndex left by the loop above cannot affect the replace
    substitution = text.replace(new RegExp(pattern, flags), replacement);
  } catch (e: any) {
    substitution = `Replacement Error: ${e.message}`;
  }

  return { text, matches, truncated, substitution };
}
