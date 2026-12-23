import React, { useEffect, useRef, useState } from 'react';
import { getPDFDocument } from '../../utils/pdfUtils';
import { Placement, TableData, SignatureData, PlacedTable, PageSlot, TextBoxData, LineEdit } from '../../types';
import { readPageTextLines, PageTextLine } from '../../utils/pdfTextLines';
import {
  ZoomIn,
  ZoomOut,
  FileText,
  ChevronLeft,
  ChevronRight,
  Table2,
  PenTool,
  Sparkles,
  Maximize2,
  Plus,
  X,
  Type
} from 'lucide-react';
import TableOverlay from './TableOverlay';
import SignatureOverlay from './SignatureOverlay';
import TextBoxOverlay from './TextBoxOverlay';
import LineEditOverlay from './LineEditOverlay';

// A page click this soon after a signature drop is the drop itself, not a request to place a table;
// likewise a click that ends typing in a text box only ends the typing
const SIG_DROP_CLICK_MS = 300;
// Pages within this many page-heights of the screen are drawn; the rest stay blank sheets of the right size
const NEAR_PAGES = 2;
const DEFAULT_PAGE_SIZE = { width: 612, height: 792 };

// A name for each sheet that stays the same when blank pages are added or removed before it
const slotKey = (slot: PageSlot) => (slot.kind === 'blank' ? `blank-${slot.id}` : `page-${slot.sourceIndex}`);

interface PDFPreviewProps {
  fileData: ArrayBuffer | null;
  /** The sheets to show, in order: the uploaded pages plus any added blank pages */
  pageSlots: PageSlot[];
  /** Called once the uploaded PDF is read, with its page count */
  onDocumentLoaded: (pageCount: number) => void;
  /** Add a blank page of this size so it becomes page `at` (0-based) */
  onInsertBlankPage: (at: number, size: { width: number; height: number }) => void;
  onRemoveBlankPage: (id: string) => void;
  /** Tables currently placed on the document */
  tables: PlacedTable[];
  /** The active table isn't placed yet: clicking a page places it there */
  canPlaceActiveTable: boolean;
  /** The table being worked on; drawn above the others so a duplicate never hides it */
  activeTableId: string;
  onPlaceActiveTable: (placement: Placement) => void;
  onTablePlacementChange: (id: string, placement: Placement) => void;
  onTableDataChange: (id: string, data: TableData) => void;
  onDeleteTable: (id: string) => void;
  onDuplicateTable: (id: string) => void;
  onCopyTable: (id: string) => void;
  onActivateTable: (id: string) => void;
  signatures: SignatureData[];
  onSignatureUpdate: (sig: SignatureData) => void;
  onSignatureRemove: (id: string) => void;
  /** Text typed onto the pages */
  textBoxes: TextBoxData[];
  /** The Text tab is open: a click on empty page space adds a text box there */
  textMode: boolean;
  editingTextBoxId: string | null;
  /** Add a text box with its top-left corner at x, y (PDF points, y from the bottom) */
  onAddTextBox: (spot: { pageIndex: number; x: number; y: number; pageWidth: number }) => void;
  onEditTextBox: (id: string) => void;
  onFinishTextEdit: (id: string, revertText?: string) => void;
  onTextBoxChange: (box: TextBoxData) => void;
  onTextBoxRemove: (id: string) => void;
  /** Replaced lines of the PDF's own text */
  lineEdits: LineEdit[];
  editingLineEditId: string | null;
  /** A line was clicked (Text tab): start replacing it */
  onStartLineEdit: (edit: Omit<LineEdit, 'id'>) => void;
  onEditLineEdit: (id: string) => void;
  onFinishLineEdit: (id: string, revertText?: string) => void;
  onLineEditChange: (edit: LineEdit) => void;
  onRestoreLine: (id: string) => void;
  onActivePageChange?: (index: number) => void;
  activePageIndex?: number;
  scale?: number;
  onScaleChange?: (scale: number) => void;
  onUploadClick?: () => void;
}

