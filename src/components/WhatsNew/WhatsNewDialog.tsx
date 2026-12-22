import React, { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { Sparkles, X, CheckCircle2, ArrowRight } from 'lucide-react';
import { RELEASE_NOTES, APP_VERSION } from './releaseNotes';

interface WhatsNewDialogProps {
  onClose: () => void;
}

const shortVersion = (v: string) => v.split('.').slice(0, 2).join('.');

/** "What's new" pop-up: the newest release first, then the one before it. */
const WhatsNewDialog: React.FC<WhatsNewDialogProps> = ({ onClose }) => {
  const closeRef = useRef<HTMLButtonElement>(null);

  // Escape closes; focus starts on the close button so keyboard users land inside the dialog
  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/40 backdrop-blur-[2px] animate-in fade-in duration-200"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="whats-new-title"
        data-testid="whats-new"
        onClick={(e) => e.stopPropagation()}
        className="bg-white rounded-2xl shadow-xl border border-slate-200 w-full max-w-lg max-h-[85vh] flex flex-col animate-in zoom-in-95 duration-200"
      >
        <div className="flex items-start justify-between gap-3 px-6 pt-5 pb-4 border-b border-slate-100">
          <div className="flex items-center gap-3">
            <div className="bg-indigo-50 text-indigo-600 p-2 rounded-xl">
              <Sparkles size={20} />
            </div>
            <div>
              <h2 id="whats-new-title" className="text-lg font-bold text-slate-900">
                What's new in v{shortVersion(APP_VERSION)}
              </h2>
              <p className="text-xs text-slate-500">The latest additions to the toolkit.</p>
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors"
          >
            <X size={18} />
          </button>
        </div>

        <div className="overflow-y-auto px-6 py-4 space-y-6">
          {RELEASE_NOTES.map((note, index) => (
            <section key={note.version} data-release={note.version}>
              <div className="flex items-center gap-2 mb-2">
                <span
                  className={`text-xs font-semibold px-2 py-0.5 rounded-md border ${
                    index === 0
                      ? 'bg-indigo-50 text-indigo-700 border-indigo-200'
                      : 'bg-slate-100 text-slate-600 border-slate-200'
                  }`}
                >
                  v{note.version}
                </span>
                <h3 className="text-sm font-semibold text-slate-800">{note.headline}</h3>
              </div>
              <ul className="space-y-2">
                {note.items.map((item) => (
                  <li key={item.title} className="flex items-start gap-2 text-sm">
                    <CheckCircle2 size={16} className={`shrink-0 mt-0.5 ${index === 0 ? 'text-indigo-500' : 'text-slate-400'}`} />
                    <span className="text-slate-600">
                      <span className="font-medium text-slate-800">{item.title}.</span> {item.detail}
                    </span>
                  </li>
                ))}
              </ul>
              {note.link && (
                <Link
                  to={note.link.to}
                  onClick={onClose}
                  className="mt-3 inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-800"
                >
                  {note.link.label}
                  <ArrowRight size={14} />
                </Link>
              )}
            </section>
          ))}
        </div>

        <div className="px-6 py-4 border-t border-slate-100 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2 text-sm font-semibold text-white bg-indigo-600 hover:bg-indigo-700 rounded-xl shadow-sm transition-all active:scale-95"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
};

export default WhatsNewDialog;
