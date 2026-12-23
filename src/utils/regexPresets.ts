import { RegexTokenPreset } from '../types/regex';
import { escapeSlashes, toRegexLiteral } from './regexGenerator';

export const POPULAR_REGEX_PRESETS: RegexTokenPreset[] = [
  {
    id: 'email',
    name: 'Email Address',
    category: 'web',
    pattern: '[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}',
    flags: 'g',
    description: 'Matches standard RFC-compliant email addresses',
    sample: 'Contact support@example.com or admin.team@company.org for details.'
  },
  {
    id: 'url',
    name: 'URL / Web Address',
    category: 'web',
    pattern: 'https?:\\/\\/(?:localhost|(?:[a-zA-Z0-9-]+\\.)+[a-zA-Z]{2,}|\\d{1,3}(?:\\.\\d{1,3}){3})(?::\\d+)?(?:\\/[^\\s]*)?',
    flags: 'g',
    description: 'Matches HTTP and HTTPS URLs with domains, localhost, IPs, ports, and query parameters',
    sample: 'Check https://toolkitz.dev/api/v1?query=test or http://localhost:3000/dashboard'
  },
  {
    id: 'ipv4',
    name: 'IPv4 Address',
    category: 'web',
    pattern: '\\b(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\\b',
    flags: 'g',
    description: 'Matches valid IPv4 addresses (0.0.0.0 to 255.255.255.255)',
    sample: 'Server running at 192.168.1.1 and backup at 10.0.0.254'
  },
  {
    id: 'uuid',
    name: 'UUID / GUID',
    category: 'common',
    pattern: '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}',
    flags: 'gi',
    description: 'Standard 8-4-4-4-12 hex UUID format (v1, v4)',
    sample: 'Transaction ID: 123e4567-e89b-12d3-a456-426614174000 completed.'
  },
  {
    id: 'iso-date',
    name: 'ISO 8601 Date',
    category: 'dates',
    pattern: '\\d{4}-\\d{2}-\\d{2}(?:T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:?\\d{2})?)?',
    flags: 'g',
    description: 'Matches ISO dates such as 2026-09-28 or full ISO timestamps',
    sample: 'Created at 2026-09-28T09:45:00Z, updated at 2026-09-28'
  },
  {
    id: 'iso-timestamp',
    name: 'ISO Timestamp',
    category: 'dates',
    pattern: '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?(?:Z|[+-]\\d{2}:?\\d{2})?',
    flags: 'g',
    description: 'Matches ISO 8601 timestamps with optional milliseconds and timezone',
    sample: '2020-03-12T13:34:56.123Z INFO [org.example.Class]: Process completed successfully.'
  },
  {
    id: 'digits-only',
    name: 'Integer / Float Numbers',
    category: 'numbers',
    pattern: '[-+]?\\d*\\.?\\d+(?:[eE][-+]?\\d+)?',
    flags: 'g',
    description: 'Matches positive or negative integers, decimals, and scientific notation',
    sample: 'The price dropped from +149.99 to 99.50 with a -5% discount. Constant: 6.022e23'
  },
  {
    id: 'hex-color',
    name: 'Hex Color Code',
    category: 'formatting',
    pattern: '#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})\\b',
    flags: 'g',
    description: 'Matches 3, 6, or 8-digit hexadecimal colors',
    sample: 'Background: #ffffff; Accent: #4f46e5; Shadow: #00000033; Short: #abc;'
  },
  {
    id: 'semver',
    name: 'Semantic Version (SemVer)',
    category: 'common',
    pattern: 'v?(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)\\.(?:0|[1-9]\\d*)(?:-[a-zA-Z0-9.-]+)?(?:\\+[a-zA-Z0-9.-]+)?',
    flags: 'g',
    description: 'Matches semantic versions like v2.0.0 or 1.0.0-beta.1',
    sample: 'Upgraded from v1.9.4-rc.2 to 2.0.0+2026'
  },
  {
    id: 'phone-number',
    name: 'Phone Number (International)',
    category: 'common',
    pattern: '\\+?\\d{1,4}?[-.\\s]?\\(?\\d{1,4}?\\)?[-.\\s]?\\d{1,4}[-.\\s]?\\d{1,9}',
    flags: 'g',
    description: 'Matches standard telephone formats with country code and dashes',
    sample: 'Call +1 (555) 234-5678 or international office at +62 812-3456-7890'
  }
];

// ---- Helpers for the code snippets ----
// Each language gets string literals that read back to exactly the pattern / text typed in the tool.

/** Double-quoted string literal. JSON escaping is also valid in JavaScript, Python and Go. */
const quoteJson = (s: string) => JSON.stringify(s);