const PDFPreview: React.FC<PDFPreviewProps> = ({
  fileData,
  pageSlots,
  onDocumentLoaded,
  onInsertBlankPage,
  onRemoveBlankPage,
  tables,
  canPlaceActiveTable,
  activeTableId,
  onPlaceActiveTable,
  onTablePlacementChange,
  onTableDataChange,
  onDeleteTable,
  onDuplicateTable,
  onCopyTable,
  onActivateTable,
  signatures,
  onSignatureUpdate,
  onSignatureRemove,
  textBoxes,
  textMode,
  editingTextBoxId,
  onAddTextBox,
  onEditTextBox,
  onFinishTextEdit,
  onTextBoxChange,
  onTextBoxRemove,
  lineEdits,
  editingLineEditId,
  onStartLineEdit,
  onEditLineEdit,
  onFinishLineEdit,
  onLineEditChange,
  onRestoreLine,
  onActivePageChange,
  activePageIndex = 0,
  scale: externalScale,
  onScaleChange,
  onUploadClick
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [pdfDoc, setPdfDoc] = useState<any>(null);
  const [internalScale, setInternalScale] = useState(1.0);
  const [rendering, setRendering] = useState(false);

  const scale = externalScale !== undefined ? externalScale : internalScale;
  const setScale = (newScale: number | ((prev: number) => number)) => {
    const resolved = typeof newScale === 'function' ? newScale(scale) : newScale;
    const clamped = Math.max(0.5, Math.min(3.0, resolved));
    if (onScaleChange) {
      onScaleChange(clamped);
    } else {
      setInternalScale(clamped);
    }
  };

  // --- Drag & Drop State for Signatures ---
  const [dragState, setDragState] = useState<{
    sigId: string;
    offsetX: number; 
    offsetY: number;
    width: number;
    height: number;
    dataUrl: string;
    clientX: number;
    clientY: number;
  } | null>(null);
  // When the last signature drag ended, so the click the browser fires after it is ignored
  const lastSigDragEndRef = useRef(0);
  // When typing in a text box last ended, so the click that ended it doesn't also add a box or place a table
  const lastTextEditEndRef = useRef(0);
  const finishTextEdit = (id: string, revertText?: string) => {
    lastTextEditEndRef.current = performance.now();
    onFinishTextEdit(id, revertText);
  };
  const finishLineEdit = (id: string, revertText?: string) => {
    lastTextEditEndRef.current = performance.now();
    onFinishLineEdit(id, revertText);
  };
  // Each page's size at 100% (rotation included), read on load without drawing anything
  const [pageSizes, setPageSizes] = useState<{ width: number; height: number }[]>([]);
  // Pages on or near the screen (by slotKey): only these are drawn
  const [nearPages, setNearPages] = useState<Set<string>>(() => new Set(['page-0', 'page-1', 'page-2']));

  // The sheets shown, in order; a sheet's place in this list is the pageIndex tables and signatures use
  const slots = pdfDoc ? pageSlots : [];
  const pageCount = slots.length;
  const sizeOfSlot = (slot: PageSlot) =>
    slot.kind === 'blank' ? { width: slot.width, height: slot.height } : pageSizes[slot.sourceIndex] || DEFAULT_PAGE_SIZE;

  // The PDF's own text lines of each page (by page of the uploaded PDF), read only on the Text tab and
  // only for pages near the screen, so opening a document stays as fast as before
  const [textLines, setTextLines] = useState<Record<number, PageTextLine[]>>({});
  const textLinesLoadingRef = useRef<Set<number>>(new Set());
  useEffect(() => {
    setTextLines({});
    textLinesLoadingRef.current = new Set();
  }, [pdfDoc]);
  useEffect(() => {
    if (!textMode || !pdfDoc) return;
    const doc = pdfDoc;
    for (const slot of pageSlots) {
      if (slot.kind !== 'original' || !nearPages.has(slotKey(slot))) continue;
      const source = slot.sourceIndex;
      if (textLinesLoadingRef.current.has(source)) continue;
      textLinesLoadingRef.current.add(source);
      doc
        .getPage(source + 1)
        .then(readPageTextLines)
        .then((lines: PageTextLine[]) => {
          if (doc === pdfDoc) setTextLines(prev => ({ ...prev, [source]: lines }));
        })
        .catch((err: unknown) => console.warn('Could not read the text of page', source + 1, err));
    }
  }, [textMode, pdfDoc, nearPages, pageSlots]);

  useEffect(() => {
    // A newer file replaces this one before it finished loading (e.g. two quick drops):
    // then this load's results are dropped, so a slow older file can never win
    let superseded = false;
    const loadPdf = async () => {
      if (!fileData) {
        setPdfDoc(null);
        setPageSizes([]);
        return;
      }
      try {
        setRendering(true);
        const doc = await getPDFDocument(fileData);
        // Every page's size up front (cheap, nothing is drawn), so each page has its real size
        // and its tables and signatures show even before the page itself is drawn
        const sizes = await Promise.all(
          Array.from({ length: doc.numPages }, async (_, i) => {
            const vp = (await doc.getPage(i + 1)).getViewport({ scale: 1 });
            return { width: vp.width, height: vp.height };
          })
        );
        if (superseded) return;
        setPageSizes(sizes);
        setNearPages(new Set(['page-0', 'page-1', 'page-2']));
        setPdfDoc(doc);
        onDocumentLoaded(doc.numPages);
      } catch (err) {
        if (!superseded) console.error("Error loading PDF", err);
      } finally {
        if (!superseded) setRendering(false);
      }
    };
    loadPdf();
    return () => { superseded = true; };
  }, [fileData]);

  // Keep track of which pages are on or near the screen (within NEAR_PAGES page-heights)
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !pdfDoc || pageSlots.length === 0) return;
    const tallestPage = Math.max(...pageSlots.map(s => sizeOfSlot(s).height)) * scale;
    const observer = new IntersectionObserver(
      (entries) => {
        setNearPages(prev => {
          const next = new Set(prev);
          for (const entry of entries) {
            const key = (entry.target as HTMLElement).dataset.slotKey || '';
            if (entry.isIntersecting) next.add(key);
            else next.delete(key);
          }
          return next;
        });
      },
      { root: container, rootMargin: `${Math.round(tallestPage * NEAR_PAGES)}px 0px` }
    );
    container.querySelectorAll('[data-slot-key]').forEach(el => observer.observe(el));
    return () => observer.disconnect();
  }, [pdfDoc, pageSizes, scale, pageSlots]);

  // --- Active Page Detection ---
  // The page whose middle is nearest the middle of the screen
  const detectActivePage = () => {
    const container = containerRef.current;
    if (!container || !onActivePageChange) return;
    const pages = container.querySelectorAll('[data-page-index]');
    if (pages.length === 0) return;
    const containerRect = container.getBoundingClientRect();
    const centerY = containerRect.top + containerRect.height / 2;

    let closestPage = 0;
    let minDistance = Infinity;

    pages.forEach((page) => {
      const rect = page.getBoundingClientRect();
      const pageCenterY = rect.top + rect.height / 2;
      const distance = Math.abs(centerY - pageCenterY);
      if (distance < minDistance) {
        minDistance = distance;
        closestPage = parseInt(page.getAttribute('data-page-index') || '0', 10);
      }
    });
    onActivePageChange(closestPage);
  };

  useEffect(() => {
    const container = containerRef.current;
    if (!container || !onActivePageChange) return;
    container.addEventListener('scroll', detectActivePage, { passive: true });
    return () => container.removeEventListener('scroll', detectActivePage);
  });

  // Adding or removing a blank page changes page numbers without a scroll
  useEffect(() => {
    detectActivePage();
  }, [pageSlots]);

  // Scroll to active page
  const scrollToPage = (pageIdx: number) => {
    const el = document.getElementById(`pdf-page-container-${pageIdx}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  // --- Global Drag Logic ---
  const handleSigDragStart = (e: React.MouseEvent, sig: SignatureData) => {
    e.preventDefault();
    e.stopPropagation();
    
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect();
    const offsetX = e.clientX - rect.left;
    const offsetY = e.clientY - rect.top;

    setDragState({
      sigId: sig.id,
      offsetX,
      offsetY,
      width: sig.width,
      height: sig.height,
      dataUrl: sig.dataUrl,
      clientX: e.clientX,
      clientY: e.clientY
    });
  };

  useEffect(() => {
    const handleMove = (e: MouseEvent) => {
      if (!dragState) return;
      setDragState(prev => prev ? ({ ...prev, clientX: e.clientX, clientY: e.clientY }) : null);
    };

    const handleUp = (e: MouseEvent) => {
      if (!dragState) return;
      lastSigDragEndRef.current = performance.now();

      const elements = document.elementsFromPoint(e.clientX, e.clientY);
      const pageEl = elements.find(el => el.hasAttribute('data-page-index'));

      if (pageEl) {
        const pageIndex = parseInt(pageEl.getAttribute('data-page-index') || '0', 10);
        const rect = pageEl.getBoundingClientRect();
        
        const visX = (e.clientX - dragState.offsetX) - rect.left;
        const visY = (e.clientY - dragState.offsetY) - rect.top;

        const pdfX = visX / scale;
        const pdfY = (rect.height - visY) / scale - dragState.height;

        const targetSig = signatures.find(s => s.id === dragState.sigId);
        if (targetSig) {
          onSignatureUpdate({
             ...targetSig,
             pageIndex,
             x: pdfX,
             y: pdfY
          });
        }
      }

      setDragState(null);
    };

    if (dragState) {
        window.addEventListener('mousemove', handleMove);
        window.addEventListener('mouseup', handleUp);
    }
    return () => {
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', handleUp);
    };
  }, [dragState, scale, signatures, onSignatureUpdate]);

  // Handle Canvas Click (Table Placement)
  const handleCanvasClick = (
    e: React.MouseEvent<HTMLDivElement>, 
    pageIndex: number, 
    viewport: any
  ) => {
    if ((e.target as HTMLElement).tagName === 'INPUT' || (e.target as HTMLElement).closest('button')) {
      return;
    }
    // Clicking or dropping a signature never places a table (the drop's click lands on the page itself)
    if ((e.target as HTMLElement).closest('[data-signature]')) return;
    if (performance.now() - lastSigDragEndRef.current < SIG_DROP_CLICK_MS) return;
    if ((e.target as HTMLElement).closest('[data-text-box]')) return;
    if (performance.now() - lastTextEditEndRef.current < SIG_DROP_CLICK_MS) return;
    if (!textMode && !canPlaceActiveTable) return;
    if (!containerRef.current) return;
    
    const rect = (e.target as HTMLElement).getBoundingClientRect();
    const xCanvas = e.clientX - rect.left;
    const yCanvas = e.clientY - rect.top;

    const xPdf = xCanvas / scale;
    const yPdf = (viewport.height - yCanvas) / scale;

    if (textMode) {
      onAddTextBox({ pageIndex, x: xPdf, y: yPdf, pageWidth: viewport.width / scale });
      return;
    }

    onPlaceActiveTable({
      pageIndex,
      x: xPdf,
      y: yPdf,
      pageWidth: viewport.width / scale,
      pageHeight: viewport.height / scale,
    });
  };

  return (
    <div className="flex flex-col h-full bg-slate-100/90 rounded-2xl overflow-hidden border border-slate-200 relative shadow-xs">
      {/* Dragging Overlay (Global) */}
      {dragState && (
        <div 
          className="fixed z-50 pointer-events-none opacity-85 shadow-2xl"
          style={{
            left: dragState.clientX - dragState.offsetX,
            top: dragState.clientY - dragState.offsetY,
            width: dragState.width * scale,
            height: dragState.height * scale,
          }}
        >
          <img src={dragState.dataUrl} className="w-full h-full object-contain" alt="Dragging Signature" />
          <div className="absolute inset-0 border-2 border-indigo-600 border-dashed rounded bg-indigo-50/20"></div>
        </div>
      )}

      {/* Floating Canvas Top Toolbar */}
      <div className="bg-white/95 backdrop-blur-md px-4 py-2 border-b border-slate-200 flex items-center justify-between sticky top-0 z-20 shadow-2xs">
        {/* Left: Active Page Navigation */}
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5 text-xs text-slate-700">
            <span className="font-semibold text-slate-900">Document Canvas</span>
            {pageCount > 0 && (
              <span className="text-[11px] font-mono text-slate-500 bg-slate-100 px-2 py-0.5 rounded-md border border-slate-200">
                {pageCount} {pageCount === 1 ? 'page' : 'pages'}
              </span>
            )}
          </div>

          {pageCount > 1 && (
            <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-lg border border-slate-200 text-xs">
              <button
                onClick={() => scrollToPage(Math.max(0, activePageIndex - 1))}
                disabled={activePageIndex <= 0}
                className="p-1 text-slate-600 hover:text-slate-900 disabled:text-slate-300 disabled:cursor-not-allowed rounded hover:bg-white transition-colors"
                title="Previous Page"
              >
                <ChevronLeft size={14} />
              </button>
              <span className="text-[11px] font-medium text-slate-700 px-1 font-mono">
                Page {activePageIndex + 1} of {pageCount}
              </span>
              <button
                onClick={() => scrollToPage(Math.min(pageCount - 1, activePageIndex + 1))}
                disabled={activePageIndex >= pageCount - 1}
                className="p-1 text-slate-600 hover:text-slate-900 disabled:text-slate-300 disabled:cursor-not-allowed rounded hover:bg-white transition-colors"
                title="Next Page"
              >
                <ChevronRight size={14} />
              </button>
            </div>
          )}
        </div>

        {/* Center: Contextual Tool Hint */}
        <div className="hidden lg:flex items-center gap-2 text-xs">
          {textMode ? (
            <span className="text-sky-800 bg-sky-50 px-2.5 py-1 rounded-full border border-sky-200 flex items-center gap-1.5">
              <Type size={12} className="text-sky-600" />
              <span>Click empty space on any page to add text · click a text box to edit it</span>
            </span>
          ) : canPlaceActiveTable ? (
            <span className="text-amber-800 bg-amber-50 px-2.5 py-1 rounded-full border border-amber-200 flex items-center gap-1.5 animate-pulse">
              <Table2 size={12} className="text-amber-600" />
              <span>Click anywhere on any page to place the custom table</span>
            </span>
          ) : (
            <span className="text-indigo-800 bg-indigo-50 px-2.5 py-1 rounded-full border border-indigo-200 flex items-center gap-1.5">
              <Sparkles size={12} className="text-indigo-600" />
              <span>
                {tables.length} {tables.length === 1 ? 'table' : 'tables'} placed · Double-click cells to edit · Ctrl+C / Ctrl+V copies a table to another page
              </span>
            </span>
          )}
        </div>
      </div>

      {/* Pages Viewport Container */}
      <div 
        className="flex-1 overflow-auto p-6 sm:p-10 relative flex flex-col items-center" 
        ref={containerRef}
        style={{
          backgroundImage: 'radial-gradient(#e2e8f0 1.2px, transparent 1.2px)',
          backgroundSize: '24px 24px'
        }}
      >
        {!fileData && (
          <div className="h-full flex flex-col items-center justify-center text-center p-8 max-w-md my-auto">
            <div className="w-16 h-16 rounded-2xl bg-indigo-50 border border-indigo-100 text-indigo-600 flex items-center justify-center mb-4 shadow-xs">
              <FileText size={32} />
            </div>
            <h3 className="text-base font-bold text-slate-900 mb-1">No PDF Document Loaded</h3>
            <p className="text-xs text-slate-500 leading-relaxed mb-5">
              Upload a PDF document (or drag one onto this page) to preview pages directly on the canvas and place customizable tables, approval grids, and signatures.
            </p>
            {onUploadClick && (
              <button
                onClick={onUploadClick}
                className="px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold rounded-xl shadow-xs transition-colors flex items-center gap-2"
              >
                <FileText size={14} />
                <span>Upload PDF to Preview</span>
              </button>
            )}
          </div>
        )}

        {rendering && (
           <div className="h-full flex flex-col items-center justify-center text-indigo-600 gap-3 my-auto">
             <div className="w-8 h-8 border-3 border-indigo-600 border-t-transparent rounded-full animate-spin"></div>
             <span className="text-xs font-semibold text-slate-600">Rendering document pages...</span>
           </div>
        )}

        {pageCount > 0 && (
          <InsertBlankPageBar
            width={sizeOfSlot(slots[0]).width * scale}
            onInsert={() => onInsertBlankPage(0, sizeOfSlot(slots[0]))}
          />
        )}

        {slots.map((slot, i) => {
          const size = sizeOfSlot(slot);
          return (
          <React.Fragment key={slotKey(slot)}>
          <div
            id={`pdf-page-container-${i}`}
            data-container-index={i}
            data-slot-key={slotKey(slot)}
            className="flex flex-col items-center w-full"
          >
            {/* Sheet Metadata Label */}
            <div
              className="flex items-center justify-between mb-2 text-xs text-slate-500"
              style={{ width: `${size.width * scale}px`, maxWidth: '100%' }}
            >
              <span className="flex items-center gap-1.5">
                <span className="font-semibold text-slate-700 bg-white/90 backdrop-blur-xs px-2.5 py-0.5 rounded-md border border-slate-200 shadow-2xs font-mono">
                  Page {i + 1} of {pageCount}
                </span>
                {slot.kind === 'blank' && (
                  <>
                    <span className="text-[11px] font-medium text-slate-600 bg-slate-50 border border-slate-200 px-2 py-0.5 rounded-full">
                      Blank page
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemoveBlankPage(slot.id)}
                      data-remove-blank-page={slot.id}
                      className="text-[11px] font-medium text-slate-500 hover:text-red-700 hover:bg-red-50 border border-transparent hover:border-red-200 px-1.5 py-0.5 rounded-full flex items-center gap-0.5 transition-colors"
                      title="Remove this blank page"
                    >
                      <X size={12} /> Remove
                    </button>
                  </>
                )}
              </span>

              <div className="flex items-center gap-1.5 text-[11px]">
                {tables.some(t => t.placement.pageIndex === i) && (
                  <span className="bg-indigo-50 text-indigo-700 border border-indigo-200 px-2 py-0.5 rounded-full font-medium flex items-center gap-1">
                    <Table2 size={11} /> {tables.filter(t => t.placement.pageIndex === i).length} Table(s)
                  </span>
                )}
                {textBoxes.some(b => b.pageIndex === i) && (
                  <span className="bg-sky-50 text-sky-700 border border-sky-200 px-2 py-0.5 rounded-full font-medium flex items-center gap-1">
                    <Type size={11} /> {textBoxes.filter(b => b.pageIndex === i).length} Text
                  </span>
                )}
                {signatures.filter(s => s.pageIndex === i).length > 0 && (
                  <span className="bg-emerald-50 text-emerald-700 border border-emerald-200 px-2 py-0.5 rounded-full font-medium flex items-center gap-1">
                    <PenTool size={11} /> {signatures.filter(s => s.pageIndex === i).length} Signature(s)
                  </span>
                )}
              </div>
            </div>

            {/* Individual PDF Page Canvas Sheet */}
            <PDFPage
              pdfDoc={pdfDoc}
              pageIndex={i}
              sourceIndex={slot.kind === 'original' ? slot.sourceIndex : null}
              scale={scale}
              baseSize={size}
              shouldRender={nearPages.has(slotKey(slot))}
              onClick={(e, vp) => handleCanvasClick(e, i, vp)}
              tables={tables.filter(t => t.placement.pageIndex === i)}
              canPlaceTable={canPlaceActiveTable}
              activeTableId={activeTableId}
              isViewedPage={i === activePageIndex}
              onTableDataChange={onTableDataChange}
              onDeleteTable={onDeleteTable}
              onDuplicateTable={onDuplicateTable}
              onCopyTable={onCopyTable}
              onActivateTable={onActivateTable}
              onPlacementUpdate={onTablePlacementChange}
              textBoxes={textBoxes.filter(b => b.pageIndex === i)}
              textMode={textMode}
              editingTextBoxId={editingTextBoxId}
              onEditTextBox={onEditTextBox}
              onFinishTextEdit={finishTextEdit}
              onTextBoxChange={onTextBoxChange}
              onTextBoxRemove={onTextBoxRemove}
              textLines={textMode && slot.kind === 'original' ? textLines[slot.sourceIndex] : undefined}
              lineEdits={slot.kind === 'original' ? lineEdits.filter(e => e.sourceIndex === slot.sourceIndex) : []}
              editingLineEditId={editingLineEditId}
              onStartLineEdit={onStartLineEdit}
              onEditLineEdit={onEditLineEdit}
              onFinishLineEdit={finishLineEdit}
              onLineEditChange={onLineEditChange}
              onRestoreLine={onRestoreLine}
              typingJustEnded={() => performance.now() - lastTextEditEndRef.current < SIG_DROP_CLICK_MS}
              signatures={signatures.filter(s => s.pageIndex === i)}
              onSignatureUpdate={onSignatureUpdate}
              onSignatureRemove={onSignatureRemove}
              onSignatureDragStart={handleSigDragStart}
              isDraggingAny={!!dragState}
            />
          </div>

          <InsertBlankPageBar width={size.width * scale} onInsert={() => onInsertBlankPage(i + 1, size)} />
          </React.Fragment>
          );
        })}

        {/* Floating Accessible Zoom Dock (Convenient when deep into document scrolling) */}
        {pdfDoc && (
          <div 
            className="fixed bottom-6 right-6 z-30 flex items-center gap-1 bg-white/95 backdrop-blur-md px-2 py-1.5 rounded-2xl shadow-xl border border-slate-200 ring-1 ring-slate-900/5 transition-all"
            role="toolbar"
            aria-label="Floating canvas zoom controls"
          >
            <button
              onClick={() => setScale(s => Math.round((s - 0.15) * 100) / 100)}
              disabled={scale <= 0.5}
              aria-label="Zoom out PDF document"
              className="p-1.5 text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded-lg disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
              title="Zoom Out"
            >
              <ZoomOut size={16} />
            </button>

            <button
              onClick={() => setScale(1.0)}
              aria-label="Reset zoom to 100%"
              className="px-2 py-1 text-xs font-mono font-bold text-slate-800 hover:text-indigo-600 hover:bg-slate-100 rounded-lg transition-colors"
              title="Reset Zoom to 100%"
            >
              {Math.round(scale * 100)}%
            </button>

            <button
              onClick={() => setScale(s => Math.round((s + 0.15) * 100) / 100)}
              disabled={scale >= 3.0}
              aria-label="Zoom in PDF document"
              className="p-1.5 text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded-lg disabled:opacity-30 disabled:hover:bg-transparent transition-colors"
              title="Zoom In"
            >
              <ZoomIn size={16} />
            </button>

            <div className="h-4 w-px bg-slate-200 mx-0.5"></div>

            <button
              onClick={() => setScale(s => (s === 1.25 ? 1.0 : 1.25))}
              aria-label="Fit width or reset zoom"
              className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors"
              title={scale === 1.25 ? "Reset to Standard Zoom" : "Fit Width (125%)"}
            >
              <Maximize2 size={15} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

// A thin bar between pages that adds a blank page at that spot
const InsertBlankPageBar: React.FC<{ width: number; onInsert: () => void }> = ({ width, onInsert }) => (
  <div className="group/insert h-10 shrink-0 flex items-center gap-2" style={{ width, maxWidth: '100%' }}>
    <div className="flex-1 border-t border-dashed border-slate-300 opacity-40 group-hover/insert:opacity-100 transition-opacity" />
    <button
      type="button"
      onClick={onInsert}
      data-insert-blank-page
      className="opacity-50 group-hover/insert:opacity-100 focus-visible:opacity-100 text-[11px] font-medium text-slate-600 hover:text-indigo-700 bg-white/90 border border-slate-200 hover:border-indigo-300 rounded-full px-2.5 py-0.5 flex items-center gap-1 shadow-2xs transition-all"
      title="Add a blank page here"
    >
      <Plus size={12} /> Add blank page here
    </button>
    <div className="flex-1 border-t border-dashed border-slate-300 opacity-40 group-hover/insert:opacity-100 transition-opacity" />
  </div>
);

interface PDFPageProps {
  pdfDoc: any;
  /** The sheet's place in the document as shown, which tables and signatures use */
  pageIndex: number;
  /** The page of the uploaded PDF to draw; null for an added blank page */
  sourceIndex: number | null;
  scale: number;
  /** The page's size at 100%, known before it is drawn */
  baseSize: { width: number; height: number };
  /** Whether the page is on or near the screen; only then is it drawn */
  shouldRender: boolean;
  onClick: (e: React.MouseEvent<HTMLDivElement>, viewport: any) => void;
  /** Tables placed on this page */
  tables: PlacedTable[];
  canPlaceTable: boolean;
  activeTableId: string;
  isViewedPage: boolean;
  onTableDataChange: (id: string, data: TableData) => void;
  onDeleteTable: (id: string) => void;
  onDuplicateTable: (id: string) => void;
  onCopyTable: (id: string) => void;
  onActivateTable: (id: string) => void;
  onPlacementUpdate: (id: string, placement: Placement) => void;
  /** Text boxes on this page */
  textBoxes: TextBoxData[];
  textMode: boolean;
  editingTextBoxId: string | null;
  onEditTextBox: (id: string) => void;
  onFinishTextEdit: (id: string, revertText?: string) => void;
  onTextBoxChange: (box: TextBoxData) => void;
  onTextBoxRemove: (id: string) => void;
  /** The page's own text lines, when they can be clicked to replace (Text tab) */
  textLines?: PageTextLine[];
  /** Replaced lines on this page */
  lineEdits: LineEdit[];
  editingLineEditId: string | null;
  onStartLineEdit: (edit: Omit<LineEdit, 'id'>) => void;
  onEditLineEdit: (id: string) => void;
  onFinishLineEdit: (id: string, revertText?: string) => void;
  onLineEditChange: (edit: LineEdit) => void;
  onRestoreLine: (id: string) => void;
  /** Typing in a text box or line just ended: the click that ended it shouldn't also start replacing a line */
  typingJustEnded: () => boolean;
  signatures: SignatureData[];
  onSignatureUpdate: (sig: SignatureData) => void;
  onSignatureRemove: (id: string) => void;
  onSignatureDragStart: (e: React.MouseEvent, sig: SignatureData) => void;
  isDraggingAny: boolean;
}

const PDFPage: React.FC<PDFPageProps> = ({ 
  pdfDoc,
  pageIndex,
  sourceIndex,
  scale,
  baseSize,
  shouldRender,
  onClick,
  tables,
  canPlaceTable,
  activeTableId,
  isViewedPage,
  onTableDataChange,
  onDeleteTable,
  onDuplicateTable,
  onCopyTable,
  onActivateTable,
  onPlacementUpdate,
  textBoxes,
  textMode,
  editingTextBoxId,
  onEditTextBox,
  onFinishTextEdit,
  onTextBoxChange,
  onTextBoxRemove,
  textLines,
  lineEdits,
  editingLineEditId,
  onStartLineEdit,
  onEditLineEdit,
  onFinishLineEdit,
  onLineEditChange,
  onRestoreLine,
  typingJustEnded,
  signatures,
  onSignatureUpdate,
  onSignatureRemove,
  onSignatureDragStart,
  isDraggingAny
}) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  // The page's size on screen, known before it is drawn, so overlays and clicks work on any page
  const viewport = { width: baseSize.width * scale, height: baseSize.height * scale };
  const renderTaskRef = useRef<any>(null);
  
  // Drag State (for the table being moved on this page)
  const [tableDrag, setTableDrag] = useState<{
    id: string;
    start: { x: number; y: number };
    initial: Placement;
  } | null>(null);
  const isDraggingTable = tableDrag !== null;

  useEffect(() => {
    let isMounted = true;

    const renderPage = async () => {
      if (!canvasRef.current || !pdfDoc) return;

      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
      }

      if (!shouldRender || sourceIndex === null) {
        // Far from the screen: free the drawn image's memory; the sheet keeps its size.
        // An added blank page has nothing to draw: the white sheet is the page.
        canvasRef.current.width = 0;
        canvasRef.current.height = 0;
        return;
      }

      try {
        const page = await pdfDoc.getPage(sourceIndex + 1);
        if (!isMounted) return;

        const vp = page.getViewport({ scale });
        const canvas = canvasRef.current;
        const context = canvas.getContext('2d');

        if (!context) return;

        canvas.height = vp.height;
        canvas.width = vp.width;

        const renderContext = {
          canvasContext: context,
          viewport: vp,
        };

        const renderTask = page.render(renderContext);
        renderTaskRef.current = renderTask;

        await renderTask.promise;

        if (isMounted) {
          renderTaskRef.current = null;
        }
      } catch (error: any) {
        if (error.name !== 'RenderingCancelledException') {
          console.error('Render error:', error);
        }
      }
    };

    renderPage();

    return () => {
      isMounted = false;
      if (renderTaskRef.current) {
        renderTaskRef.current.cancel();
      }
    };
  }, [pdfDoc, sourceIndex, scale, shouldRender]);

  // The colours around and inside a line, read from the drawn page: the cover takes the background
  // (most common colour along the box's edge), the new text the colour of the old letters
  const sampleLineColors = (cover: PageTextLine['cover']) => {
    const fallback = { color: [0, 0, 0] as [number, number, number], background: [1, 1, 1] as [number, number, number] };
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (!canvas || !context || !canvas.width) return fallback;
    const k = canvas.width / baseSize.width;
    const x0 = Math.max(0, Math.floor(cover.left * k));
    const y0 = Math.max(0, Math.floor(cover.top * k));
    const w = Math.min(canvas.width - x0, Math.ceil(cover.width * k));
    const h = Math.min(canvas.height - y0, Math.ceil(cover.height * k));
    if (w < 2 || h < 2) return fallback;
    const data = context.getImageData(x0, y0, w, h).data;
    const pixel = (x: number, y: number) => {
      const o = (y * w + x) * 4;
      return [data[o], data[o + 1], data[o + 2]];
    };
    const buckets = new Map<string, { sum: number[]; n: number }>();
    const addEdge = (x: number, y: number) => {
      const p = pixel(x, y);
      const key = p.map(v => v >> 4).join(',');
      const b = buckets.get(key) || { sum: [0, 0, 0], n: 0 };
      b.sum = b.sum.map((v, i) => v + p[i]);
      b.n++;
      buckets.set(key, b);
    };
    for (let x = 0; x < w; x++) { addEdge(x, 0); addEdge(x, h - 1); }
    for (let y = 0; y < h; y++) { addEdge(0, y); addEdge(w - 1, y); }
    const top = [...buckets.values()].sort((a, b) => b.n - a.n)[0];
    const bg = top.sum.map(v => v / top.n);
    // The letters: the pixels most unlike the background (the strongest tenth of them)
    const ink: { d: number; p: number[] }[] = [];
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const p = pixel(x, y);
        const d = Math.hypot(p[0] - bg[0], p[1] - bg[1], p[2] - bg[2]);
        if (d > 60) ink.push({ d, p });
      }
    }
    ink.sort((a, b) => b.d - a.d);
    const strongest = ink.slice(0, Math.max(1, Math.ceil(ink.length / 10)));
    const luminance = 0.299 * bg[0] + 0.587 * bg[1] + 0.114 * bg[2];
    const color = ink.length
      ? [0, 1, 2].map(i => strongest.reduce((sum, s) => sum + s.p[i], 0) / strongest.length / 255)
      : luminance > 128 ? [0, 0, 0] : [1, 1, 1];
    return { color: color as [number, number, number], background: bg.map(v => v / 255) as [number, number, number] };
  };

  // Whether the line's font is bold or italic, from the font pdf.js loaded to draw the page
  const lineFontStyle = async (fontId: string) => {
    try {
      const page = await pdfDoc.getPage((sourceIndex ?? 0) + 1);
      const font = page.commonObjs.has(fontId) ? page.commonObjs.get(fontId) : null;
      const name: string = font?.name || '';
      return {
        bold: !!font?.bold || !!font?.black || /bold|black|heavy|semibold|demi/i.test(name),
        italic: !!font?.italic || /italic|oblique/i.test(name)
      };
    } catch {
      return { bold: false, italic: false };
    }
  };

  const startLineEdit = async (line: PageTextLine) => {
    if (sourceIndex === null) return;
    const colors = sampleLineColors(line.cover);
    const { bold, italic } = await lineFontStyle(line.fontId);
    onStartLineEdit({
      sourceIndex,
      lineKey: line.key,
      original: line.text,
      text: line.text,
      cover: line.cover,
      textLeft: line.textLeft,
      baselineTop: line.baselineTop,
      textWidth: line.textWidth,
      pdf: line.pdf,
      fontSize: line.fontSize,
      family: line.family,
      bold,
      italic,
      originalBold: bold,
      originalItalic: italic,
      ...colors
    });
  };

  // Handle Dragging Table
  const handleDragStart = (e: React.MouseEvent, table: PlacedTable) => {
    e.stopPropagation();
    e.preventDefault();
    setTableDrag({ id: table.id, start: { x: e.clientX, y: e.clientY }, initial: table.placement });
  };

  useEffect(() => {
    if (!tableDrag) return;

    const handleMouseMove = (e: MouseEvent) => {
      const deltaPdfX = (e.clientX - tableDrag.start.x) / scale;
      const deltaPdfY = (e.clientY - tableDrag.start.y) / scale;

      onPlacementUpdate(tableDrag.id, {
        ...tableDrag.initial,
        x: tableDrag.initial.x + deltaPdfX,
        y: tableDrag.initial.y - deltaPdfY
      });
    };

    const handleMouseUp = () => setTableDrag(null);

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);
    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [tableDrag, scale, onPlacementUpdate]);

  return (
    <div 
      className="flex justify-center relative group"
    >
      {/* High-Fidelity Paper Sheet with Crisp Shadow */}
      <div 
        className={`relative bg-white shadow-xl rounded-sm border border-slate-200/90 ring-1 ring-slate-900/5 transition-all ${textMode ? 'cursor-text' : ''}`}
        onClick={(e) => viewport && !isDraggingTable && onClick(e, viewport)}
        data-page-index={pageIndex}
        id={`pdf-page-${pageIndex}`}
      >
        {/* Sized by CSS so a page that is not drawn (canvas emptied) keeps its place */}
        <canvas ref={canvasRef} className="block rounded-xs bg-white" style={{ width: viewport.width, height: viewport.height }} />

        {/* The page's own text lines (Text tab): click one to replace it */}
        {textLines && textLines
          .filter(line => !lineEdits.some(e => e.lineKey === line.key))
          .map(line => (
            <div
              key={line.key}
              data-text-line={line.key}
              className="absolute z-[5] cursor-pointer rounded-[1px] hover:bg-sky-400/15 hover:outline hover:outline-1 hover:outline-sky-500"
              style={{ left: line.cover.left * scale, top: line.cover.top * scale, width: line.cover.width * scale, height: line.cover.height * scale }}
              title="Click to replace this line"
              onClick={(e) => {
                e.stopPropagation();
                if (!typingJustEnded()) startLineEdit(line);
              }}
            />
          ))}

        {/* Replaced lines: part of the page, so below tables, text boxes and signatures */}
        {lineEdits.map(edit => (
          <div
            key={edit.id}
            className={`absolute ${edit.id === editingLineEditId ? 'z-[29]' : 'z-[6]'}`}
            style={{ left: edit.cover.left * scale, top: edit.cover.top * scale }}
          >
            <LineEditOverlay
              edit={edit}
              scale={scale}
              isEditing={edit.id === editingLineEditId}
              onStartEdit={() => onEditLineEdit(edit.id)}
              onFinishEdit={(revertText) => onFinishLineEdit(edit.id, revertText)}
              onChange={onLineEditChange}
              onRestore={() => onRestoreLine(edit.id)}
            />
          </div>
        ))}

        {/* Interactive Table Overlays */}
        {viewport && tables.map(table => (
          <div
            key={table.id}
            className={`absolute ${table.id === activeTableId ? 'z-20' : 'z-10'}`}
            style={{
              left: table.placement.x * scale,
              top: viewport.height - (table.placement.y * scale),
            }}
            onClick={(e) => e.stopPropagation()}
          >
             <TableOverlay
               data={table.data}
               onChange={(data) => onTableDataChange(table.id, data)}
               onDelete={() => onDeleteTable(table.id)}
               onCopyTable={() => onCopyTable(table.id)}
               onDuplicate={() => onDuplicateTable(table.id)}
               onActivate={() => onActivateTable(table.id)}
               isOnViewedPage={isViewedPage}
               scale={scale}
               onDragStart={(e) => handleDragStart(e, table)}
             />
          </div>
        ))}

        {/* Text Boxes: above tables and below signatures, the same order the exported PDF draws them in */}
        {textBoxes.map(box => (
          <div
            key={box.id}
            className={`absolute ${box.id === editingTextBoxId ? 'z-[28]' : 'z-[25]'}`}
            style={{ left: box.x * scale, top: viewport.height - box.y * scale }}
            onClick={(e) => e.stopPropagation()}
          >
            <TextBoxOverlay
              box={box}
              scale={scale}
              isEditing={box.id === editingTextBoxId}
              onStartEdit={() => onEditTextBox(box.id)}
              onFinishEdit={(revertText) => onFinishTextEdit(box.id, revertText)}
              onChange={onTextBoxChange}
              onRemove={() => onTextBoxRemove(box.id)}
            />
          </div>
        ))}

        {/* Signatures Container: above every table and text box, the same order the exported PDF draws them in */}
        {viewport && signatures.length > 0 && (
           <div className="absolute inset-0 pointer-events-none z-30">
              {signatures.map(sig => (
                  <SignatureOverlay
                      key={sig.id}
                      signature={sig}
                      scale={scale}
                      onUpdate={onSignatureUpdate}
                      onRemove={() => onSignatureRemove(sig.id)}
                      onDragStart={(e) => onSignatureDragStart(e, sig)}
                      isGlobalDragging={isDraggingAny}
                  />
              ))}
           </div>
        )}

        {/* Hover Placement Cue */}
        {canPlaceTable && (
          <div className="absolute inset-0 opacity-0 group-hover:opacity-100 bg-indigo-950/5 pointer-events-none transition-opacity duration-200 flex items-center justify-center cursor-crosshair">
              <span className="bg-white/95 text-slate-800 text-xs font-semibold px-3 py-1.5 rounded-lg shadow-md border border-slate-200 backdrop-blur-xs flex items-center gap-1.5">
                  <Table2 size={13} className="text-indigo-600" />
                  <span>Click to place table here</span>
              </span>
          </div>
        )}
      </div>
    </div>
  );
};

export default PDFPreview;
