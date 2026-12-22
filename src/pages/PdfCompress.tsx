import React, { useState, useRef, useEffect } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowLeft,
  Shrink,
  UploadCloud,
  Download,
  FileText,
  AlertCircle,
  AlertTriangle,
  Loader2,
  FileCheck,
  RefreshCw,
  ShieldCheck,
  Eye,
  ChevronDown,
  SlidersHorizontal
} from 'lucide-react';
import type { PdfCompressInfo, PdfCompressReport, PdfCompressSettings, ImageSkipReason } from '../utils/pdfCompress';
import type { PdfCompressWorkerRequest } from '../utils/pdfCompress.worker';

type PresetId = 'light' | 'balanced' | 'strong';

const PRESETS: { id: PresetId; label: string; hint: string; settings: PdfCompressSettings }[] = [
  { id: 'light', label: 'Light', hint: 'Best quality', settings: { targetDpi: 200, jpegQuality: 0.85, losslessToJpeg: false } },
  { id: 'balanced', label: 'Balanced', hint: 'Recommended', settings: { targetDpi: 150, jpegQuality: 0.75, losslessToJpeg: false } },
  { id: 'strong', label: 'Strong', hint: 'Smallest file', settings: { targetDpi: 100, jpegQuality: 0.6, losslessToJpeg: true } }
];

const DEFAULT_SETTINGS = PRESETS[1].settings;
const DPI_RANGE = { min: 72, max: 300 };
const QUALITY_RANGE = { min: 40, max: 95 };

const describeSettings = (s: PdfCompressSettings) =>
  `${s.targetDpi} DPI · ${Math.round(s.jpegQuality * 100)}% quality${s.losslessToJpeg ? ' · all as JPEG' : ''}`;

const sameSettings = (a: PdfCompressSettings, b: PdfCompressSettings) =>
  a.targetDpi === b.targetDpi && a.jpegQuality === b.jpegQuality && a.losslessToJpeg === b.losslessToJpeg;

// Plain-language reasons for pictures that were left as they are
const SKIP_REASONS: Record<ImageSkipReason, string> = {
  small: 'already small',
  noSaving: 'would not get meaningfully smaller',
  format: 'stored in a format the browser cannot re-save (JPEG 2000, JBIG2 or fax)',
  color: 'use a colour format that cannot be re-saved safely (for example CMYK)',
  unreadable: 'could not be read'
};

interface ProgressState {
  stage: string;
  done: number;
  total: number;
}

interface CompressedResult {
  url: string;
  fileName: string;
  report: PdfCompressReport;
}

type WorkerReply =
  | { id: number; type: 'progress'; stage: string; done: number; total: number }
  | { id: number; type: 'result'; info?: PdfCompressInfo; report?: PdfCompressReport; bytes?: ArrayBuffer }
  | { id: number; type: 'error'; code: string; message: string };

const formatFileSize = (bytes: number): string => {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};

const compressedFileName = (name: string): string => name.replace(/\.pdf$/i, '') + '_compressed.pdf';