/** Java string ("...") or Groovy single-quoted string ('...'): escape backslashes, the quote and line breaks. */
const quoteJavaLike = (s: string, quote: '"' | "'") =>
  quote +
  s.replace(/\\/g, '\\\\')
    .replace(quote === '"' ? /"/g : /'/g, '\\' + quote)
    .replace(/\n/g, '\\n')
    .replace(/\r/g, '\\r') +
  quote;

/** PHP single-quoted string: only \\ and \' are escapes there, so $ and other backslashes stay as typed. */
const quotePhp = (s: string) => {
  let out = "'";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "'") out += "\\'";
    else if (ch === '\\') out += i + 1 === s.length || s[i + 1] === '\\' || s[i + 1] === "'" ? '\\\\' : '\\';
    else out += ch;
  }
  return out + "'";
};

/** C# regular string ("..."): backslash escapes; control and line-break characters as \uXXXX. */
const quoteCSharp = (s: string) => {
  let out = '"';
  for (const ch of s) {
    const code = ch.codePointAt(0)!;
    if (ch === '\\') out += '\\\\';
    else if (ch === '"') out += '\\"';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\t') out += '\\t';
    else if (code < 0x20 || code === 0x7f || code === 0x85 || code === 0x2028 || code === 0x2029) out += '\\u' + code.toString(16).padStart(4, '0');
    else out += ch;
  }
  return out + '"';
};

/** C# verbatim string (@"..."): only " is doubled, so a pattern's backslashes read as typed. Not used for line breaks. */
const quoteCSharpPattern = (s: string) =>
  /[\x00-\x1f\x7f\x85\u2028\u2029]/.test(s) ? quoteCSharp(s) : `@"${s.replace(/"/g, '""')}"`;

/** True when the text ends with an odd number of backslashes (a raw / slashy string cannot end like that). */
const endsWithLoneBackslash = (s: string) => /(?:^|[^\\])(?:\\\\)*\\$/.test(s);

/** Split a JavaScript pattern into tokens: an escape (\x) is one token; tokens inside [...] are marked. */
const tokenizePattern = (pattern: string) => {
  const tokens: { text: string; inClass: boolean }[] = [];
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') {
      tokens.push({ text: pattern.slice(i, i + 2), inClass });
      i++;
    } else if (!inClass && ch === '[') {
      tokens.push({ text: ch, inClass: false });
      inClass = true;
    } else if (inClass && ch === ']') {
      inClass = false;
      tokens.push({ text: ch, inClass: false });
    } else {
      tokens.push({ text: ch, inClass });
    }
  }
  return tokens;
};

/** What the pattern uses that some languages cannot handle. */
const patternFeatures = (pattern: string) => {
  const t = tokenizePattern(pattern);
  let lookaround = false, backref = false, namedGroup = false;
  t.forEach((tok, i) => {
    if (tok.inClass) return;
    if (tok.text === '(' && t[i + 1]?.text === '?') {
      const a = t[i + 2]?.text, b = t[i + 3]?.text;
      if (a === '=' || a === '!' || (a === '<' && (b === '=' || b === '!'))) lookaround = true;
      else if (a === '<') namedGroup = true;
    }
    if (/^\\[1-9k]$/.test(tok.text)) backref = true;
  });
  return { lookaround, backref, namedGroup };
};

/** Write JavaScript named groups the way Python (and Go) want them: (?<n>...) → (?P<n>...), \k<n> → (?P=n). */
const toPythonGroupSyntax = (pattern: string) => {
  const t = tokenizePattern(pattern);
  let out = '';
  for (let i = 0; i < t.length; i++) {
    const tok = t[i];
    if (!tok.inClass && tok.text === '(' && t[i + 1]?.text === '?' && t[i + 2]?.text === '<' && t[i + 3] && t[i + 3].text !== '=' && t[i + 3].text !== '!') {
      out += '(?P<';
      i += 2;
    } else if (!tok.inClass && tok.text === '\\k' && t[i + 1]?.text === '<') {
      let j = i + 2, name = '';
      while (j < t.length && t[j].text !== '>') name += t[j++].text;
      out += `(?P=${name})`;
      i = j;
    } else {
      out += tok.text;
    }
  }
  return out;
};

