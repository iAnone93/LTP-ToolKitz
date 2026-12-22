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