const PdfCompress: React.FC = () => {
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<PdfCompressInfo | null>(null);
  const [isInspecting, setIsInspecting] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isCompressing, setIsCompressing] = useState(false);
  const [progress, setProgress] = useState<ProgressState | null>(null);
  const [result, setResult] = useState<CompressedResult | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [settings, setSettings] = useState<PdfCompressSettings>(DEFAULT_SETTINGS);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const workerRef = useRef<Worker | null>(null);
  const requestIdRef = useRef(0);
  // Bumped whenever a different file is picked or the page is reset
  const fileTokenRef = useRef(0);
  const resultUrlRef = useRef<string | null>(null);

  // One worker for the life of the page; closed and blob URL released when leaving
  useEffect(() => {
    return () => {
      workerRef.current?.terminate();
      workerRef.current = null;
      if (resultUrlRef.current) URL.revokeObjectURL(resultUrlRef.current);
    };
  }, []);

  const getWorker = (): Worker => {
    if (!workerRef.current) {
      workerRef.current = new Worker(new URL('../utils/pdfCompress.worker.ts', import.meta.url), { type: 'module' });
    }
    return workerRef.current;
  };

  // Sends one job to the worker and resolves with its final reply (each job has its own id).
  const runJob = (
    type: PdfCompressWorkerRequest['type'],
    bytes: ArrayBuffer,
    onProgress?: (p: ProgressState) => void,
    jobSettings?: PdfCompressSettings
  ) =>
    new Promise<Extract<WorkerReply, { type: 'result' }>>((resolve, reject) => {
      const worker = getWorker();
      const id = ++requestIdRef.current;
      const handleMessage = (event: MessageEvent<WorkerReply>) => {
        const reply = event.data;
        if (reply.id !== id) return;
        if (reply.type === 'progress') {
          onProgress?.({ stage: reply.stage, done: reply.done, total: reply.total });
          return;
        }
        worker.removeEventListener('message', handleMessage);
        if (reply.type === 'error') reject(new Error(reply.message));
        else resolve(reply);
      };
      worker.addEventListener('message', handleMessage);
      const request: PdfCompressWorkerRequest = { id, type, bytes, settings: jobSettings };
      worker.postMessage(request, [bytes]);
    });

  const clearResult = () => {
    if (resultUrlRef.current) {
      URL.revokeObjectURL(resultUrlRef.current);
      resultUrlRef.current = null;
    }
    setResult(null);
  };

  const loadFile = async (picked: File) => {
    setErrorMessage(null);
    clearResult();
    setInfo(null);

    if (!(picked.type === 'application/pdf' || picked.name.toLowerCase().endsWith('.pdf'))) {
      setFile(null);
      setErrorMessage('Please select a PDF file (.pdf).');
      return;
    }

    setFile(picked);
    setIsInspecting(true);
    const token = ++fileTokenRef.current;
    try {
      const reply = await runJob('inspect', await picked.arrayBuffer());
      if (fileTokenRef.current === token && reply.info) setInfo(reply.info);
    } catch (err) {
      if (fileTokenRef.current === token) setErrorMessage((err as Error).message);
    } finally {
      // A newer file may have been picked meanwhile; its own answer decides what is shown
      if (fileTokenRef.current === token) setIsInspecting(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0];
    e.target.value = '';
    if (picked) loadFile(picked);
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const picked = e.dataTransfer.files?.[0];
    if (picked) loadFile(picked);
  };

  const handleCompress = async () => {
    if (!file || !info) return;
    setErrorMessage(null);
    clearResult();
    setIsCompressing(true);
    setProgress({ stage: 'Starting', done: 0, total: 1 });
    try {
      const reply = await runJob('compress', await file.arrayBuffer(), setProgress, settings);
      if (!reply.report || !reply.bytes) throw new Error('Something went wrong while compressing this PDF.');
      const blob = new Blob([reply.bytes], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      resultUrlRef.current = url;
      setResult({ url, fileName: compressedFileName(file.name), report: reply.report });
    } catch (err) {
      setErrorMessage((err as Error).message);
    } finally {
      setIsCompressing(false);
      setProgress(null);
    }
  };

  const resetAll = () => {
    fileTokenRef.current++;
    setIsInspecting(false);
    clearResult();
    setFile(null);
    setInfo(null);
    setErrorMessage(null);
  };

  // A result made with other settings no longer matches what is on screen
  const changeSettings = (next: PdfCompressSettings) => {
    clearResult();
    setSettings(next);
  };

  const activePreset = PRESETS.find((p) => sameSettings(p.settings, settings));
  const skippedEntries = Object.entries(result?.report.imagesSkipped ?? {}).filter(([, n]) => n && n > 0) as [
    ImageSkipReason,
    number
  ][];

  const report = result?.report;
  const savedPercent =
    report && !report.keptOriginal ? Math.round((1 - report.newSize / report.originalSize) * 1000) / 10 : 0;
  const progressPercent = progress && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;

  return (
    <div className="min-h-screen bg-gray-50 flex flex-col font-sans">
      {/* Header */}
      <header className="bg-white border-b border-gray-200 px-6 py-4 flex items-center justify-between shadow-sm sticky top-0 z-20">
        <div className="flex items-center gap-4">
          <Link to="/" className="p-2 -ml-2 mr-1 text-gray-600 hover:bg-gray-100 rounded-md transition-colors">
            <ArrowLeft size={24} />
          </Link>
          <div className="bg-teal-600 p-2 rounded-lg text-white">
            <Shrink size={20} />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-lg sm:text-xl font-bold text-gray-800 tracking-tight">PDF Compression</h1>
              <span className="text-xs font-semibold px-2 py-0.5 bg-teal-50 text-teal-700 rounded-md border border-teal-200 hidden sm:inline-block">
                v2.4
              </span>
            </div>
            <p className="text-xs text-gray-500 hidden sm:block">Make PDF files smaller, right in your browser</p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          {file && (
            <button
              onClick={resetAll}
              disabled={isCompressing}
              className="flex items-center gap-2 px-3 py-2 text-sm font-medium text-gray-600 bg-white border border-gray-300 rounded-lg hover:bg-gray-50 disabled:opacity-50 transition-all"
            >
              <RefreshCw size={16} />
              <span className="hidden sm:inline">Choose Another File</span>
            </button>
          )}
        </div>
      </header>

      {/* Main Container */}
      <main className="flex-1 max-w-3xl w-full mx-auto p-4 sm:p-6 md:p-8 space-y-6">
        {/* Error Notification */}
        {errorMessage && (
          <div className="p-4 bg-red-50 border border-red-200 text-red-700 rounded-xl flex items-center justify-between gap-3 animate-in fade-in duration-200">
            <div className="flex items-center gap-2">
              <AlertCircle size={20} className="text-red-500 shrink-0" />
              <span className="text-sm font-medium">{errorMessage}</span>
            </div>
            <button onClick={() => setErrorMessage(null)} className="text-sm font-bold text-red-500 hover:text-red-700">
              Dismiss
            </button>
          </div>
        )}

        <input
          type="file"
          ref={fileInputRef}
          onChange={handleFileChange}
          accept=".pdf,application/pdf"
          className="hidden"
        />

        {!file ? (
          /* Upload Zone */
          <div
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            onClick={() => fileInputRef.current?.click()}
            className={`border-2 border-dashed rounded-2xl p-12 text-center cursor-pointer transition-all bg-white shadow-sm ${
              isDragging
                ? 'border-teal-500 bg-teal-50/70 scale-[0.99]'
                : 'border-gray-300 hover:border-teal-400 hover:bg-teal-50/20'
            }`}
          >
            <div className="w-20 h-20 bg-teal-100 rounded-full flex items-center justify-center mx-auto mb-4 text-teal-600">
              <UploadCloud size={40} />
            </div>
            <h3 className="text-xl font-bold text-gray-800 mb-2">Select or Drop a PDF to Compress</h3>
            <p className="text-gray-500 mb-6 max-w-md mx-auto text-sm">
              The file is processed on this computer only. Nothing is uploaded.
            </p>
            <button
              type="button"
              className="px-6 py-3 bg-teal-600 text-white font-semibold rounded-xl hover:bg-teal-700 shadow-md transition-all active:scale-95"
            >
              Choose PDF File
            </button>
          </div>
        ) : (
          <>
            {/* Selected File */}
            <section className="bg-white rounded-2xl border border-gray-200 shadow-sm p-5 space-y-4">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 bg-teal-50 text-teal-600 rounded-xl flex items-center justify-center shrink-0">
                  <FileText size={22} />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-gray-800 truncate" title={file.name}>
                    {file.name}
                  </p>
                  <p className="text-xs text-gray-500">
                    {formatFileSize(file.size)}
                    {isInspecting && <span className="ml-2 text-gray-400">• Reading…</span>}
                    {info && (
                      <span className="ml-2">
                        • {info.pageCount} {info.pageCount === 1 ? 'page' : 'pages'}
                      </span>
                    )}
                  </p>
                </div>
              </div>

              {info?.signed && (
                <div
                  data-testid="signed-warning"
                  className="p-3 bg-amber-50 border border-amber-200 text-amber-800 rounded-xl flex items-start gap-2 text-sm"
                >
                  <AlertTriangle size={18} className="text-amber-500 shrink-0 mt-0.5" />
                  <span>
                    This PDF has a digital signature. Compressing rewrites the file, so the signature will no longer
                    be valid in the compressed copy. The original file is not changed.
                  </span>
                </div>
              )}

              {/* Compression level */}
              <div className="space-y-3" data-testid="compress-settings">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-gray-800">Compression level</span>
                  <span className="text-xs text-gray-500" data-testid="settings-summary">
                    {activePreset ? '' : 'Custom · '}
                    {describeSettings(settings)}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Compression level">
                  {PRESETS.map((preset) => {
                    const selected = activePreset?.id === preset.id;
                    return (
                      <button
                        key={preset.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        data-preset={preset.id}
                        onClick={() => changeSettings(preset.settings)}
                        disabled={isCompressing}
                        className={`text-left px-3 py-2.5 rounded-xl border transition-all disabled:opacity-50 ${
                          selected
                            ? 'border-teal-500 bg-teal-50 ring-1 ring-teal-500'
                            : 'border-gray-200 bg-white hover:border-teal-300 hover:bg-teal-50/40'
                        }`}
                      >
                        <span className={`block text-sm font-semibold ${selected ? 'text-teal-800' : 'text-gray-800'}`}>
                          {preset.label}
                        </span>
                        <span className="block text-xs text-gray-500">{preset.hint}</span>
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  aria-expanded={showAdvanced}
                  className="flex items-center gap-1.5 text-xs font-semibold text-gray-600 hover:text-teal-700 transition-colors"
                >
                  <SlidersHorizontal size={14} />
                  Advanced
                  <ChevronDown size={14} className={`transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
                </button>

                {showAdvanced && (
                  <div className="p-3 bg-gray-50 border border-gray-200 rounded-xl space-y-3" data-testid="advanced-settings">
                    <label className="block">
                      <span className="flex justify-between text-xs text-gray-600 mb-1">
                        <span>Image resolution</span>
                        <span className="font-semibold text-gray-800">{settings.targetDpi} DPI</span>
                      </span>
                      <input
                        type="range"
                        data-setting="dpi"
                        min={DPI_RANGE.min}
                        max={DPI_RANGE.max}
                        step={1}
                        value={settings.targetDpi}
                        disabled={isCompressing}
                        onChange={(e) => changeSettings({ ...settings, targetDpi: Number(e.target.value) })}
                        className="w-full accent-teal-600"
                      />
                    </label>
                    <label className="block">
                      <span className="flex justify-between text-xs text-gray-600 mb-1">
                        <span>JPEG quality</span>
                        <span className="font-semibold text-gray-800">{Math.round(settings.jpegQuality * 100)}%</span>
                      </span>
                      <input
                        type="range"
                        data-setting="quality"
                        min={QUALITY_RANGE.min}
                        max={QUALITY_RANGE.max}
                        step={1}
                        value={Math.round(settings.jpegQuality * 100)}
                        disabled={isCompressing}
                        onChange={(e) => changeSettings({ ...settings, jpegQuality: Number(e.target.value) / 100 })}
                        className="w-full accent-teal-600"
                      />
                    </label>
                    <label className="flex items-start gap-2 text-xs text-gray-600 cursor-pointer">
                      <input
                        type="checkbox"
                        data-setting="lossless-to-jpeg"
                        checked={settings.losslessToJpeg}
                        disabled={isCompressing}
                        onChange={(e) => changeSettings({ ...settings, losslessToJpeg: e.target.checked })}
                        className="mt-0.5 accent-teal-600"
                      />
                      <span>
                        <span className="font-semibold text-gray-800">Also save PNG-style pictures as JPEG.</span>{' '}
                        Much smaller, but small text inside screenshots gets slightly soft. When off, those pictures
                        are only scaled down and stay sharp.
                      </span>
                    </label>
                    <p className="text-xs text-gray-500">
                      Pictures are scaled down to this resolution at the size they appear on the page. JPEG pictures
                      are re-saved at this quality. Pictures already below the resolution are only re-saved.
                    </p>
                  </div>
                )}
              </div>

              <div className="p-3 bg-gray-50 border border-gray-200 rounded-xl flex items-start gap-2 text-sm text-gray-600">
                <ShieldCheck size={18} className="text-teal-600 shrink-0 mt-0.5" />
                <span>
                  Only the pictures get smaller. Text, links (including links on pictures), form fields and bookmarks
                  stay exactly as they are. Unused data is also cleaned up.
                </span>
              </div>

              <div className="pt-1 flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-3">
                {isCompressing && progress && (
                  <div className="flex-1 min-w-0" data-testid="compress-progress">
                    <div className="flex justify-between text-xs text-gray-500 mb-1">
                      <span className="truncate">{progress.stage}</span>
                      {progress.total > 1 && (
                        <span className="shrink-0 ml-2">
                          {progress.done} of {progress.total}
                        </span>
                      )}
                    </div>
                    <div className="h-2 bg-gray-100 rounded-full overflow-hidden">
                      <div
                        className="h-full bg-teal-500 transition-all duration-200"
                        style={{ width: `${progressPercent}%` }}
                      />
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  onClick={handleCompress}
                  disabled={!info || isInspecting || isCompressing}
                  className="flex items-center justify-center gap-2 px-6 py-2.5 bg-teal-600 hover:bg-teal-700 text-white font-semibold rounded-xl text-sm transition-all shadow-md active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isCompressing ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      Compressing...
                    </>
                  ) : (
                    <>
                      <Shrink size={16} />
                      Compress PDF
                    </>
                  )}
                </button>
              </div>
            </section>

            {/* Result */}
            {result && report && (
              <section
                data-testid="compress-result"
                className={`border-2 p-6 rounded-2xl shadow-sm space-y-4 animate-in fade-in slide-in-from-top-2 duration-300 ${
                  report.keptOriginal ? 'bg-slate-50 border-slate-300' : 'bg-emerald-50 border-emerald-300'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={`w-12 h-12 rounded-xl flex items-center justify-center shrink-0 ${
                      report.keptOriginal ? 'bg-slate-200 text-slate-600' : 'bg-emerald-100 text-emerald-600'
                    }`}
                  >
                    <FileCheck size={28} />
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-lg font-bold text-gray-900">
                      {report.keptOriginal ? 'Already compact' : `${savedPercent}% smaller`}
                    </h3>
                    <p className="text-sm text-gray-600 mt-1">
                      {report.keptOriginal
                        ? 'A smaller version could not be made, so the download is your original file, unchanged.'
                        : (
                          <>
                            {formatFileSize(report.originalSize)} →{' '}
                            <span className="font-semibold text-gray-800">{formatFileSize(report.newSize)}</span>
                          </>
                        )}
                    </p>
                  </div>
                </div>

                <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                  <div className="bg-white/70 rounded-xl border border-gray-200 px-3 py-2">
                    <dt className="text-xs text-gray-500">Pages</dt>
                    <dd className="font-semibold text-gray-800">{report.pageCount}</dd>
                  </div>
                  <div className="bg-white/70 rounded-xl border border-gray-200 px-3 py-2" data-testid="images-shrunk">
                    <dt className="text-xs text-gray-500">Pictures shrunk</dt>
                    <dd className="font-semibold text-gray-800">
                      {report.imagesShrunk} of {report.imagesTotal}
                    </dd>
                  </div>
                  <div className="bg-white/70 rounded-xl border border-gray-200 px-3 py-2">
                    <dt className="text-xs text-gray-500">Unused objects removed</dt>
                    <dd className="font-semibold text-gray-800">{report.removedObjects}</dd>
                  </div>
                  <div className="bg-white/70 rounded-xl border border-gray-200 px-3 py-2">
                    <dt className="text-xs text-gray-500">Uncompressed parts packed</dt>
                    <dd className="font-semibold text-gray-800">{report.streamsCompressed}</dd>
                  </div>
                </dl>

                {skippedEntries.length > 0 && (
                  <div className="text-xs text-gray-600 bg-white/70 rounded-xl border border-gray-200 px-3 py-2" data-testid="images-skipped">
                    <span className="font-semibold text-gray-800">Pictures left as they are:</span>
                    <ul className="mt-1 space-y-0.5">
                      {skippedEntries.map(([reason, count]) => (
                        <li key={reason} data-skip-reason={reason}>
                          {count} {count === 1 ? 'picture' : 'pictures'} {SKIP_REASONS[reason]}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-end gap-3">
                  <a
                    href={result.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex items-center gap-2 px-4 py-2.5 bg-white border border-emerald-300 text-emerald-800 hover:bg-emerald-100/50 font-medium rounded-xl transition-all shadow-sm text-sm"
                  >
                    <Eye size={16} />
                    Preview
                  </a>
                  <a
                    href={result.url}
                    download={report.keptOriginal ? file.name : result.fileName}
                    className="flex items-center gap-2 px-5 py-2.5 bg-emerald-600 hover:bg-emerald-700 text-white font-semibold rounded-xl transition-all shadow-sm hover:shadow active:scale-95 text-sm"
                  >
                    <Download size={16} />
                    {report.keptOriginal ? 'Download Original' : 'Download Compressed PDF'}
                  </a>
                </div>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
};

export default PdfCompress;
