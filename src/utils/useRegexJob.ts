import { useEffect, useRef, useState } from 'react';
import { REGEX_TIME_LIMIT_MS, runRegexJob } from './regexMatch';
import type { RegexJob, RegexJobResult } from './regexMatch';
import type { RegexWorkerReply, RegexWorkerRequest } from './regexMatch.worker';

// Runs Regex Live Tester jobs in a Web Worker with a time limit, so a slow pattern
// (catastrophic backtracking) can never freeze the page.
// - Only the newest job matters: if a job is still running when the next one comes,
//   that worker is stopped and a fresh one starts.
// - A job that runs longer than REGEX_TIME_LIMIT_MS is stopped: status 'timeout'.
// - The last result stays available while a new job runs, so the screen does not flicker.
// - If the browser cannot start the worker, jobs run on the page as before (no time limit).

export type RegexJobStatus = 'idle' | 'running' | 'done' | 'timeout' | 'error';

export interface RegexJobState {
  status: RegexJobStatus;
  /** Latest finished result (kept while a newer job runs; null after a timeout or error). */
  result: RegexJobResult | null;
  /** True once the current job has been running for a moment (to show "Matching…"). */
  slow: boolean;
  error: string | null;
}

/** Show "Matching…" only when a job takes longer than this, so fast jobs never flicker. */
const SLOW_NOTICE_MS = 200;

const createWorker = (): Worker | null => {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./regexMatch.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
};

export function useRegexJob(job: RegexJob | null): RegexJobState {
  const [state, setState] = useState<RegexJobState>({ status: 'idle', result: null, slow: false, error: null });
  const workerRef = useRef<Worker | null>(null);
  const busyRef = useRef(false);
  const workerFailedRef = useRef(false);
  const jobIdRef = useRef(0);

  useEffect(() => {
    const id = ++jobIdRef.current;

    // A job still running belongs to older input: stop it now
    if (busyRef.current) {
      workerRef.current?.terminate();
      workerRef.current = null;
      busyRef.current = false;
    }

    if (!job) {
      setState({ status: 'idle', result: null, slow: false, error: null });
      return;
    }

    const runOnPage = () => {
      try {
        setState({ status: 'done', result: runRegexJob(job), slow: false, error: null });
      } catch (err: any) {
        setState({ status: 'error', result: null, slow: false, error: err?.message || 'Invalid regular expression syntax' });
      }
    };

    if (workerFailedRef.current) {
      runOnPage();
      return;
    }
    if (!workerRef.current) workerRef.current = createWorker();
    const worker = workerRef.current;
    if (!worker) {
      workerFailedRef.current = true;
      runOnPage();
      return;
    }

    busyRef.current = true;
    setState(prev => ({ ...prev, status: 'running', slow: false }));

    const slowTimer = setTimeout(() => {
      if (jobIdRef.current === id) setState(prev => ({ ...prev, slow: true }));
    }, SLOW_NOTICE_MS);

    const limitTimer = setTimeout(() => {
      if (jobIdRef.current !== id) return;
      worker.terminate();
      if (workerRef.current === worker) workerRef.current = null;
      busyRef.current = false;
      setState({ status: 'timeout', result: null, slow: false, error: null });
    }, REGEX_TIME_LIMIT_MS);

    worker.onmessage = (event: MessageEvent<RegexWorkerReply>) => {
      const reply = event.data;
      if (reply.id !== jobIdRef.current) return;
      clearTimeout(slowTimer);
      clearTimeout(limitTimer);
      busyRef.current = false;
      if (reply.type === 'result') {
        setState({ status: 'done', result: reply.result, slow: false, error: null });
      } else {
        setState({ status: 'error', result: null, slow: false, error: reply.message });
      }
    };

    worker.onerror = (event) => {
      // The worker script could not run (e.g. blocked): fall back to the page from now on
      event.preventDefault();
      if (jobIdRef.current !== id) return;
      clearTimeout(slowTimer);
      clearTimeout(limitTimer);
      worker.terminate();
      if (workerRef.current === worker) workerRef.current = null;
      busyRef.current = false;
      workerFailedRef.current = true;
      runOnPage();
    };

    const request: RegexWorkerRequest = { id, job };
    worker.postMessage(request);

    return () => {
      clearTimeout(slowTimer);
      clearTimeout(limitTimer);
    };
  }, [job]);

  // Stop the worker when leaving the page
  useEffect(() => () => {
    workerRef.current?.terminate();
    workerRef.current = null;
  }, []);

  return state;
}
