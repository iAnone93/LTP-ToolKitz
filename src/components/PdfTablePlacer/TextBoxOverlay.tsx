import React, { useEffect, useRef } from 'react';
import { Bold, Italic, Underline, AlignLeft, AlignCenter, AlignRight, AArrowUp, AArrowDown, Trash2, X } from 'lucide-react';
import { CellStyle, TextBoxData } from '../../types';
import {
  layoutTextBox,
  fontSizeOf,
  TEXT_BOX_PADDING,
  TEXT_BOX_SCREEN_FONT,
  TEXT_BOX_MIN_FONT_SIZE,
  TEXT_BOX_MAX_FONT_SIZE,
  TEXT_BOX_FONT_SIZE_STEP,
  TEXT_BOX_MIN_WIDTH
} from '../../utils/textBoxLayout';

// A press that moves less than this (screen pixels) is a click that starts editing, not a drag
const DRAG_THRESHOLD_PX = 3;

interface TextBoxOverlayProps {
  box: TextBoxData;
  scale: number;
  isEditing: boolean;
  onStartEdit: () => void;
  /** Typing is done: a click elsewhere keeps the text; Esc passes the text from before editing to put back */
  onFinishEdit: (revertText?: string) => void;
  onChange: (box: TextBoxData) => void;
  onRemove: () => void;
}

