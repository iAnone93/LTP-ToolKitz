import React, { useEffect, useRef } from 'react';
import { Bold, Italic, RotateCcw } from 'lucide-react';
import { LineEdit } from '../../types';
import { fittedLineSize, textWidth, SCREEN_FONTS, SCREEN_BASELINES, TEXT_BOX_LINE_HEIGHT } from '../../utils/textBoxLayout';

const rgbCss = ([r, g, b]: [number, number, number]) => `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;

interface LineEditOverlayProps {
  edit: LineEdit;
  scale: number;
  isEditing: boolean;
  onStartEdit: () => void;
  /** Typing is done: Enter or a click elsewhere keeps the text; Esc passes the text from before to put back */
  onFinishEdit: (revertText?: string) => void;
  onChange: (edit: LineEdit) => void;
  /** Bring the old line back */
  onRestore: () => void;
}

/** A replaced line: the cover that hides the old text, with the new text drawn where the old one started */
const LineEditOverlay: React.FC<LineEditOverlayProps> = ({ edit, scale, isEditing, onStartEdit, onFinishEdit, onChange, onRestore }) => {
  const size = fittedLineSize(edit);
  const { cover } = edit;
  const textAtStartRef = useRef(edit.text);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isEditing) return;
    textAtStartRef.current = edit.text;
    const input = inputRef.current;
    if (input) {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    }
  }, [isEditing]);

  // A 1.2 line box placed so its baseline sits on the old line's baseline
  const textCss: React.CSSProperties = {
    position: 'absolute',
    left: (edit.textLeft - cover.left) * scale,
    top: (edit.baselineTop - SCREEN_BASELINES[edit.family] * size - cover.top) * scale,
    height: size * TEXT_BOX_LINE_HEIGHT * scale,
    lineHeight: `${size * TEXT_BOX_LINE_HEIGHT * scale}px`,
    fontSize: size * scale,
    fontFamily: SCREEN_FONTS[edit.family],
    fontWeight: edit.bold ? 'bold' : 'normal',
    fontStyle: edit.italic ? 'italic' : 'normal',
    color: rgbCss(edit.color),
    whiteSpace: 'pre'
  };
  const drawnWidth = textWidth(edit.text, { bold: edit.bold, italic: edit.italic, fontSize: size }, edit.family);
  const shrunk = size < edit.fontSize - 0.05;

  return (
    <div
      data-line-edit={edit.id}
      className={`relative group/line ${isEditing ? 'ring-2 ring-sky-500' : 'cursor-text hover:outline hover:outline-1 hover:outline-sky-500'}`}
      style={{ width: cover.width * scale, height: cover.height * scale, background: rgbCss(edit.background) }}
      onMouseDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        if (!isEditing) onStartEdit();
      }}
      title={isEditing ? undefined : `Replaced line (was: "${edit.original}") · click to edit`}
    >
      {/* Marker: this line was replaced (screen only) */}
      <div className="absolute -left-1.5 top-0 bottom-0 w-0.5 rounded bg-sky-500 pointer-events-none" />

      {isEditing && (
        <div
          className="absolute z-[75] bottom-full mb-2 left-0 bg-white border border-gray-200 text-gray-700 rounded-md shadow-xl flex items-center p-1 gap-1 min-w-max text-[11px]"
          onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }} // keeps the typing box focused
          data-line-edit-toolbar
        >
          <div className="flex gap-0.5 border-r border-gray-200 pr-1">
            <button className={`p-1 rounded hover:bg-gray-100 ${edit.bold ? 'bg-indigo-50 text-indigo-600' : ''}`} onClick={() => onChange({ ...edit, bold: !edit.bold })} title="Bold"><Bold size={14} strokeWidth={2.5} /></button>
            <button className={`p-1 rounded hover:bg-gray-100 ${edit.italic ? 'bg-indigo-50 text-indigo-600' : ''}`} onClick={() => onChange({ ...edit, italic: !edit.italic })} title="Italic"><Italic size={14} /></button>
          </div>
          {shrunk && <span className="px-1 text-amber-700" title={`Smaller than the original ${Math.round(edit.fontSize * 10) / 10} pt so it fits the old line`}>Shrunk to {Math.round(size * 10) / 10} pt</span>}
          <button className="px-1.5 py-1 rounded hover:bg-gray-100 flex items-center gap-1" onClick={onRestore} title="Bring the old line back">
            <RotateCcw size={13} /> Restore original
          </button>
        </div>
      )}

      {isEditing ? (
        <input
          ref={inputRef}
          type="text"
          value={edit.text}
          onChange={(e) => onChange({ ...edit, text: e.target.value })}
          onBlur={() => onFinishEdit()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') onFinishEdit();
            if (e.key === 'Escape') {
              e.preventDefault();
              onFinishEdit(textAtStartRef.current);
            }
          }}
          spellCheck={false}
          className="bg-transparent outline-none border-none p-0 m-0"
          style={{ ...textCss, width: Math.max(edit.textWidth, drawnWidth) * scale + 12 }}
        />
      ) : (
        <div style={textCss} className="pointer-events-none">{edit.text}</div>
      )}

      {!isEditing && (
        <button
          className="absolute -top-3 -right-3 p-1 bg-white text-slate-600 border border-slate-300 rounded-full cursor-pointer opacity-0 group-hover/line:opacity-100 transition-opacity shadow-md hover:text-sky-700 z-30"
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); onRestore(); }}
          title="Restore original line"
        >
          <RotateCcw size={12} />
        </button>
      )}
    </div>
  );
};

export default LineEditOverlay;
