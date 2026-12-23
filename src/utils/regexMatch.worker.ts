import { runRegexJob } from './regexMatch';
import type { RegexJob, RegexJobResult } from './regexMatch';

// Runs the Regex Live Tester's pattern off the main thread. A pattern with catastrophic
// backtracking can take minutes; here it only blocks this worker, which the page stops
// after the time limit (see useRegexJob.ts). Nothing leaves the browser.
//
// Request:  { id, job }
// Replies:  { id, type: 'result', result }
//           { id, type: 'error', message }

export interface RegexWorkerRequest {
  id: number;
  job: RegexJob;
}

export type RegexWorkerReply =
  | { id: number; type: 'result'; result: RegexJobResult }
  | { id: number; type: 'error'; message: string };

// The DOM typings describe window.postMessage; inside a worker it takes a single message
const workerScope = self as unknown as {
  postMessage: (message: RegexWorkerReply) => void;
  onmessage: ((event: MessageEvent<RegexWorkerRequest>) => void) | null;
};

workerScope.onmessage = (event) => {
  const { id, job } = event.data;
  try {
    workerScope.postMessage({ id, type: 'result', result: runRegexJob(job) });
  } catch (err: any) {
    workerScope.postMessage({ id, type: 'error', message: err?.message || 'Invalid regular expression syntax' });
  }
};