export const CODE_SNIPPET_TEMPLATES = [
  {
    id: 'javascript',
    label: 'JavaScript / TypeScript',
    lang: 'javascript',
    generate: (pattern: string, flags: string, sample: string) => {
      const global = flags.includes('g');
      return `// JavaScript / TypeScript regex match
const regex = ${toRegexLiteral(pattern, flags)};
const str = ${quoteJson(sample)};

// 1. Check if it matches
const isMatch = regex.test(str);
${global ? 'regex.lastIndex = 0; // test() with the g flag moves lastIndex forward: reset it before looping\n' : ''}console.log("Matched:", isMatch);

${global
  ? `// 2. Iterate all matches
let match;
while ((match = regex.exec(str)) !== null) {
  console.log(\`Found "\${match[0]}" at position \${match.index}\`);
  if (match[0] === '') regex.lastIndex++; // empty match: step forward so the loop does not run forever
}`
  : `// 2. First match (turn on the g flag to find all of them)
const match = regex.exec(str);
if (match) {
  console.log(\`Found "\${match[0]}" at position \${match.index}\`);
}`}`;
    }
  },
  {
    id: 'python',
    label: 'Python (re module)',
    lang: 'python',
    generate: (pattern: string, flags: string, sample: string) => {
      const flagList: string[] = [];
      if (flags.includes('i')) flagList.push('re.IGNORECASE');
      if (flags.includes('m')) flagList.push('re.MULTILINE');
      if (flags.includes('s')) flagList.push('re.DOTALL');
      const flagArg = flagList.length > 0 ? `, ${flagList.join(' | ')}` : '';

      const pyPattern = toPythonGroupSyntax(pattern);
      // A raw string keeps backslashes readable; it cannot hold a " or a line break, or end in a lone backslash
      const patternLiteral = !/["\n\r]/.test(pyPattern) && !endsWithLoneBackslash(pyPattern) ? `r"${pyPattern}"` : quoteJson(pyPattern);
      const note = pyPattern !== pattern ? '\n# Note: named groups are written (?P<name>...) and (?P=name) in Python' : '';

      return `# Python (re module) regex match
import re

pattern = ${patternLiteral}${note}
text = ${quoteJson(sample)}

${flags.includes('g')
  ? `# 1. Find all occurrences
for match in re.finditer(pattern, text${flagArg}):
    print(f"Match: '{match.group()}' at indices {match.span()}")
    # Groups: match.groups()`
  : `# 1. Find the first occurrence (turn on the g flag to find all of them)
match = re.search(pattern, text${flagArg})
if match:
    print(f"Match: '{match.group()}' at indices {match.span()}")
    # Groups: match.groups()`}`;
    }
  },
  {
    id: 'golang',
    label: 'Go (regexp)',
    lang: 'go',
    generate: (pattern: string, flags: string, sample: string) => {
      const inline = flags.replace(/[^ims]/g, '');
      // (?P<name>...) works in every Go version; (?<name>...) only from Go 1.22
      const finalPattern = (inline ? `(?${inline})` : '') + toPythonGroupSyntax(pattern);
      const { lookaround, backref } = patternFeatures(pattern);
      const warning = lookaround || backref
        ? `\t// Warning: Go's regexp package (RE2) has no lookahead/lookbehind or back-references,
\t// so MustCompile will panic on this pattern. Rewrite it without them for Go.
`
        : '';
      const patternLiteral = finalPattern.includes('`') ? quoteJson(finalPattern) : `\`${finalPattern}\``;

      return `// Go (regexp package)
package main

import (
	"fmt"
	"regexp"
)

func main() {
	pattern := ${patternLiteral}
${warning}	re := regexp.MustCompile(pattern)
	text := \`${sample.replace(/`/g, '` + "`" + `')}\`

${flags.includes('g')
  ? `	matches := re.FindAllString(text, -1)
	for i, m := range matches {
		fmt.Printf("Match %d: %s\\n", i+1, m)
	}`
  : `	// First match only (turn on the g flag to find all of them)
	if loc := re.FindStringIndex(text); loc != nil {
		fmt.Printf("Match 1: %s\\n", text[loc[0]:loc[1]])
	}`}
}`;
    }
  },
  {
    id: 'php',
    label: 'PHP (preg_match_all)',
    lang: 'php',
    generate: (pattern: string, flags: string, sample: string) => {
      // PHP has no "g" modifier: preg_match_all finds all, preg_match finds the first
      const phpFlags = flags.replace(/[^imsu]/g, '');
      return `<?php
// PHP ${flags.includes('g') ? 'preg_match_all' : 'preg_match'}
$pattern = ${quotePhp(`/${escapeSlashes(pattern)}/${phpFlags}`)};
$text = ${quotePhp(sample)};

${flags.includes('g')
  ? `if (preg_match_all($pattern, $text, $matches, PREG_OFFSET_CAPTURE)) {
    foreach ($matches[0] as $match) {
        echo "Match: " . $match[0] . " at offset " . $match[1] . "\\n";
    }
}`
  : `// First match only (turn on the g flag to find all of them)
if (preg_match($pattern, $text, $match, PREG_OFFSET_CAPTURE)) {
    echo "Match: " . $match[0][0] . " at offset " . $match[0][1] . "\\n";
}`}`;
    }
  },
  {
    id: 'java',
    label: 'Java (java.util.regex)',
    lang: 'java',
    generate: (pattern: string, flags: string, sample: string) => {
      const flagList: string[] = [];
      if (flags.includes('i')) flagList.push('Pattern.CASE_INSENSITIVE');
      if (flags.includes('m')) flagList.push('Pattern.MULTILINE');
      if (flags.includes('s')) flagList.push('Pattern.DOTALL');
      const flagArg = flagList.length > 0 ? `, ${flagList.join(' | ')}` : '';

      return `// Java Pattern & Matcher
import java.util.regex.Pattern;
import java.util.regex.Matcher;

public class RegexDemo {
    public static void main(String[] args) {
        String regex = ${quoteJavaLike(pattern, '"')};
        String text = ${quoteJavaLike(sample, '"')};

        Pattern pattern = Pattern.compile(regex${flagArg});
        Matcher matcher = pattern.matcher(text);

        ${flags.includes('g') ? 'while' : 'if'} (matcher.find()) {${flags.includes('g') ? '' : ' // first match only (turn on the g flag to find all of them)'}
            System.out.println("Match: " + matcher.group() + " at [" + matcher.start() + ", " + matcher.end() + "]");
        }
    }
}`;
    }
  },
  {
    id: 'csharp',
    label: 'C# (.NET Regex)',
    lang: 'csharp',
    generate: (pattern: string, flags: string, sample: string) => {
      const optionList: string[] = [];
      if (flags.includes('i')) optionList.push('RegexOptions.IgnoreCase');
      if (flags.includes('m')) optionList.push('RegexOptions.Multiline');
      if (flags.includes('s')) optionList.push('RegexOptions.Singleline');
      const optionArg = optionList.length > 0 ? `, ${optionList.join(' | ')}` : '';

      // Where .NET reads the same pattern differently from JavaScript
      const tokens = tokenizePattern(pattern).filter((t) => !t.inClass);
      const notes: string[] = [];
      const { namedGroup } = patternFeatures(pattern);
      const unnamedGroup = tokens.some((t, i) => t.text === '(' && tokens[i + 1]?.text !== '?');
      if (namedGroup && unnamedGroup) {
        notes.push('// Note: .NET numbers named groups after the unnamed ones, so read them by name: match.Groups["name"]');
      }
      if (tokens.some((t) => /^\\[dwDW]$/.test(t.text))) {
        notes.push('// Note: in .NET, \\d and \\w also match digits and letters of other scripts (JavaScript: only 0-9, A-Z, a-z, _).');
        notes.push('// Add RegexOptions.ECMAScript for the JavaScript behaviour (it cannot be combined with Singleline).');
      }
      const noteLines = notes.map((n) => `\n        ${n}`).join('');

      return `// C# (.NET System.Text.RegularExpressions)
using System;
using System.Text.RegularExpressions;

class RegexDemo
{
    static void Main()
    {
        string pattern = ${quoteCSharpPattern(pattern)};${noteLines}
        string text = ${quoteCSharp(sample)};

        Regex regex = new Regex(pattern${optionArg});

${flags.includes('g')
  ? `        // All matches
        foreach (Match match in regex.Matches(text))
        {
            Console.WriteLine("Match: {0} at [{1}, {2}]", match.Value, match.Index, match.Index + match.Length);
            // Groups: match.Groups[1].Value, or match.Groups["name"].Value for a named group
        }`
  : `        // First match only (turn on the g flag to find all of them)
        Match match = regex.Match(text);
        if (match.Success)
        {
            Console.WriteLine("Match: {0} at [{1}, {2}]", match.Value, match.Index, match.Index + match.Length);
            // Groups: match.Groups[1].Value, or match.Groups["name"].Value for a named group
        }`}
    }
}`;
    }
  },
  {
    id: 'groovy',
    label: 'Groovy (Katalon Studio)',
    lang: 'groovy',
    generate: (pattern: string, flags: string, sample: string) => {
      // Katalon uses =~ (find / matcher) or ==~ (exact match). Flags go inline, e.g. (?i)
      const flagInline = flags.replace(/[^ims]/g, '');
      const full = (flagInline ? `(?${flagInline})` : '') + pattern;
      // A slashy string ~/.../ keeps backslashes readable. It breaks on $name (read as a Groovy variable),
      // line breaks, a trailing backslash and an empty pattern (~// is a comment), so use Pattern.compile('...') for those patterns.
      const slashyOk = full !== '' && !/[\n\r]/.test(full) && !/\$[A-Za-z_{]/.test(full) && !endsWithLoneBackslash(full);
      const regexLine = slashyOk
        ? `// Groovy pattern operator (slashy string with inline flags)
def regex = ~/${escapeSlashes(full)}/`
        : `// Pattern with inline flags (a slashy string ~/.../ cannot hold this pattern)
def regex = java.util.regex.Pattern.compile(${quoteJavaLike(full, "'")})`;

      return `// Groovy / Katalon Studio Test Case Script
import com.kms.katalon.core.util.KeywordUtil

String text = ${quoteJavaLike(sample, "'")}
${regexLine}

// 1. Find operator (=~) creates a java.util.regex.Matcher
def matcher = (text =~ regex)

if (matcher.find()) {
    KeywordUtil.logInfo("Pattern matched successfully!")
${flags.includes('g')
  ? `
    // Reset and iterate through all occurrences
    matcher.reset()
    int matchCount = 0
    while (matcher.find()) {
        matchCount++
        KeywordUtil.logInfo("Match #\${matchCount}: \${matcher.group()} (at indices \${matcher.start()}-\${matcher.end()})")

        // Access captured groups if any
        if (matcher.groupCount() > 0) {
            (1..matcher.groupCount()).each { groupIndex ->
                KeywordUtil.logInfo("  - Group \${groupIndex}: \${matcher.group(groupIndex)}")
            }
        }
    }`
  : `
    // First match only (turn on the g flag to find all of them)
    KeywordUtil.logInfo("Match #1: \${matcher.group()} (at indices \${matcher.start()}-\${matcher.end()})")
    if (matcher.groupCount() > 0) {
        (1..matcher.groupCount()).each { groupIndex ->
            KeywordUtil.logInfo("  - Group \${groupIndex}: \${matcher.group(groupIndex)}")
        }
    }`}
} else {
    KeywordUtil.markWarning("No match found for pattern: \${regex}")
}

// 2. Quick boolean check (exact full string match using ==~)
boolean isExactMatch = (text ==~ regex)
println "Exact match: " + isExactMatch`;
    }
  }
];

