import React, { useState, useEffect, useCallback, useRef } from 'react';
import { Link } from 'react-router-dom';
import { 
  Upload, 
  Download, 
  FileText, 
  Layout, 
  CheckCircle, 
  Undo, 
  Redo, 
  PenTool, 
  Menu, 
  X, 
  ArrowLeft,
  Table2,
  Trash2,
  Plus,
  Info,
  Check,
  ExternalLink,
  RefreshCw,
  CopyPlus,
  ClipboardCopy,
  ClipboardPaste,
  Type,
  RotateCcw
} from 'lucide-react';
import PDFPreview from '../components/PdfTablePlacer/PDFPreview';
import { readFileAsArrayBuffer, insertTablesIntoPDF, getPDFDocument } from '../utils/pdfUtils';
import { TableData, Placement, ProcessingStatus, SignatureData, PlacedTable, PageSlot, TextBoxData, LineEdit } from '../types';
import { layoutTextBox, unsupportedCharacters, TEXT_BOX_DEFAULT_WIDTH, TEXT_BOX_FONT_SIZE } from '../utils/textBoxLayout';
import ImageProcessorModal from '../components/PdfTablePlacer/ImageProcessorModal';

/** A table's content; where it sits is tracked separately so dragging doesn't fill the undo history */
interface TableItem {
  id: string;
  data: TableData;
}

/** What undoing the latest added or removed blank page needs */
type PageUndo =
  | { kind: 'insert'; slotId: string }
  | {
      kind: 'remove';
      slot: PageSlot;
      index: number;
      placements: Record<string, Placement>; // table positions that were on the page
      signatures: SignatureData[];
      textBoxes: TextBoxData[];
      tables: { item: TableItem; at: number }[]; // tables taken out of the list, with their place in it
      placeByClick: boolean;
    };

// How long the "page added / removed" notice, with its Undo, stays up
const PAGE_NOTICE_MS = 6000;

const FIRST_TABLE_ID = 'table-1';
const DEFAULT_PLACEMENT: Omit<Placement, 'pageIndex'> = { x: 60, y: 540, pageWidth: 612, pageHeight: 792 };
// A duplicate (or a second paste on the same spot) lands this far right and down, so both stay visible
const COPY_OFFSET = 20;

const newTableId = () => `table-${Math.random().toString(36).substring(2, 11)}`;
const newLineEditId = () => `line-${Math.random().toString(36).substring(2, 11)}`;
const newTextBoxId = () => `text-${Math.random().toString(36).substring(2, 11)}`;
const newPageId = () => `page-${Math.random().toString(36).substring(2, 11)}`;
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
const cloneTableData = (data: TableData): TableData => JSON.parse(JSON.stringify(data));

// Initial Data with Dimensions
const INITIAL_TABLE_DATA: TableData = {
  headers: ['Header 1', 'Header 2'],
  rows: [
    ['Cell 1', 'Cell 2']
  ],
  columnWidths: [100, 100],
  rowHeights: [30, 30],
  merges: [],
  styles: {}
};

type StudioTab = 'table' | 'signatures' | 'text' | 'document';

const TABLE_PRESETS: { id: string; name: string; desc: string; data: TableData }[] = [
  {
    id: 'basic-2x2',
    name: '2×2 Basic Grid',
    desc: '2 columns, 1 header row, 1 data row',
    data: {
      headers: ['Item / Description', 'Value / Amount'],
      rows: [['Service / Goods', '$0.00']],
      columnWidths: [140, 100],
      rowHeights: [28, 28],
      merges: [],
      styles: {
        '0,0': { bold: true, align: 'left' },
        '0,1': { bold: true, align: 'right' },
        '1,1': { align: 'right' }
      }
    }
  },
  {
    id: 'signoff-block',
    name: 'Sign-Off & Approval Block',
    desc: 'Approved by, signature line, and date',
    data: {
      headers: ['Approved By', 'Signature', 'Date Signed'],
      rows: [['Authorized Signer', '', 'DD / MM / YYYY']],
      columnWidths: [120, 120, 100],
      rowHeights: [26, 45],
      merges: [],
      styles: {
        '0,0': { bold: true },
        '0,1': { bold: true },
        '0,2': { bold: true },
        '1,0': { align: 'left', vAlign: 'middle' },
        '1,2': { align: 'center', vAlign: 'middle' }
      }
    }
  },
  {
    id: 'summary-3col',
    name: '3-Column Summary Table',
    desc: 'Task, status, and completion date',
    data: {
      headers: ['Milestone', 'Status', 'Target Date'],
      rows: [
        ['Phase 1: Verification', 'Completed', '2026-09-28'],
        ['Phase 2: Review & Sign', 'In Progress', '2026-09-30']
      ],
      columnWidths: [150, 90, 90],
      rowHeights: [26, 26, 26],
      merges: [],
      styles: {
        '0,0': { bold: true },
        '0,1': { bold: true, align: 'center' },
        '0,2': { bold: true, align: 'center' },
        '1,1': { align: 'center' },
        '1,2': { align: 'center' },
        '2,1': { align: 'center' },
        '2,2': { align: 'center' }
      }
    }
  }
];

