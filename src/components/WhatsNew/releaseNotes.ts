import { version } from '../../../package.json';

// "What's new" notes shown once per version on the landing page. Newest first.
// For a new release: bump package.json, then add its notes at the top of this list.

export const APP_VERSION: string = version;

export interface ReleaseNoteItem {
  title: string;
  detail: string;
}

export interface ReleaseNote {
  version: string;
  headline: string;
  items: ReleaseNoteItem[];
  /** Optional shortcut to the tool the release is about */
  link?: { to: string; label: string };
}

export const RELEASE_NOTES: ReleaseNote[] = [
  {
    version: '2.4.3',
    headline: 'PDF Sign: drag and drop, and a handier cell toolbar',
    items: [
      {
        title: 'Drag and drop files',
        detail: 'Drag a PDF from your computer anywhere onto the page to open it, or a PNG / JPG to add it as a signature. Nothing is uploaded.'
      },
      {
        title: 'Your work is safer',
        detail: 'Opening another PDF asks first when you have unsaved changes. Damaged, empty or password-protected files are explained instead of opened.'
      },
      {
        title: 'Cell toolbar next to your selection',
        detail: 'Merge, style and delete buttons now appear beside the table at the selected cells, so no more scrolling up on long tables.'
      }
    ],
    link: { to: '/pdf-table-placer', label: 'Open PDF Sign' }
  },
  {
    version: '2.4.2',
    headline: 'Regex Live Tester: no more freezes, plus capture groups and C#',
    items: [
      {
        title: 'Slow patterns are stopped',
        detail: 'A pattern that takes longer than 1 second on your text (for example (a+)+$) is stopped with a clear message, and the page stays usable.'
      },
      {
        title: 'Matching runs in the background',
        detail: 'Typing stays smooth, even with long texts. Everything still stays in your browser.'
      },
      {
        title: 'More than 5,000 matches',
        detail: 'The count now shows "5,000+" with a note, instead of quietly stopping at 5,000.'
      },
      {
        title: 'Capture groups are shown',
        detail: 'Each match lists its groups: number, name, value and position, or "not matched" when a group was not used.'
      },
      {
        title: 'New C# code snippet',
        detail: 'The Code tab now also writes the pattern for C# (.NET Regex), with notes where .NET reads it differently.'
      }
    ],
    link: { to: '/regex-live-tester', label: 'Open Regex Live Tester' }
  },
  {
    version: '2.4.1',
    headline: 'Regex Live Tester fixes',
    items: [
      {
        title: 'Code snippets give the right results',
        detail: 'JavaScript no longer skips the first match, and the PHP, Python, Go, Java and Groovy (Katalon) snippets now work as shown.'
      },
      {
        title: 'Presets set their own options',
        detail: 'Picking a preset also turns on the flags it needs, for example "i" for UUID.'
      },
      {
        title: 'Smarter Pattern Builder',
        detail: 'Words with digits or "_" (like admin_user99) are matched whole, and quoted parts work across lines.'
      },
      {
        title: 'Auto-Detect and copy buttons',
        detail: 'Auto-Detect knows numbers like 6.022e23. Copied regexes escape "/", and a blocked clipboard now says "Copy failed".'
      }
    ],
    link: { to: '/regex-live-tester', label: 'Open Regex Live Tester' }
  },
  {
    version: '2.4.0',
    headline: 'New tool: PDF Compression',
    items: [
      {
        title: 'Make PDFs smaller, right in your browser',
        detail: 'Pictures are scaled down to the size they are shown on the page. Nothing is uploaded.'
      },
      {
        title: 'Light, Balanced or Strong',
        detail: 'Pick a level, or fine-tune resolution and JPEG quality under Advanced.'
      },
      {
        title: 'Everything else stays as it is',
        detail: 'Text, links (including links on pictures), form fields and bookmarks are kept.'
      },
      {
        title: 'A clear report',
        detail: 'See the size before and after, and which pictures were left alone and why.'
      },
      {
        title: 'Security updates',
        detail: 'Libraries were updated to fix known security issues.'
      }
    ],
    link: { to: '/pdf-compress', label: 'Try PDF Compression' }
  },
  {
    version: '2.3.0',
    headline: 'PDF Sign & Table Placer: edit the page itself',
    items: [
      {
        title: 'Text boxes',
        detail: 'In the Text tab, click anywhere on a page to add your own text.'
      },
      {
        title: 'Edit existing lines',
        detail: 'Click a line that is already in the PDF to replace or erase it, and restore it any time.'
      },
      {
        title: 'Blank pages',
        detail: 'Add a blank page between pages, or remove it again.'
      },
      {
        title: 'Your choice at download',
        detail: 'Flatten edited pages, or keep them as selectable text.'
      },
      {
        title: 'Table text size',
        detail: 'Make cell text smaller or bigger (6–28 pt); rows grow to fit pasted text.'
      },
      {
        title: 'Faster with long PDFs',
        detail: 'Pages are drawn as you scroll to them.'
      }
    ],
    link: { to: '/pdf-table-placer', label: 'Open Sign & Table Placer' }
  }
];

// Remembered per browser only (local storage); nothing is sent anywhere
const SEEN_KEY = 'ltp_whats_new_seen_version';

/** True when this browser has not yet seen the notes for the current version. */
export const shouldShowWhatsNew = (): boolean => {
  try {
    return localStorage.getItem(SEEN_KEY) !== APP_VERSION;
  } catch {
    // Storage blocked (e.g. strict privacy settings): don't keep popping up
    return false;
  }
};

export const markWhatsNewSeen = (): void => {
  try {
    localStorage.setItem(SEEN_KEY, APP_VERSION);
  } catch {
    // Storage blocked: nothing to remember
  }
};