export const REGEX_CHEATSHEET_CATEGORIES = [
  {
    title: 'Character Classes',
    items: [
      { code: '.', desc: 'Any character except newline (unless "s" flag)' },
      { code: '\\d', desc: 'Any digit [0-9]' },
      { code: '\\D', desc: 'Any non-digit [^0-9]' },
      { code: '\\w', desc: 'Word character [a-zA-Z0-9_]' },
      { code: '\\W', desc: 'Non-word character' },
      { code: '\\s', desc: 'Whitespace (space, tab, newline)' },
      { code: '\\S', desc: 'Non-whitespace' },
      { code: '[abc]', desc: 'Any of a, b, or c' },
      { code: '[^abc]', desc: 'Not a, b, or c' },
      { code: '[a-z]', desc: 'Character between a and z' }
    ]
  },
  {
    title: 'Anchors & Boundaries',
    items: [
      { code: '^', desc: 'Start of string (or line in "m" mode)' },
      { code: '$', desc: 'End of string (or line in "m" mode)' },
      { code: '\\b', desc: 'Word boundary' },
      { code: '\\B', desc: 'Non-word boundary' }
    ]
  },
  {
    title: 'Quantifiers',
    items: [
      { code: '*', desc: '0 or more times (greedy)' },
      { code: '+', desc: '1 or more times (greedy)' },
      { code: '?', desc: '0 or 1 time (optional)' },
      { code: '{3}', desc: 'Exactly 3 times' },
      { code: '{2,5}', desc: 'Between 2 and 5 times' },
      { code: '{2,}', desc: '2 or more times' },
      { code: '*?', desc: '0 or more times (lazy / non-greedy)' },
      { code: '+?', desc: '1 or more times (lazy)' }
    ]
  },
  {
    title: 'Groups & Lookaround',
    items: [
      { code: '(abc)', desc: 'Capture group 1' },
      { code: '(?:abc)', desc: 'Non-capturing group' },
      { code: '(?<name>abc)', desc: 'Named capture group' },
      { code: 'a|b', desc: 'Match a OR b' },
      { code: '(?=abc)', desc: 'Positive lookahead' },
      { code: '(?!abc)', desc: 'Negative lookahead' },
      { code: '(?<=abc)', desc: 'Positive lookbehind' },
      { code: '(?<!abc)', desc: 'Negative lookbehind' }
    ]
  }
];