const TextBoxOverlay: React.FC<TextBoxOverlayProps> = ({ box, scale, isEditing, onStartEdit, onFinishEdit, onChange, onRemove }) => {
  const { lines, fontSize, lineHeight, height } = layoutTextBox(box);
  const style = box.style;
  // The text when editing started, so Esc can put it back
  const textAtStartRef = useRef(box.text);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!isEditing) return;
    textAtStartRef.current = box.text;
    const area = textareaRef.current;
    if (area) {
      area.focus();
      area.setSelectionRange(area.value.length, area.value.length);
    }
  }, [isEditing]);

  const textCss: React.CSSProperties = {
    fontFamily: TEXT_BOX_SCREEN_FONT,
    fontSize: fontSize * scale,
    lineHeight: `${lineHeight * scale}px`,
    fontWeight: style.bold ? 'bold' : 'normal',
    fontStyle: style.italic ? 'italic' : 'normal',
    textDecoration: style.underline ? 'underline' : 'none',
    textAlign: style.align || 'left',
    color: '#000'
  };

  const updateStyle = (change: Partial<CellStyle>) => onChange({ ...box, style: { ...style, ...change } });
  const changeFontSize = (delta: number) => {
    const next = Math.min(TEXT_BOX_MAX_FONT_SIZE, Math.max(TEXT_BOX_MIN_FONT_SIZE, fontSizeOf(style) + delta));
    if (next !== fontSizeOf(style)) updateStyle({ fontSize: next });
  };

  // Press and move: drag the box; press and let go: start typing
  const handleMouseDown = (e: React.MouseEvent) => {
    if (isEditing || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const start = { x: e.clientX, y: e.clientY, boxX: box.x, boxY: box.y };
    let dragging = false;
    const handleMove = (mv: MouseEvent) => {
      const dx = mv.clientX - start.x;
      const dy = mv.clientY - start.y;
      if (!dragging && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
      dragging = true;
      onChange({ ...box, x: start.boxX + dx / scale, y: start.boxY - dy / scale });
    };
    const handleUp = () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
      if (!dragging) onStartEdit();
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
  };

  // Drag the right edge: change the width the text wraps in
  const handleResizeDown = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    const start = { x: e.clientX, width: box.width };
    const handleMove = (mv: MouseEvent) => {
      onChange({ ...box, width: Math.max(TEXT_BOX_MIN_WIDTH, start.width + (mv.clientX - start.x) / scale) });
    };
    const handleUp = () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
    window.addEventListener('mousemove', handleMove);
    window.addEventListener('mouseup', handleUp);
  };

  const toolButton = (active: boolean) => `p-1 rounded hover:bg-gray-100 ${active ? 'bg-indigo-50 text-indigo-600' : ''}`;

  return (
    <div
      data-text-box={box.id}
      className={`relative group/textbox select-none ${
        isEditing
          ? 'ring-2 ring-indigo-500'
          : 'cursor-move hover:outline hover:outline-1 hover:outline-dashed hover:outline-indigo-500 hover:bg-indigo-50/10'
      }`}
      style={{ width: box.width * scale, height: height * scale }}
      onMouseDown={handleMouseDown}
      title={isEditing ? undefined : 'Click to edit · drag to move'}
    >
      {/* Editing toolbar */}
      {isEditing && (
        <div
          className="absolute z-[75] bottom-full mb-2 left-0 bg-white border border-gray-200 text-gray-700 rounded-md shadow-xl flex items-center p-1 gap-1 min-w-max"
          onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }} // keeps the typing box focused
          data-text-box-toolbar
        >
          <div className="flex gap-0.5 border-r border-gray-200 pr-1">
            <button className={toolButton(!!style.bold)} onClick={() => updateStyle({ bold: !style.bold })} title="Bold"><Bold size={14} strokeWidth={2.5} /></button>
            <button className={toolButton(!!style.italic)} onClick={() => updateStyle({ italic: !style.italic })} title="Italic"><Italic size={14} /></button>
            <button className={toolButton(!!style.underline)} onClick={() => updateStyle({ underline: !style.underline })} title="Underline"><Underline size={14} /></button>
          </div>
          <div className="flex gap-0.5 border-r border-gray-200 pr-1 pl-1">
            <button
              className="p-1 rounded hover:bg-gray-100 aria-disabled:opacity-30 aria-disabled:hover:bg-transparent aria-disabled:cursor-default"
              onClick={() => changeFontSize(-TEXT_BOX_FONT_SIZE_STEP)}
              aria-disabled={fontSizeOf(style) <= TEXT_BOX_MIN_FONT_SIZE}
              title={`Smaller text (now ${fontSizeOf(style)} pt)`}
            ><AArrowDown size={14} /></button>
            <button
              className="p-1 rounded hover:bg-gray-100 aria-disabled:opacity-30 aria-disabled:hover:bg-transparent aria-disabled:cursor-default"
              onClick={() => changeFontSize(TEXT_BOX_FONT_SIZE_STEP)}
              aria-disabled={fontSizeOf(style) >= TEXT_BOX_MAX_FONT_SIZE}
              title={`Bigger text (now ${fontSizeOf(style)} pt)`}
            ><AArrowUp size={14} /></button>
          </div>
          <div className="flex gap-0.5 border-r border-gray-200 pr-1 pl-1">
            <button className={toolButton(!style.align || style.align === 'left')} onClick={() => updateStyle({ align: 'left' })} title="Align Left"><AlignLeft size={14} /></button>
            <button className={toolButton(style.align === 'center')} onClick={() => updateStyle({ align: 'center' })} title="Align Center"><AlignCenter size={14} /></button>
            <button className={toolButton(style.align === 'right')} onClick={() => updateStyle({ align: 'right' })} title="Align Right"><AlignRight size={14} /></button>
          </div>
          <div className="flex pl-1">
            <button className="p-1 rounded hover:bg-rose-50 hover:text-rose-600" onClick={onRemove} title="Delete this text box"><Trash2 size={14} /></button>
          </div>
        </div>
      )}

      {isEditing ? (
        <textarea
          ref={textareaRef}
          value={box.text}
          onChange={(e) => onChange({ ...box, text: e.target.value })}
          onBlur={() => onFinishEdit()}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              onFinishEdit(textAtStartRef.current);
            }
          }}
          placeholder="Type here"
          spellCheck={false}
          className="absolute inset-0 w-full h-full resize-none overflow-hidden bg-white/80 outline-none border-none whitespace-pre-wrap break-words placeholder:text-slate-400"
          style={{ ...textCss, padding: TEXT_BOX_PADDING * scale }}
        />
      ) : (
        <div className="absolute inset-0 pointer-events-none" style={{ padding: TEXT_BOX_PADDING * scale }}>
          {lines.map((line, i) => (
            <div key={i} style={{ ...textCss, height: lineHeight * scale, whiteSpace: 'pre' }}>
              {line}
            </div>
          ))}
        </div>
      )}

      {!isEditing && (
        <>
          {/* Delete (top right) */}
          <button
            className="absolute -top-3 -right-3 p-1 bg-red-500 text-white rounded-full cursor-pointer opacity-0 group-hover/textbox:opacity-100 transition-opacity shadow-md hover:bg-red-600 z-30"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => { e.stopPropagation(); onRemove(); }}
            title="Delete this text box"
          >
            <X size={12} />
          </button>
          {/* Width (right edge) */}
          <div
            className="absolute top-0 -right-1 w-2 h-full cursor-ew-resize opacity-0 group-hover/textbox:opacity-100 bg-indigo-500/40 rounded-sm"
            onMouseDown={handleResizeDown}
            data-text-box-width-handle
            title="Drag to change the width"
          />
        </>
      )}
    </div>
  );
};

export default TextBoxOverlay;