const PdfTablePlacer: React.FC = () => {
  const [file, setFile] = useState<File | null>(null);
  const [fileData, setFileData] = useState<ArrayBuffer | null>(null);
  const [placements, setPlacements] = useState<Record<string, Placement>>({});
  const [activeTableId, setActiveTableId] = useState<string>(FIRST_TABLE_ID);
  const [tableClipboard, setTableClipboard] = useState<{ data: TableData; placement: Placement | null } | null>(null);
  const [tableNotice, setTableNotice] = useState<string | null>(null);
  // Whether the user is working with a table right now, so Ctrl+C / Ctrl+D target it
  const tableFocusedRef = useRef(false);
  const [status, setStatus] = useState<ProcessingStatus>('idle');

  // Signature State
  const [signatures, setSignatures] = useState<SignatureData[]>([]);
  const [signatureModalOpen, setSignatureModalOpen] = useState<boolean>(false);
  const [signatureFileToProcess, setSignatureFileToProcess] = useState<File | null>(null);

  // Text typed onto the pages, and the one being typed in
  const [textBoxes, setTextBoxes] = useState<TextBoxData[]>([]);
  const [editingTextBoxId, setEditingTextBoxId] = useState<string | null>(null);
  // Lines of the PDF's own text that were replaced, and the one being typed in
  const [lineEdits, setLineEdits] = useState<LineEdit[]>([]);
  const [editingLineEditId, setEditingLineEditId] = useState<string | null>(null);
  // The question asked at download when lines were replaced: flatten those pages, or keep them as text
  const [flattenQuestionOpen, setFlattenQuestionOpen] = useState(false);

  // A file dragged in from Explorer: the "Drop to open" highlight, and a short message after a drop
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  // Browsers repeat "dragover" many times a second while a drag is over the page; when they stop
  // (drag cancelled with Esc, or left without a "leave" event) this timer hides the highlight
  const dragWatchdogRef = useRef<number | undefined>(undefined);
  const [dropNotice, setDropNotice] = useState<string | null>(null);
  // Counts PDF picks and drops, so only the newest one opens
  const loadSeqRef = useRef(0);
  const dropNoticeTimerRef = useRef<number | undefined>(undefined);

  // Whether a click on the page places the unplaced table; off after the user removes the last table
  const [placeByClick, setPlaceByClick] = useState<boolean>(true);

  // Active Page State
  const [activePageIndex, setActivePageIndex] = useState<number>(0);

  // The document's sheets in order: the uploaded pages plus added blank pages. A table's or
  // signature's pageIndex is its sheet's place in this list.
  const [pageSlots, setPageSlots] = useState<PageSlot[]>([]);
  // The latest blank page added or removed, with an Undo offered for a few seconds
  const [pageNotice, setPageNotice] = useState<{ text: string; undo: PageUndo | null } | null>(null);
  const pageNoticeTimerRef = useRef<number | undefined>(undefined);

  // Inspector Studio Tabs
  const [activeStudioTab, setActiveStudioTab] = useState<StudioTab>('table');

  // Sidebar Mobile State
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  // Zoom scale
  const [scale, setScale] = useState<number>(1.1);

  // History Management: every table's content, so edits, duplicates, pastes and removals can be undone
  const [history, setHistory] = useState<TableItem[][]>([[{ id: FIRST_TABLE_ID, data: INITIAL_TABLE_DATA }]]);
  const [historyIndex, setHistoryIndex] = useState(0);
  const tables = history[historyIndex];
  const activeTable = tables.find(t => t.id === activeTableId) ?? tables[0];
  const tableData = activeTable.data;
  const activePlacement: Placement | null = placements[activeTable.id] ?? null;
  const placedTables: PlacedTable[] = tables
    .filter(t => placements[t.id])
    .map(t => ({ ...t, placement: placements[t.id] }));
  // Something to download: a table, a signature or an added blank page
  const hasChanges =
    placedTables.length > 0 ||
    signatures.length > 0 ||
    textBoxes.some(b => b.text.trim()) ||
    lineEdits.length > 0 ||
    pageSlots.some(s => s.kind === 'blank');

  const fileInputRef = useRef<HTMLInputElement>(null);

  const commitTables = useCallback((next: TableItem[]) => {
    setHistory(prev => [...prev.slice(0, historyIndex + 1), next]);
    setHistoryIndex(prev => prev + 1);
  }, [historyIndex]);

  const handleTableDataChange = useCallback((id: string, newData: TableData) => {
    commitTables(tables.map(t => (t.id === id ? { ...t, data: newData } : t)));
  }, [tables, commitTables]);

  const setTablePlacement = useCallback((id: string, placement: Placement) => {
    setPlacements(prev => ({ ...prev, [id]: placement }));
  }, []);

  const showTableNotice = (text: string) => {
    setTableNotice(text);
    window.setTimeout(() => setTableNotice(current => (current === text ? null : current)), 2500);
  };

  // A spot on the page no other table already starts at, stepping diagonally from `from`
  const findFreeSpot = (from: Placement, alwaysOffset: boolean): Placement => {
    const occupied = (p: Placement) =>
      placedTables.some(
        t => t.placement.pageIndex === p.pageIndex && Math.abs(t.placement.x - p.x) < 1 && Math.abs(t.placement.y - p.y) < 1
      );
    let spot = alwaysOffset ? { ...from, x: from.x + COPY_OFFSET, y: from.y - COPY_OFFSET } : from;
    for (let guard = 0; occupied(spot) && guard < 50; guard++) {
      spot = { ...spot, x: spot.x + COPY_OFFSET, y: spot.y - COPY_OFFSET };
    }
    return spot;
  };

  const duplicateTable = (id: string) => {
    const index = tables.findIndex(t => t.id === id);
    if (index === -1) return;
    const copy: TableItem = { id: newTableId(), data: cloneTableData(tables[index].data) };
    commitTables([...tables.slice(0, index + 1), copy, ...tables.slice(index + 1)]);
    if (placements[id]) setTablePlacement(copy.id, findFreeSpot(placements[id], true));
    setActiveTableId(copy.id);
    showTableNotice('Table duplicated');
  };

  const copyTable = (id: string) => {
    const source = tables.find(t => t.id === id);
    if (!source) return;
    setTableClipboard({ data: cloneTableData(source.data), placement: placements[id] ?? null });
    showTableNotice('Table copied — scroll to any page and press Ctrl+V (or Paste)');
  };

  // Pastes onto the page being viewed, at the copied table's position
  const pasteTable = () => {
    if (!tableClipboard || !fileData) return;
    const copy: TableItem = { id: newTableId(), data: cloneTableData(tableClipboard.data) };
    commitTables([...tables, copy]);
    const target: Placement = tableClipboard.placement
      ? { ...tableClipboard.placement, pageIndex: activePageIndex }
      : { ...DEFAULT_PLACEMENT, pageIndex: activePageIndex };
    setTablePlacement(copy.id, findFreeSpot(target, false));
    setActiveTableId(copy.id);
    showTableNotice(`Table pasted on page ${activePageIndex + 1}`);
  };

  // A spot centred in the part of the page that is on screen, so a new table (or text box) shows up where
  // the user is looking even when scrolled far down a long page; the default spot when the page isn't on screen
  const visibleSpotOnPage = (pageIndex: number, size: { width: number; height: number }): Placement => {
    const fallback: Placement = { ...DEFAULT_PLACEMENT, pageIndex };
    const pageEl = document.getElementById(`pdf-page-${pageIndex}`);
    if (!pageEl) return fallback;
    let scroller = pageEl.parentElement;
    while (scroller && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const page = pageEl.getBoundingClientRect();
    const view = scroller ? scroller.getBoundingClientRect() : { top: 0, bottom: window.innerHeight, left: 0, right: window.innerWidth };
    const top = Math.max(page.top, view.top);
    const bottom = Math.min(page.bottom, view.bottom);
    const left = Math.max(page.left, view.left);
    const right = Math.min(page.right, view.right);
    if (bottom <= top || right <= left) return fallback;

    const pageWidth = page.width / scale;
    const pageHeight = page.height / scale;
    const tableWidth = size.width;
    const tableHeight = size.height;
    const centreX = ((left + right) / 2 - page.left) / scale;
    const centreFromTop = ((top + bottom) / 2 - page.top) / scale;
    // Keep the whole table on the page
    const x = Math.min(Math.max(0, centreX - tableWidth / 2), Math.max(0, pageWidth - tableWidth));
    const topFromTop = Math.min(Math.max(0, centreFromTop - tableHeight / 2), Math.max(0, pageHeight - tableHeight));
    // Placement y is the table's top edge measured from the bottom of the page (PDF coordinates)
    return { pageIndex, x, y: pageHeight - topFromTop, pageWidth, pageHeight };
  };

  // Adds a blank table on the page being viewed, in the part of it that is on screen
  const addTable = () => {
    if (!fileData) return;
    const item: TableItem = { id: newTableId(), data: cloneTableData(INITIAL_TABLE_DATA) };
    // A removed table waiting to be placed again is dropped (undo brings it back), so the list only holds tables on the document
    commitTables([...tables.filter(t => placements[t.id]), item]);
    const tableSize = {
      width: item.data.columnWidths.reduce((sum, w) => sum + w, 0),
      height: item.data.rowHeights.reduce((sum, h) => sum + h, 0)
    };
    setTablePlacement(item.id, findFreeSpot(visibleSpotOnPage(activePageIndex, tableSize), false));
    setActiveTableId(item.id);
    showTableNotice(`New table added on page ${activePageIndex + 1}`);
  };

  const removeTable = (id: string) => {
    if (tables.length > 1) {
      // Its position is kept, so undo brings the table back where it was
      const index = tables.findIndex(t => t.id === id);
      const remaining = tables.filter(t => t.id !== id);
      commitTables(remaining);
      if (activeTableId === id) setActiveTableId(remaining[Math.max(0, index - 1)].id);
    } else {
      // The last table keeps its content, ready to be placed again from the sidebar;
      // a click on the page no longer places it, so moving a signature can't bring it back
      setPlacements(prev => {
        const { [id]: _removed, ...rest } = prev;
        return rest;
      });
      setPlaceByClick(false);
    }
  };

  // --- Blank Pages ---

  // A newly read PDF starts as just its own pages
  const handleDocumentLoaded = useCallback((pageCount: number) => {
    setPageSlots(Array.from({ length: pageCount }, (_, i): PageSlot => ({ kind: 'original', sourceIndex: i })));
  }, []);

  const showPageNotice = (text: string, undo: PageUndo | null) => {
    window.clearTimeout(pageNoticeTimerRef.current);
    setPageNotice({ text, undo });
    pageNoticeTimerRef.current = window.setTimeout(() => setPageNotice(null), PAGE_NOTICE_MS);
  };

  useEffect(() => () => window.clearTimeout(pageNoticeTimerRef.current), []);

  // Moves every table position and signature on page `from` or later by `delta` pages,
  // so they stay on the same sheet when a page is added or removed before it
  const shiftPagesFrom = (from: number, delta: number) => {
    setPlacements(prev =>
      Object.fromEntries(
        Object.entries(prev).map(([id, p]) => [id, p.pageIndex >= from ? { ...p, pageIndex: p.pageIndex + delta } : p])
      )
    );
    setSignatures(prev => prev.map(s => (s.pageIndex >= from ? { ...s, pageIndex: s.pageIndex + delta } : s)));
    setTextBoxes(prev => prev.map(b => (b.pageIndex >= from ? { ...b, pageIndex: b.pageIndex + delta } : b)));
  };

  // Adds a blank page so it becomes page `at` (0-based)
  const insertBlankPage = (at: number, size: { width: number; height: number }) => {
    const slot: PageSlot = { kind: 'blank', id: newPageId(), width: size.width, height: size.height };
    setPageSlots(prev => [...prev.slice(0, at), slot, ...prev.slice(at)]);
    shiftPagesFrom(at, 1);
    showPageNotice(`Blank page added as page ${at + 1}`, { kind: 'insert', slotId: slot.id });
  };

  // Removes an added blank page and, after asking, the tables and signatures on it
  const removeBlankPage = (id: string, offerUndo: boolean = true) => {
    const index = pageSlots.findIndex(s => s.kind === 'blank' && s.id === id);
    if (index === -1) return;
    const pageTables = tables.filter(t => placements[t.id]?.pageIndex === index);
    const pageSignatures = signatures.filter(s => s.pageIndex === index);
    const pageTextBoxes = textBoxes.filter(b => b.pageIndex === index && b.text.trim());
    const itemCount = pageTables.length + pageSignatures.length + pageTextBoxes.length;
    if (itemCount > 0) {
      const contents = [
        pageTables.length > 0 ? plural(pageTables.length, 'table') : '',
        pageSignatures.length > 0 ? plural(pageSignatures.length, 'signature') : '',
        pageTextBoxes.length > 0 ? plural(pageTextBoxes.length, 'text box').replace(/boxs$/, 'boxes') : ''
      ].filter(Boolean).join(' and ').replace(/ and (?=.* and )/, ', ');
      if (!window.confirm(`Page ${index + 1} has ${contents} on it. Remove the page and ${itemCount === 1 ? 'it' : 'them'}?`)) return;
    }

    // Its tables leave the list; if that would empty the list, the first one keeps its content,
    // ready to be placed again (as when the last table is removed)
    const goneIds = new Set(pageTables.map(t => t.id));
    let taken = tables.map((item, at) => ({ item, at })).filter(({ item }) => goneIds.has(item.id));
    let remaining = tables.filter(t => !goneIds.has(t.id));
    if (remaining.length === 0 && taken.length > 0) {
      remaining = [taken[0].item];
      taken = taken.slice(1);
      setPlaceByClick(false);
    }
    if (taken.length > 0) commitTables(remaining);
    if (!remaining.some(t => t.id === activeTableId)) setActiveTableId(remaining[0].id);

    const removedPlacements = Object.fromEntries(Object.entries(placements).filter(([, p]) => p.pageIndex === index));
    setPlacements(prev => Object.fromEntries(Object.entries(prev).filter(([, p]) => p.pageIndex !== index)));
    setSignatures(prev => prev.filter(s => s.pageIndex !== index));
    setTextBoxes(prev => prev.filter(b => b.pageIndex !== index));
    shiftPagesFrom(index + 1, -1);
    setPageSlots(prev => prev.filter(s => !(s.kind === 'blank' && s.id === id)));

    showPageNotice(
      `Blank page ${index + 1} removed`,
      offerUndo
        ? {
            kind: 'remove',
            slot: pageSlots[index],
            index,
            placements: removedPlacements,
            signatures: pageSignatures,
            textBoxes: pageTextBoxes,
            tables: taken,
            placeByClick
          }
        : null
    );
  };

  const undoPageChange = (undo: PageUndo) => {
    window.clearTimeout(pageNoticeTimerRef.current);
    setPageNotice(null);
    if (undo.kind === 'insert') {
      removeBlankPage(undo.slotId, false);
      return;
    }
    // Put the page back, then everything that was on it
    const at = Math.min(undo.index, pageSlots.length);
    setPageSlots(prev => [...prev.slice(0, at), undo.slot, ...prev.slice(at)]);
    shiftPagesFrom(at, 1);
    setPlacements(prev => ({
      ...prev,
      ...Object.fromEntries(Object.entries(undo.placements).map(([id, p]) => [id, { ...p, pageIndex: at }]))
    }));
    setSignatures(prev => [...prev, ...undo.signatures.map(s => ({ ...s, pageIndex: at }))]);
    setTextBoxes(prev => [...prev, ...undo.textBoxes.map(b => ({ ...b, pageIndex: at }))]);
    const missing = undo.tables.filter(({ item }) => !tables.some(t => t.id === item.id));
    if (missing.length > 0) {
      const next = [...tables];
      for (const { item, at: listIndex } of missing) next.splice(Math.min(listIndex, next.length), 0, item);
      commitTables(next);
    }
    setPlaceByClick(undo.placeByClick);
    showPageNotice(`Page ${at + 1} restored`, null);
  };

  const undo = useCallback(() => {
    if (historyIndex > 0) {
      setHistoryIndex(prev => prev - 1);
    }
  }, [historyIndex]);

  const redo = useCallback(() => {
    if (historyIndex < history.length - 1) {
      setHistoryIndex(prev => prev + 1);
    }
  }, [historyIndex, history.length]);

  // A table counts as focused from a click on it until a click anywhere else
  useEffect(() => {
    const handleMouseDown = (e: MouseEvent) => {
      tableFocusedRef.current = !!(e.target as HTMLElement | null)?.closest?.('[data-table-overlay]');
    };
    document.addEventListener('mousedown', handleMouseDown, true);
    return () => document.removeEventListener('mousedown', handleMouseDown, true);
  }, []);

  // Keyboard Shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      // Typing in a text box: Ctrl+Z undoes the typing there, not the table history
      if (mod && (key === 'z' || key === 'y') && (e.target as HTMLElement | null)?.tagName === 'TEXTAREA') return;
      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          redo();
        } else {
          undo();
        }
        return;
      }
      if (mod && key === 'y') {
        e.preventDefault();
        redo();
        return;
      }

      // Table copy / paste / duplicate. Typing in a cell and selected page text keep native behaviour.
      // A table's own cell paste (cells selected on the page being viewed) runs first and marks the
      // event handled. Ctrl+C on a table always copies the table too, even when it also copied a cell.
      const target = e.target as HTMLElement | null;
      const typing = !!target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if (!mod || e.shiftKey || e.altKey || typing) return;
      if (key !== 'c' && e.defaultPrevented) return;

      const activeIsPlaced = !!placements[activeTable.id];
      if (key === 'c' && tableFocusedRef.current && activeIsPlaced && !window.getSelection()?.toString()) {
        e.preventDefault();
        copyTable(activeTable.id);
      } else if (key === 'd' && tableFocusedRef.current && activeIsPlaced) {
        e.preventDefault(); // also stops the browser's "bookmark this page"
        duplicateTable(activeTable.id);
      } else if (key === 'v' && tableClipboard && fileData) {
        e.preventDefault();
        pasteTable();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  });

  const resetTables = () => {
    setPlacements({});
    setHistory([[{ id: FIRST_TABLE_ID, data: INITIAL_TABLE_DATA }]]);
    setHistoryIndex(0);
    setActiveTableId(FIRST_TABLE_ID);
    setPlaceByClick(true);
  };

  const handleRemoveFile = () => {
    setFile(null);
    setFileData(null);
    setSignatures([]);
    setPageSlots([]);
    setPageNotice(null);
    setTextBoxes([]);
    setEditingTextBoxId(null);
    setLineEdits([]);
    setEditingLineEditId(null);
    setActivePageIndex(0);
    resetTables();
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  // What would be lost by replacing the open PDF, e.g. "2 tables, 1 signature"
  const describeChanges = () => {
    const typedBoxes = textBoxes.filter(b => b.text.trim()).length;
    const blankPages = pageSlots.filter(s => s.kind === 'blank').length;
    return [
      placedTables.length > 0 && plural(placedTables.length, 'table'),
      signatures.length > 0 && plural(signatures.length, 'signature'),
      typedBoxes > 0 && (typedBoxes === 1 ? '1 text box' : `${typedBoxes} text boxes`),
      lineEdits.length > 0 && plural(lineEdits.length, 'replaced line'),
      blankPages > 0 && plural(blankPages, 'added blank page')
    ].filter(Boolean).join(', ');
  };

  // File Handlers
  // Open a PDF picked with the button or dropped on the page. Asks first when the open PDF has changes.
  // Why the bytes cannot be opened as a PDF, or null when they open fine
  const pdfOpenProblem = async (data: ArrayBuffer): Promise<string | null> => {
    if (data.byteLength === 0) return 'the file is empty';
    try {
      const doc: any = await getPDFDocument(data);
      const pages = doc.numPages;
      // Free this trial copy (the preview opens its own); a failure here says nothing about the file
      Promise.resolve()
        .then(() => doc.loadingTask?.destroy?.())
        .catch(() => { /* ignore */ });
      return pages > 0 ? null : 'it has no pages';
    } catch (err: any) {
      if (err?.name === 'PasswordException') return 'it is password-protected. Remove the password first, then open it here';
      return 'it is damaged or not a real PDF';
    }
  };

  // The file is opened first: a file that cannot be opened never replaces the current PDF.
  // Returns false when nothing was opened (unreadable file, or the user kept the current PDF).
  const loadPdfFile = async (selectedFile: File): Promise<boolean> => {
    // Only the newest pick or drop may open: a slow, larger file chosen first must not win
    const seq = ++loadSeqRef.current;
    const keepNote = fileData ? ' Your current PDF is unchanged.' : '';
    let buffer: ArrayBuffer;
    try {
      buffer = await readFileAsArrayBuffer(selectedFile);
    } catch (error) {
      console.error("File read error", error);
      if (seq === loadSeqRef.current) showDropNotice(`Can't open "${selectedFile.name}": the file could not be read.${keepNote}`, 7000);
      return false;
    }
    const problem = await pdfOpenProblem(buffer);
    if (seq !== loadSeqRef.current) return false;
    if (problem) {
      showDropNotice(`Can't open "${selectedFile.name}": ${problem}.${keepNote}`, 7000);
      return false;
    }
    if (fileData && hasChanges) {
      const ok = window.confirm(
        `Replace "${file?.name || 'the current PDF'}" with "${selectedFile.name}"?\n\n` +
          `Your changes to the current PDF (${describeChanges()}) will be lost. Download it first if you want to keep them.`
      );
      if (!ok) return false;
    }
    setFile(selectedFile);
    setFileData(buffer);
    setStatus('idle');
    setSignatures([]);
    setPageSlots([]);
    setPageNotice(null);
    setTextBoxes([]);
    setEditingTextBoxId(null);
    setLineEdits([]);
    setEditingLineEditId(null);
    setActivePageIndex(0);
    resetTables();
    setIsSidebarOpen(false);
    return true;
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const selectedFile = e.target.files?.[0];
    // Cleared so picking the same file again (e.g. after answering "keep") still works
    e.target.value = '';
    if (selectedFile) loadPdfFile(selectedFile);
  };

  // ---- Drag and drop from Explorer: anywhere on the page ----
  const showDropNotice = (text: string, ms = 4000) => {
    window.clearTimeout(dropNoticeTimerRef.current);
    setDropNotice(text);
    dropNoticeTimerRef.current = window.setTimeout(() => setDropNotice(null), ms);
  };
  const isPdfFile = (f: File) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
  // Pictures the signature window can read
  const isSignatureImage = (f: File) =>
    /^image\/(png|jpeg|gif|webp|bmp)$/.test(f.type) || /\.(png|jpe?g|gif|webp|bmp)$/i.test(f.name);
  // Only drags that carry files react (not selected text)
  const dragHasFiles = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes('Files');
  // While a window is open over the page, drops are refused
  const dropBlocked = signatureModalOpen || !!signatureFileToProcess || flattenQuestionOpen;

  const showDragHighlight = () => {
    window.clearTimeout(dragWatchdogRef.current);
    if (dropBlocked) return;
    if (!isDraggingFile) setIsDraggingFile(true);
    dragWatchdogRef.current = window.setTimeout(() => setIsDraggingFile(false), 1000);
  };
  const hideDragHighlight = () => {
    window.clearTimeout(dragWatchdogRef.current);
    setIsDraggingFile(false);
  };
  const handleDragEnter = (e: React.DragEvent) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    showDragHighlight();
  };
  const handleDragOver = (e: React.DragEvent) => {
    if (!dragHasFiles(e)) return;
    // Without this the browser opens the dropped file in the tab, and unsaved work is lost
    e.preventDefault();
    e.dataTransfer.dropEffect = dropBlocked ? 'none' : 'copy';
    showDragHighlight();
  };
  const handleDragLeave = (e: React.DragEvent) => {
    if (!dragHasFiles(e)) return;
    // Moving between elements inside the page also fires "leave": hide only when the drag
    // really left the page (going to nothing, or to something outside it)
    const next = e.relatedTarget as Node | null;
    if (!next || !e.currentTarget.contains(next)) hideDragHighlight();
  };
  // Timers stop when leaving the tool
  useEffect(() => () => {
    window.clearTimeout(dragWatchdogRef.current);
    window.clearTimeout(dropNoticeTimerRef.current);
  }, []);
  const handleDrop = async (e: React.DragEvent) => {
    if (!dragHasFiles(e)) return;
    e.preventDefault();
    hideDragHighlight();
    if (dropBlocked) return;

    const dropped = Array.from(e.dataTransfer.files);
    const pdf = dropped.find(isPdfFile);
    if (pdf) {
      const opened = await loadPdfFile(pdf);
      if (opened && dropped.length > 1) showDropNotice(`Opened "${pdf.name}". One PDF at a time: the other files were skipped.`);
      return;
    }
    const image = dropped.find(isSignatureImage);
    if (image) {
      if (!fileData) {
        showDropNotice('Open a PDF first, then drop a signature image on it.');
        return;
      }
      setSignatureFileToProcess(image);
      setSignatureModalOpen(true);
      return;
    }
    showDropNotice('Only a PDF, or a PNG / JPG signature image, can be dropped here.');
  };

  // `flattenEditedPages` is the answer to the flatten question; without it, the checks run and the
  // question is asked first when lines were replaced
  const handleDownload = async (flattenEditedPages?: boolean) => {
    if (!fileData) return;
    if (!hasChanges) return;
    setFlattenQuestionOpen(false);

    if (flattenEditedPages === undefined) {
      // Characters the PDF's built-in fonts can't draw come out as "?": say which, and let the user fix them first
      const allText = [
        ...placedTables.flatMap(t => [...t.data.headers, ...t.data.rows.flat()]),
        ...textBoxes.map(b => b.text),
        ...lineEdits.map(e => e.text)
      ].join('');
      const unsupported = unsupportedCharacters(allText);
      if (
        unsupported.length > 0 &&
        !window.confirm(
          `These characters can't be drawn by the PDF's built-in fonts and will show as "?" in the downloaded file:\n\n` +
            `${unsupported.slice(0, 20).join('  ')}${unsupported.length > 20 ? '  …' : ''}\n\nDownload anyway?`
        )
      ) {
        return;
      }
      if (lineEdits.length > 0) {
        setFlattenQuestionOpen(true);
        return;
      }
    }

    setStatus('processing');
    try {
      const newPdfBytes = await insertTablesIntoPDF(fileData, placedTables, signatures, pageSlots, textBoxes, lineEdits, {
        flattenEditedPages: !!flattenEditedPages
      });
      const blob = new Blob([newPdfBytes as any], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `updated_${file?.name || 'document.pdf'}`;
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setStatus('success');
      setTimeout(() => setStatus('idle'), 3000);
    } catch (error) {
      console.error("PDF Generation Error", error);
      setStatus('error');
    }
  };

  // Signature Logic
  const handleSignatureUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const selected = e.target.files[0];
      setSignatureFileToProcess(selected);
      setSignatureModalOpen(true);
      e.target.value = '';
    }
  };

  const addSignature = (dataUrl: string) => {
     setSignatures(prev => [...prev, {
         id: Math.random().toString(36).substring(2, 11),
         dataUrl,
         x: 80,
         y: 120, 
         width: 150,
         height: 70,
         pageIndex: activePageIndex
     }]);
     setSignatureFileToProcess(null);
     setSignatureModalOpen(false);
     setIsSidebarOpen(false);
  };

  const updateSignature = (updated: SignatureData) => {
      setSignatures(prev => prev.map(s => s.id === updated.id ? updated : s));
  };

  const removeSignature = (id: string) => {
      setSignatures(prev => prev.filter(s => s.id !== id));
  };

  // --- Replaced Lines ---

  // A line of the PDF's own text was clicked: start replacing it, with its own words to edit
  const startLineEdit = (edit: Omit<LineEdit, 'id'>) => {
    const id = newLineEditId();
    setLineEdits(prev => [...prev.filter(e => !(e.sourceIndex === edit.sourceIndex && e.lineKey === edit.lineKey)), { ...edit, id }]);
    setEditingLineEditId(id);
  };

  const updateLineEdit = (edit: LineEdit) => {
    setLineEdits(prev => prev.map(e => (e.id === edit.id ? edit : e)));
  };

  // Typing ended: Esc puts the earlier text back; a line left as it was is no longer counted as replaced
  const finishLineEdit = (id: string, revertText?: string) => {
    setLineEdits(prev =>
      prev
        .map(e => (e.id === id && revertText !== undefined ? { ...e, text: revertText } : e))
        .filter(e => e.id !== id || e.text !== e.original || e.bold !== e.originalBold || e.italic !== e.originalItalic)
    );
    setEditingLineEditId(current => (current === id ? null : current));
  };

  const restoreLine = (id: string) => {
    setLineEdits(prev => prev.filter(e => e.id !== id));
    setEditingLineEditId(current => (current === id ? null : current));
  };

  // The page a replaced line is on, as shown (added blank pages included)
  const lineEditPage = (edit: LineEdit) => {
    const index = pageSlots.findIndex(s => s.kind === 'original' && s.sourceIndex === edit.sourceIndex);
    return index === -1 ? edit.sourceIndex : index;
  };

  // --- Text Boxes ---

  // Adds an empty text box with its top-left corner at the spot and starts typing in it;
  // a box that would run off the right edge moves left instead
  const addTextBox = (spot: { pageIndex: number; x: number; y: number; pageWidth: number }) => {
    const margin = 18;
    const width = Math.min(TEXT_BOX_DEFAULT_WIDTH, Math.max(40, spot.pageWidth - 2 * margin));
    const x = Math.max(0, Math.min(spot.x, spot.pageWidth - margin - width));
    const box: TextBoxData = { id: newTextBoxId(), pageIndex: spot.pageIndex, x, y: spot.y, width, text: '', style: { fontSize: TEXT_BOX_FONT_SIZE } };
    setTextBoxes(prev => [...prev, box]);
    setEditingTextBoxId(box.id);
  };

  // Adds a text box in the part of the page being viewed that is on screen
  const addTextBoxOnActivePage = () => {
    const height = layoutTextBox({ id: '', pageIndex: 0, x: 0, y: 0, width: TEXT_BOX_DEFAULT_WIDTH, text: '', style: {} }).height;
    const spot = visibleSpotOnPage(activePageIndex, { width: TEXT_BOX_DEFAULT_WIDTH, height });
    addTextBox({ pageIndex: activePageIndex, x: spot.x, y: spot.y, pageWidth: spot.pageWidth });
  };

  const updateTextBox = (box: TextBoxData) => {
    setTextBoxes(prev => prev.map(b => (b.id === box.id ? box : b)));
  };

  const removeTextBox = (id: string) => {
    setTextBoxes(prev => prev.filter(b => b.id !== id));
    setEditingTextBoxId(current => (current === id ? null : current));
  };

  // Typing ended: Esc puts the earlier text back; a box left empty is removed
  const finishTextEdit = (id: string, revertText?: string) => {
    setTextBoxes(prev =>
      prev
        .map(b => (b.id === id && revertText !== undefined ? { ...b, text: revertText } : b))
        .filter(b => b.id !== id || b.text.trim() !== '')
    );
    setEditingTextBoxId(current => (current === id ? null : current));
  };

  // Place or center the active table on the current page
  const handlePlaceTableOnActivePage = () => {
    setTablePlacement(activeTable.id, { ...DEFAULT_PLACEMENT, pageIndex: activePageIndex });
    // Scroll to page
    const el = document.getElementById(`pdf-page-container-${activePageIndex}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  // Quick Preset Selection
  const applyPreset = (preset: typeof TABLE_PRESETS[0]) => {
    handleTableDataChange(activeTable.id, cloneTableData(preset.data));
    if (!activePlacement) {
      handlePlaceTableOnActivePage();
    }
  };

  // Scroll smoothly to a specific page
  const scrollToPage = (pageIdx: number) => {
    setActivePageIndex(pageIdx);
    const el = document.getElementById(`pdf-page-container-${pageIdx}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  // Formatted file size helper
  const formattedFileSize = file ? (file.size > 1024 * 1024 ? `${(file.size / (1024 * 1024)).toFixed(1)} MB` : `${Math.round(file.size / 1024)} KB`) : null;

  return (
    <div
      className="flex flex-col h-screen bg-slate-50 text-slate-800 font-sans"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* A file dragged in from Explorer */}
      {isDraggingFile && (
        <div
          data-drop-overlay
          className="fixed inset-0 z-60 pointer-events-none bg-indigo-600/10 border-4 border-dashed border-indigo-500 flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl shadow-2xl border border-indigo-200 px-6 py-5 flex flex-col items-center text-center gap-1.5 max-w-sm">
            <Upload className="w-8 h-8 text-indigo-600 mb-1" />
            <span className="text-sm font-bold text-slate-900">{fileData ? 'Drop a PDF to open it instead' : 'Drop a PDF to open it'}</span>
            {fileData && (
              <span className="text-xs text-slate-600">or drop a PNG / JPG image to add it as a signature</span>
            )}
            <span className="text-[11px] text-slate-400">The file stays on your computer: nothing is uploaded.</span>
          </div>
        </div>
      )}

      {/* Message about a dropped or picked file that could not be used (wrong type, damaged, locked) */}
      {dropNotice && (
        <div
          role="status"
          data-drop-notice
          className="fixed top-20 left-1/2 -translate-x-1/2 z-60 bg-slate-900/95 text-white text-xs font-medium px-4 py-2 rounded-xl shadow-xl max-w-[90vw] text-center"
        >
          {dropNotice}
        </div>
      )}

      {/* Global Hidden File Input for PDF uploads */}
      <input
        type="file"
        ref={fileInputRef}
        className="hidden"
        accept="application/pdf"
        onChange={handleFileUpload}
      />

      {/* Signature Modal (Draw or Upload) */}
      {(signatureModalOpen || signatureFileToProcess) && (
        <ImageProcessorModal 
          file={signatureFileToProcess} 
          onConfirm={addSignature} 
          onCancel={() => {
            setSignatureModalOpen(false);
            setSignatureFileToProcess(null);
          }} 
        />
      )}

      {/* Download question: replaced lines are only covered unless their pages are flattened */}
      {flattenQuestionOpen && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setFlattenQuestionOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="flatten-question-title"
            data-flatten-question
            className="bg-white rounded-2xl shadow-2xl border border-slate-200 max-w-md w-full p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div>
              <h2 id="flatten-question-title" className="text-sm font-bold text-slate-900">
                How should the replaced lines be saved?
              </h2>
              <p className="text-xs text-slate-500 mt-1 leading-relaxed">
                {plural(lineEdits.length, 'line')} on {plural(new Set(lineEdits.map(e => e.sourceIndex)).size, 'page')} {lineEdits.length === 1 ? 'was' : 'were'} replaced.
              </p>
            </div>
            <button
              onClick={() => handleDownload(true)}
              className="w-full text-left p-3 rounded-xl border-2 border-indigo-500 bg-indigo-50/60 hover:bg-indigo-50 transition-colors"
            >
              <span className="block text-xs font-semibold text-indigo-800">Flatten edited pages (Recommended)</span>
              <span className="block text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                The old words are truly gone from the file. Those pages become pictures; your new words, tables,
                text boxes and signatures stay sharp on top. Other text on those pages can no longer be selected or searched.
              </span>
            </button>
            <button
              onClick={() => handleDownload(false)}
              className="w-full text-left p-3 rounded-xl border border-slate-200 hover:border-slate-300 hover:bg-slate-50 transition-colors"
            >
              <span className="block text-xs font-semibold text-slate-800">Keep as text</span>
              <span className="block text-[11px] text-slate-600 mt-0.5 leading-relaxed">
                The old words are only covered: they are still in the file and can be copied or extracted.
                All text on the pages stays selectable.
              </span>
            </button>
            <div className="flex justify-end">
              <button
                onClick={() => setFlattenQuestionOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg"
              >
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Top Application Header */}
      <header className="bg-white border-b border-slate-200 px-4 sm:px-6 h-16 flex items-center justify-between shrink-0 z-30 shadow-xs relative">
        <div className="flex items-center gap-3 min-w-0">
          <Link 
            to="/" 
            className="p-2 text-slate-500 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors flex items-center shrink-0"
            title="Back to Toolkit Dashboard"
          >
            <ArrowLeft size={18} />
          </Link>

          <button 
            className="lg:hidden p-2 text-slate-600 hover:bg-slate-100 rounded-lg transition-colors shrink-0"
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
            title="Toggle Studio Inspector"
          >
            {isSidebarOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
          
          <div className="bg-indigo-600 text-white p-2 rounded-lg shrink-0 shadow-xs">
            <Layout size={18} />
          </div>

          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-base sm:text-lg font-bold text-slate-900 tracking-tight truncate">
                PDF Sign & Table Placer
              </h1>
              <span className="text-xs font-semibold px-2 py-0.5 bg-indigo-50 text-indigo-700 rounded-md border border-indigo-200 hidden sm:inline-block">
                v2.4
              </span>
            </div>
            <p className="text-xs text-slate-500 hidden md:block truncate">
              {file ? `${file.name} (${formattedFileSize})` : 'Position interactive tables and electronic signatures on PDF pages'}
            </p>
          </div>
        </div>

        {/* Header Right Actions */}
        <div className="flex items-center gap-2 shrink-0">
          {/* Global Undo / Redo */}
          <div className="flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200">
            <button 
              onClick={undo} 
              disabled={historyIndex === 0}
              className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-white rounded disabled:opacity-30 disabled:hover:bg-transparent transition-all"
              title="Undo (Ctrl+Z)"
            >
              <Undo size={14} />
            </button>
            <button 
              onClick={redo} 
              disabled={historyIndex === history.length - 1}
              className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-white rounded disabled:opacity-30 disabled:hover:bg-transparent transition-all"
              title="Redo (Ctrl+Y)"
            >
              <Redo size={14} />
            </button>
          </div>

          {/* Primary Action Button: Download PDF */}
          <button
            onClick={() => handleDownload()}
            disabled={!fileData || !hasChanges || status === 'processing'}
            className="flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 disabled:cursor-not-allowed rounded-lg shadow-xs transition-all"
            title="Generate and export updated PDF"
          >
            {status === 'processing' ? (
              <>
                <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin"></div>
                <span className="hidden sm:inline">Generating...</span>
              </>
            ) : status === 'success' ? (
              <>
                <Check size={14} className="text-white" />
                <span>Downloaded!</span>
              </>
            ) : (
              <>
                <Download size={14} />
                <span>Export PDF</span>
              </>
            )}
          </button>
        </div>
      </header>

      {/* Main Studio Workspace Layout */}
      <main className="flex-1 flex overflow-hidden relative">
        
        {/* Mobile Backdrop */}
        {isSidebarOpen && (
          <div 
            className="absolute inset-0 bg-slate-900/40 z-20 lg:hidden backdrop-blur-xs transition-opacity"
            onClick={() => setIsSidebarOpen(false)}
          />
        )}

        {/* Left Studio Inspector Panel */}
        <aside 
          className={`
            absolute top-0 bottom-0 left-0 z-30 w-84 bg-white border-r border-slate-200 flex flex-col shadow-xl 
            transition-transform duration-300 ease-in-out
            ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full'}
            lg:static lg:translate-x-0 lg:shadow-none
          `}
        >
          {/* Mobile Drawer Close Header */}
          <div className="lg:hidden flex items-center justify-between p-3.5 border-b border-slate-200 bg-slate-50">
            <span className="font-bold text-xs text-slate-800 uppercase tracking-wider">Studio Inspector</span>
            <button 
              onClick={() => setIsSidebarOpen(false)}
              className="p-1 bg-white border border-slate-200 rounded-md text-slate-500 hover:text-slate-700"
            >
              <X size={16} />
            </button>
          </div>

          {/* Segmented Studio Tabs */}
          <div className="p-3 border-b border-slate-200 bg-slate-50/50 flex items-center gap-1">
            <button
              onClick={() => setActiveStudioTab('table')}
              className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-all flex items-center justify-center gap-1.5 ${
                activeStudioTab === 'table'
                  ? 'bg-white text-indigo-700 shadow-2xs border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Table2 size={13} />
              <span>Tables</span>
              {placedTables.length > 0 && (
                <span className="px-1.5 py-0.2 bg-indigo-100 text-indigo-800 rounded-full text-[10px] font-mono">
                  {placedTables.length}
                </span>
              )}
            </button>

            <button
              onClick={() => setActiveStudioTab('signatures')}
              className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-all flex items-center justify-center gap-1.5 ${
                activeStudioTab === 'signatures'
                  ? 'bg-white text-indigo-700 shadow-2xs border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <PenTool size={13} />
              <span>Signatures</span>
              {signatures.length > 0 && (
                <span className="px-1.5 py-0.2 bg-emerald-100 text-emerald-800 rounded-full text-[10px] font-mono">
                  {signatures.length}
                </span>
              )}
            </button>

            <button
              onClick={() => setActiveStudioTab('text')}
              className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-all flex items-center justify-center gap-1.5 ${
                activeStudioTab === 'text'
                  ? 'bg-white text-indigo-700 shadow-2xs border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Type size={13} />
              <span>Text</span>
              {textBoxes.length > 0 && (
                <span className="px-1.5 py-0.2 bg-sky-100 text-sky-800 rounded-full text-[10px] font-mono">
                  {textBoxes.length}
                </span>
              )}
            </button>

            <button
              onClick={() => setActiveStudioTab('document')}
              className={`flex-1 py-1.5 text-xs font-semibold rounded-md transition-all flex items-center justify-center gap-1.5 ${
                activeStudioTab === 'document'
                  ? 'bg-white text-indigo-700 shadow-2xs border border-slate-200'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <FileText size={13} />
              <span>Doc</span>
            </button>
          </div>

          {/* Tab Content Panes */}
          <div className="flex-1 overflow-y-auto p-4 space-y-5 text-xs">
            
            {/* ============================================================== */}
            {/* TAB 1: TABLE STUDIO                                            */}
            {/* ============================================================== */}
            {activeStudioTab === 'table' && (
              <div className="space-y-4">
                {/* Placement Status Card (for the active table) */}
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl flex flex-col gap-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      {tables.length > 1 ? `Table ${tables.indexOf(activeTable) + 1} Placement` : 'Placement Status'}
                    </span>
                    {activePlacement ? (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1">
                        <CheckCircle size={10} /> Page {activePlacement.pageIndex + 1}
                      </span>
                    ) : (
                      <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-slate-100 text-slate-500 border border-slate-200">
                        Not Placed
                      </span>
                    )}
                  </div>

                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    {activePlacement
                      ? `Table is positioned on Page ${activePlacement.pageIndex + 1}. Drag the table border to relocate or use handles to resize.`
                      : placeByClick
                        ? 'Click anywhere on the PDF sheet in the canvas to place your table, or use the quick button below.'
                        : 'Table removed from the page. Its content is kept: use the button below to place it again.'}
                  </p>

                  <div className="flex items-center gap-2 pt-1">
                    {!fileData ? (
                      <button
                        onClick={() => fileInputRef.current?.click()}
                        className="flex-1 py-1.5 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium text-xs transition-colors flex items-center justify-center gap-1.5 shadow-xs"
                      >
                        <Upload size={13} />
                        <span>Upload PDF First</span>
                      </button>
                    ) : !activePlacement ? (
                      <button
                        onClick={handlePlaceTableOnActivePage}
                        className="flex-1 py-1.5 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium text-xs transition-colors flex items-center justify-center gap-1.5 shadow-xs"
                      >
                        <Plus size={13} />
                        <span>Place on Page {activePageIndex + 1}</span>
                      </button>
                    ) : (
                      <>
                        <button
                          onClick={handlePlaceTableOnActivePage}
                          className="flex-1 py-1.5 px-2 bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 rounded-lg font-medium text-xs transition-colors"
                          title="Re-center table"
                        >
                          Center on Page {activePageIndex + 1}
                        </button>
                        <button
                          onClick={() => removeTable(activeTable.id)}
                          className="py-1.5 px-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg font-medium text-xs transition-colors flex items-center gap-1"
                          title="Remove this table"
                        >
                          <Trash2 size={13} />
                          <span>Remove</span>
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {/* All Tables: select, duplicate, copy & paste across pages */}
                {fileData && (
                  <div className="p-3 bg-white border border-slate-200 rounded-xl space-y-2">
                    <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                      Tables on this document ({placedTables.length})
                    </span>

                    {placedTables.length === 0 ? (
                      <p className="text-[11px] text-slate-400">No table placed yet.</p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {tables.map((t, index) => {
                          const p = placements[t.id];
                          if (!p) return null;
                          const isActive = t.id === activeTable.id;
                          return (
                            <div
                              key={t.id}
                              onClick={() => {
                                setActiveTableId(t.id);
                                scrollToPage(p.pageIndex);
                              }}
                              className={`p-2 rounded-lg border flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                                isActive ? 'bg-indigo-50/70 border-indigo-200' : 'bg-white border-slate-200 hover:border-slate-300'
                              }`}
                            >
                              <div className="min-w-0">
                                <span className="font-semibold text-slate-800 block text-xs">Table {index + 1}</span>
                                <span className="text-[10px] text-slate-500 font-mono">
                                  Page {p.pageIndex + 1} · {t.data.headers.length}×{t.data.rows.length + 1}
                                </span>
                              </div>
                              <div className="flex items-center gap-0.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                                <button
                                  onClick={() => duplicateTable(t.id)}
                                  className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-slate-100 rounded"
                                  title="Duplicate next to it (Ctrl+D)"
                                >
                                  <CopyPlus size={13} />
                                </button>
                                <button
                                  onClick={() => copyTable(t.id)}
                                  className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-slate-100 rounded"
                                  title="Copy, then paste on any page (Ctrl+C)"
                                >
                                  <ClipboardCopy size={13} />
                                </button>
                                <button
                                  onClick={() => removeTable(t.id)}
                                  className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded"
                                  title="Remove this table"
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}

                    <button
                      onClick={addTable}
                      className="w-full py-1.5 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-lg font-medium text-xs transition-colors flex items-center justify-center gap-1.5 shadow-xs"
                      title="Add a blank table to the page you are viewing, in the part that is on screen"
                    >
                      <Plus size={13} />
                      <span>Add new table on Page {activePageIndex + 1}</span>
                    </button>

                    <button
                      onClick={pasteTable}
                      disabled={!tableClipboard}
                      className="w-full py-1.5 px-3 bg-white hover:bg-indigo-50 disabled:hover:bg-white border border-slate-200 text-slate-700 disabled:text-slate-300 rounded-lg font-medium text-xs transition-colors flex items-center justify-center gap-1.5"
                      title={tableClipboard ? 'Paste the copied table onto the page you are viewing (Ctrl+V)' : 'Copy a table first'}
                    >
                      <ClipboardPaste size={13} />
                      <span>{tableClipboard ? `Paste on Page ${activePageIndex + 1}` : 'Paste (copy a table first)'}</span>
                    </button>

                    {tableNotice && (
                      <p className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-md px-2 py-1">
                        {tableNotice}
                      </p>
                    )}
                  </div>
                )}

                {/* Table Dimensions & Structure Summary */}
                <div className="p-3 bg-white border border-slate-200 rounded-xl space-y-2">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                    Grid Structure
                  </span>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <div className="bg-slate-50 p-2 rounded-lg border border-slate-100">
                      <span className="text-slate-400 text-[10px] block">Columns</span>
                      <span className="font-mono font-bold text-slate-800 text-sm">
                        {tableData.headers.length} cols
                      </span>
                    </div>
                    <div className="bg-slate-50 p-2 rounded-lg border border-slate-100">
                      <span className="text-slate-400 text-[10px] block">Rows</span>
                      <span className="font-mono font-bold text-slate-800 text-sm">
                        {tableData.rows.length + 1} rows
                      </span>
                    </div>
                  </div>
                </div>

                {/* Quick Presets */}
                <div className="space-y-2">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                    Quick Table Templates
                  </span>
                  <div className="flex flex-col gap-1.5">
                    {TABLE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        onClick={() => applyPreset(preset)}
                        className="w-full text-left p-2.5 bg-white hover:bg-indigo-50/50 hover:border-indigo-200 border border-slate-200 rounded-xl transition-all group"
                      >
                        <div className="flex items-center justify-between mb-0.5">
                          <span className="font-semibold text-slate-800 group-hover:text-indigo-700">
                            {preset.name}
                          </span>
                          <span className="text-[10px] text-slate-400 font-mono">Apply</span>
                        </div>
                        <p className="text-[11px] text-slate-500 leading-normal">
                          {preset.desc}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>

                {/* Interactive Editing Cheatsheet */}
                <div className="p-3 bg-indigo-50/50 border border-indigo-100 rounded-xl space-y-1.5 text-[11px] text-indigo-900">
                  <span className="font-bold flex items-center gap-1 text-indigo-950">
                    <Info size={12} className="text-indigo-600" />
                    <span>How to Edit Table on PDF:</span>
                  </span>
                  <ul className="list-disc list-inside space-y-1 text-slate-600 leading-relaxed pl-1">
                    <li><strong className="text-slate-800">Double-click</strong> any cell to type text</li>
                    <li><strong className="text-slate-800">Drag borders</strong> to adjust column/row widths</li>
                    <li><strong className="text-slate-800">Bottom-right handle</strong> scales whole table</li>
                    <li><strong className="text-slate-800">Drag across cells</strong> to select, merge, or format</li>
                  </ul>
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* TAB 2: SIGNATURE STUDIO                                        */}
            {/* ============================================================== */}
            {activeStudioTab === 'signatures' && (
              <div className="space-y-4">
                {/* Add Signature Action Cards */}
                <div className="space-y-2">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                    Add New Signature
                  </span>

                  <button
                    onClick={() => {
                      setSignatureFileToProcess(null);
                      setSignatureModalOpen(true);
                    }}
                    className="w-full py-2.5 px-3 bg-indigo-600 hover:bg-indigo-700 text-white rounded-xl font-semibold text-xs transition-colors flex items-center justify-center gap-2 shadow-xs"
                  >
                    <PenTool size={14} />
                    <span>Draw or Upload Signature</span>
                  </button>

                  <label className="w-full py-2 px-3 bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 rounded-xl font-medium text-xs transition-colors flex items-center justify-center gap-2 cursor-pointer shadow-2xs">
                    <Upload size={14} className="text-slate-500" />
                    <span>Upload Image Directly</span>
                    <input 
                      type="file" 
                      className="hidden" 
                      accept="image/*" 
                      onChange={handleSignatureUpload} 
                    />
                  </label>
                </div>

                {/* Placed Signatures List */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                      Placed Signatures ({signatures.length})
                    </span>
                    {signatures.length > 0 && (
                      <button
                        onClick={() => setSignatures([])}
                        className="text-[11px] text-rose-600 hover:text-rose-700"
                      >
                        Clear All
                      </button>
                    )}
                  </div>

                  {signatures.length === 0 ? (
                    <div className="p-6 bg-slate-50 border border-dashed border-slate-200 rounded-xl text-center flex flex-col items-center justify-center">
                      <PenTool size={24} className="text-slate-300 mb-2" />
                      <span className="text-slate-600 font-medium text-xs mb-0.5">No Signatures Placed</span>
                      <p className="text-[11px] text-slate-400">
                        Draw or upload your signature to place it on the document.
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {signatures.map((sig, index) => (
                        <div 
                          key={sig.id}
                          className="p-2.5 bg-white border border-slate-200 rounded-xl flex items-center justify-between gap-2 shadow-2xs hover:border-slate-300 transition-colors"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="w-12 h-9 bg-slate-100 rounded border border-slate-200 overflow-hidden flex items-center justify-center p-0.5 shrink-0">
                              <img 
                                src={sig.dataUrl} 
                                alt="Signature preview" 
                                className="max-w-full max-h-full object-contain" 
                              />
                            </div>
                            <div className="min-w-0">
                              <span className="font-semibold text-slate-800 block text-xs truncate">
                                Signature #{index + 1}
                              </span>
                              <span className="text-[10px] text-slate-500 font-mono">
                                Page {sig.pageIndex + 1} · {Math.round(sig.width)}×{Math.round(sig.height)}pt
                              </span>
                            </div>
                          </div>

                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              onClick={() => scrollToPage(sig.pageIndex)}
                              className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-slate-100 rounded"
                              title={`Jump to Page ${sig.pageIndex + 1}`}
                            >
                              <ExternalLink size={13} />
                            </button>
                            <button
                              onClick={() => removeSignature(sig.id)}
                              className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded"
                              title="Delete this signature"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-500 leading-relaxed">
                  💡 <strong className="text-slate-700">Tip:</strong> You can drag any signature across the PDF canvas to place it, and use the bottom-right corner circle to resize it.
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* TAB 3: TEXT                                                    */}
            {/* ============================================================== */}
            {activeStudioTab === 'text' && (
              <div className="space-y-4">
                <div className="space-y-2">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                    Add Text
                  </span>
                  <button
                    onClick={addTextBoxOnActivePage}
                    disabled={!fileData}
                    className="w-full py-2.5 px-3 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white rounded-xl font-semibold text-xs transition-colors flex items-center justify-center gap-2 shadow-xs"
                  >
                    <Type size={14} />
                    <span>Add text on Page {activePageIndex + 1}</span>
                  </button>
                  <p className="text-[11px] text-slate-500 leading-relaxed">
                    Or click any empty spot on a page while this tab is open.
                  </p>
                </div>

                <div className="space-y-2">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                    Text on this document ({textBoxes.length})
                  </span>

                  {textBoxes.length === 0 ? (
                    <div className="p-6 bg-slate-50 border border-dashed border-slate-200 rounded-xl text-center flex flex-col items-center justify-center">
                      <Type size={24} className="text-slate-300 mb-2" />
                      <span className="text-slate-600 font-medium text-xs mb-0.5">No Text Added</span>
                      <p className="text-[11px] text-slate-400">
                        Click a page to type a note, a name or a date anywhere on it.
                      </p>
                    </div>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {textBoxes.map(box => (
                        <div
                          key={box.id}
                          data-text-box-item={box.id}
                          className="p-2.5 bg-white border border-slate-200 rounded-xl flex items-center justify-between gap-2 shadow-2xs hover:border-slate-300 transition-colors"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-800 block text-xs truncate">
                              {box.text.trim() ? box.text.trim().split('\n')[0] : 'Empty text box'}
                            </span>
                            <span className="text-[10px] text-slate-500 font-mono">
                              Page {box.pageIndex + 1} · {box.style.fontSize ?? TEXT_BOX_FONT_SIZE}pt
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              onClick={() => scrollToPage(box.pageIndex)}
                              className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-slate-100 rounded"
                              title={`Jump to Page ${box.pageIndex + 1}`}
                            >
                              <ExternalLink size={13} />
                            </button>
                            <button
                              onClick={() => removeTextBox(box.id)}
                              className="p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded"
                              title="Delete this text box"
                            >
                              <Trash2 size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                    Replaced lines ({lineEdits.length})
                  </span>

                  {lineEdits.length === 0 ? (
                    <p className="p-3 bg-slate-50 border border-dashed border-slate-200 rounded-xl text-[11px] text-slate-500 leading-relaxed">
                      While this tab is open, lines of the PDF's own text light up when you point at them. Click one to replace its words.
                      Scanned pages (pictures of text) have no lines to click.
                    </p>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {lineEdits.map(edit => (
                        <div
                          key={edit.id}
                          data-line-edit-item={edit.id}
                          className="p-2.5 bg-white border border-slate-200 rounded-xl flex items-center justify-between gap-2 shadow-2xs hover:border-slate-300 transition-colors"
                        >
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-800 block text-xs truncate">
                              {edit.text.trim() ? edit.text : 'Line erased'}
                            </span>
                            <span className="text-[10px] text-slate-500 block truncate">
                              Page {lineEditPage(edit) + 1} · was <span className="line-through">{edit.original}</span>
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              onClick={() => scrollToPage(lineEditPage(edit))}
                              className="p-1 text-slate-400 hover:text-indigo-600 hover:bg-slate-100 rounded"
                              title={`Jump to Page ${lineEditPage(edit) + 1}`}
                            >
                              <ExternalLink size={13} />
                            </button>
                            <button
                              onClick={() => restoreLine(edit.id)}
                              className="p-1 text-slate-400 hover:text-sky-700 hover:bg-sky-50 rounded"
                              title="Restore original line"
                            >
                              <RotateCcw size={13} />
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-500 leading-relaxed">
                  💡 <strong className="text-slate-700">Tip:</strong> Click a text box to edit it, drag it to move it, and drag its right edge to change where lines wrap. Press Esc while typing to undo the typing.
                  A replaced line keeps the old line's place; longer text is made a little smaller to fit.
                </div>
              </div>
            )}

            {/* ============================================================== */}
            {/* TAB 4: DOCUMENT INFO & PAGES                                   */}
            {/* ============================================================== */}
            {activeStudioTab === 'document' && (
              <div className="space-y-4">
                {/* Upload or Replace PDF Box */}
                <div className="space-y-2">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                    Document File
                  </span>

                  {file ? (
                    <div className="p-3 bg-white border border-slate-200 rounded-xl space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <div className="p-1.5 bg-red-50 text-red-600 rounded-md shrink-0">
                            <FileText size={16} />
                          </div>
                          <div className="min-w-0">
                            <span className="font-semibold text-slate-900 block text-xs truncate">
                              {file.name}
                            </span>
                            <span className="text-[10px] text-slate-400 font-mono">
                              {formattedFileSize}
                            </span>
                          </div>
                        </div>
                        <CheckCircle size={15} className="text-emerald-500 shrink-0 mt-0.5" />
                      </div>

                      <div className="flex items-center gap-2 pt-1">
                        <button
                          onClick={() => fileInputRef.current?.click()}
                          className="flex-1 py-1.5 px-2.5 bg-slate-50 hover:bg-slate-100 text-slate-700 border border-slate-200 rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5"
                          title="Select a different PDF file"
                        >
                          <RefreshCw size={12} className="text-slate-500" />
                          <span>Replace File</span>
                        </button>
                        <button
                          onClick={handleRemoveFile}
                          className="py-1.5 px-2.5 bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 rounded-lg text-xs font-medium transition-colors flex items-center justify-center gap-1.5 shrink-0"
                          title="Delete uploaded PDF and clear workspace"
                        >
                          <Trash2 size={12} />
                          <span>Remove</span>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div
                      onClick={() => fileInputRef.current?.click()}
                      className="border-2 border-dashed border-slate-300 hover:border-indigo-400 rounded-xl p-6 flex flex-col items-center justify-center text-center cursor-pointer bg-slate-50/50 hover:bg-slate-50 transition-all"
                    >
                      <Upload className="w-8 h-8 text-slate-400 mb-2" />
                      <span className="text-xs font-semibold text-slate-700">Click to upload PDF</span>
                      <span className="text-[10px] text-slate-400 mt-0.5">or drag one here from your computer</span>
                    </div>
                  )}
                </div>

                {/* Export Summary Checklist */}
                <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl space-y-2">
                  <span className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider block">
                    Export Checklist
                  </span>
                  <div className="space-y-1.5 text-xs">
                    <div className="flex items-center justify-between text-slate-600">
                      <span>PDF Document:</span>
                      <span className="font-semibold text-slate-800">
                        {file ? 'Loaded' : 'None'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-slate-600">
                      <span>Tables Placed:</span>
                      <span className="font-semibold text-slate-800">
                        {placedTables.length || 'None'}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-slate-600">
                      <span>Signatures:</span>
                      <span className="font-semibold text-slate-800">
                        {signatures.length}
                      </span>
                    </div>
                  </div>

                  <button
                    onClick={() => handleDownload()}
                    disabled={!fileData || !hasChanges}
                    className="w-full mt-2 py-2 px-3 bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-200 disabled:text-slate-400 text-white rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 shadow-xs"
                  >
                    <Download size={13} />
                    <span>Download Final PDF</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        </aside>

        {/* Main Canvas Viewport Area */}
        <section className="flex-1 bg-slate-100/60 p-4 sm:p-6 flex flex-col h-full overflow-hidden relative z-10">
          <PDFPreview
            fileData={fileData}
            pageSlots={pageSlots}
            onDocumentLoaded={handleDocumentLoaded}
            onInsertBlankPage={insertBlankPage}
            onRemoveBlankPage={removeBlankPage}
            tables={placedTables}
            canPlaceActiveTable={!!fileData && !activePlacement && placeByClick && activeStudioTab !== 'text'}
            activeTableId={activeTable.id}
            onPlaceActiveTable={(p) => setTablePlacement(activeTable.id, p)}
            onTablePlacementChange={setTablePlacement}
            onTableDataChange={handleTableDataChange}
            onDeleteTable={removeTable}
            onDuplicateTable={duplicateTable}
            onCopyTable={copyTable}
            onActivateTable={setActiveTableId}
            signatures={signatures}
            onSignatureUpdate={updateSignature}
            onSignatureRemove={removeSignature}
            textBoxes={textBoxes}
            textMode={!!fileData && activeStudioTab === 'text'}
            editingTextBoxId={editingTextBoxId}
            onAddTextBox={addTextBox}
            onEditTextBox={setEditingTextBoxId}
            onFinishTextEdit={finishTextEdit}
            onTextBoxChange={updateTextBox}
            onTextBoxRemove={removeTextBox}
            lineEdits={lineEdits}
            editingLineEditId={editingLineEditId}
            onStartLineEdit={startLineEdit}
            onEditLineEdit={setEditingLineEditId}
            onFinishLineEdit={finishLineEdit}
            onLineEditChange={updateLineEdit}
            onRestoreLine={restoreLine}
            onActivePageChange={setActivePageIndex}
            activePageIndex={activePageIndex}
            scale={scale}
            onScaleChange={setScale}
            onUploadClick={() => fileInputRef.current?.click()}
          />

          {/* Blank page added / removed, with Undo */}
          {pageNotice && (
            <div
              role="status"
              data-page-notice
              className="absolute bottom-10 left-1/2 -translate-x-1/2 z-40 flex items-center gap-3 bg-slate-900/95 text-white text-xs font-medium px-4 py-2 rounded-xl shadow-xl"
            >
              <span>{pageNotice.text}</span>
              {pageNotice.undo && (
                <button
                  type="button"
                  onClick={() => undoPageChange(pageNotice.undo!)}
                  className="font-semibold text-indigo-300 hover:text-white hover:underline underline-offset-2"
                >
                  Undo
                </button>
              )}
            </div>
          )}
        </section>

      </main>
    </div>
  );
};

export default PdfTablePlacer;
