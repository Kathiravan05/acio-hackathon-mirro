// Mirro board module: DOM bindings, constants, shared state, and toast helper
// M2 Board Controller — HiDPI HTML5 Canvas 2D renderer with viewport culling,
// 7 object types (sticky, rect, ellipse, halfcircle, text, connector, frame),
// select / multi-select (click, Shift+click, drag-box), move, resize, rotate,
// fill & text coloring (swatches + custom picker), font family/size, inline edit,
// infinite pan/zoom, and 50-step per-user Undo/Redo (single & batch).
const boardId = decodeURIComponent(window.location.pathname.split('/').filter(Boolean).pop() || '');

const boardTitleInput = document.getElementById('boardTitleInput');
const roleBadgeEl = document.getElementById('roleBadge');
const syncStatusBadge = document.getElementById('syncStatusBadge');
const presenceStack = document.getElementById('presenceStack');
const bgControlWrap = document.getElementById('bgControlWrap');
const bgMenuBtn = document.getElementById('bgMenuBtn');
const bgSwatchPreview = document.getElementById('bgSwatchPreview');
const bgPopover = document.getElementById('bgPopover');
const bgPalette = document.getElementById('bgPalette');
const bgColorPicker = document.getElementById('bgColorPicker');
const viewportEl = document.getElementById('viewport');
const canvas = document.getElementById('boardCanvas');
let ctx = canvas.getContext('2d');
const toolRail = document.getElementById('toolRail');
const selectionBar = document.getElementById('selectionBar');
const selectionLabel = document.getElementById('selectionLabel');
const fillGroup = document.getElementById('fillGroup');
const fillGroupTag = document.getElementById('fillGroupTag');
const colorPalette = document.getElementById('colorPalette');
const fillColorPicker = document.getElementById('fillColorPicker');
const clearTextBgBtn = document.getElementById('clearTextBgBtn');
const textColorGroup = document.getElementById('textColorGroup');
const textColorPalette = document.getElementById('textColorPalette');
const textColorPicker = document.getElementById('textColorPicker');
const fontGroup = document.getElementById('fontGroup');
const fontFamilySelect = document.getElementById('fontFamilySelect');
const fontDecBtn = document.getElementById('fontDecBtn');
const fontSizeSelect = document.getElementById('fontSizeSelect');
const fontIncBtn = document.getElementById('fontIncBtn');
const boldBtn = document.getElementById('boldBtn');
const italicBtn = document.getElementById('italicBtn');
const alignGroup = document.getElementById('alignGroup');
const alignLeftBtn = document.getElementById('alignLeftBtn');
const alignCenterBtn = document.getElementById('alignCenterBtn');
const alignRightBtn = document.getElementById('alignRightBtn');
const valignTopBtn = document.getElementById('valignTopBtn');
const valignMiddleBtn = document.getElementById('valignMiddleBtn');
const valignBottomBtn = document.getElementById('valignBottomBtn');
const transformGroup = document.getElementById('transformGroup');
const rotateStepBtn = document.getElementById('rotateStepBtn');
const rotateResetBtn = document.getElementById('rotateResetBtn');
const flipXBtn = document.getElementById('flipXBtn');
const flipYBtn = document.getElementById('flipYBtn');
const bringFrontBtn = document.getElementById('bringFrontBtn');
const bringForwardBtn = document.getElementById('bringForwardBtn');
const sendBackwardBtn = document.getElementById('sendBackwardBtn');
const sendBackBtn = document.getElementById('sendBackBtn');
const commentSelectedBtn = document.getElementById('commentSelectedBtn');
const editSelectedBtn = document.getElementById('editSelectedBtn');
const deleteSelectedBtn = document.getElementById('deleteSelectedBtn');
const closeSelectionBtn = document.getElementById('closeSelectionBtn');
const inlineEditor = document.getElementById('inlineEditor');
const canvasHint = document.getElementById('canvasHint');
const layersBtn = document.getElementById('layersBtn');
const layersHiddenBadge = document.getElementById('layersHiddenBadge');
const layersPanel = document.getElementById('layersPanel');
const layersCloseBtn = document.getElementById('layersCloseBtn');
const layersList = document.getElementById('layersList');
const stackPopover = document.getElementById('stackPopover');
const stackPopoverTitle = document.getElementById('stackPopoverTitle');
const stackPopoverCloseBtn = document.getElementById('stackPopoverCloseBtn');
const stackPopoverList = document.getElementById('stackPopoverList');
const undoBtn = document.getElementById('undoBtn');
const redoBtn = document.getElementById('redoBtn');
const activityBtn = document.getElementById('activityBtn');
const historyBtn = document.getElementById('historyBtn');
const aiBtn = document.getElementById('aiBtn');
const aiActiveDot = document.getElementById('aiActiveDot');
const commentsBtn = document.getElementById('commentsBtn');
const commentsCountBadge = document.getElementById('commentsCountBadge');
const notifBtn = document.getElementById('notifBtn');
const notifBadge = document.getElementById('notifBadge');
const notifPopover = document.getElementById('notifPopover');
const shareBtn = document.getElementById('shareBtn');
const logoutBtn = document.getElementById('logoutBtn');
const zoomOutBtn = document.getElementById('zoomOutBtn');
const zoomResetBtn = document.getElementById('zoomResetBtn');
const zoomInBtn = document.getElementById('zoomInBtn');
const zoomFitBtn = document.getElementById('zoomFitBtn');
const toastEl = document.getElementById('toast');

const MIN_ZOOM = 0.2;
const MAX_ZOOM = 3;
const FILL_COLORS = [
  '#FEF08A', '#BBF7D0', '#BFDBFE', '#FED7AA',
  '#FBCFE8', '#DDD6FE', '#99F6E4', '#FECACA',
  '#D9F99D', '#BAE6FD', '#E2E8F0', '#FFFFFF',
];
const BOARD_BG_COLORS = [
  '#F8FAFC', '#FFFFFF', '#FEF9C3', '#ECFDF5',
  '#EFF6FF', '#FDF2F8', '#F5F3FF', '#1E293B',
];
const TEXT_COLORS = ['#0F172A', '#FFFFFF', '#DC2626', '#2563EB', '#16A34A', '#7C3AED'];
const STROKE_COLORS = {
  '#FEF08A': '#CA8A04',
  '#BBF7D0': '#16A34A',
  '#BFDBFE': '#2563EB',
  '#FED7AA': '#EA580C',
  '#FBCFE8': '#DB2777',
  '#DDD6FE': '#7C3AED',
  '#99F6E4': '#0D9488',
  '#FECACA': '#DC2626',
  '#D9F99D': '#65A30D',
  '#BAE6FD': '#0284C7',
  '#E2E8F0': '#64748B',
  '#FFFFFF': '#94A3B8',
  '#0F172A': '#0F172A',
  '#334155': '#334155',
};
const FONT_STACKS = {
  sans: '-apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Times New Roman", Times, serif',
  mono: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace',
  rounded: '"Trebuchet MS", "Segoe UI", Arial, sans-serif',
  hand: '"Comic Sans MS", "Bradley Hand", "Segoe Print", cursive',
};
const TYPE_LABELS = {
  sticky: 'Sticky note',
  rect: 'Rectangle',
  ellipse: 'Ellipse',
  halfcircle: 'Half circle',
  text: 'Text',
  connector: 'Connector',
  frame: 'Frame',
};
const DEFAULT_STYLE = {
  sticky: { w: 220, h: 180, color: '#FEF08A', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: false, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
  rect: { w: 220, h: 140, color: '#BFDBFE', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: true, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
  ellipse: { w: 190, h: 140, color: '#BBF7D0', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: true, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
  halfcircle: { w: 200, h: 120, color: '#DDD6FE', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: true, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
  text: { w: 220, h: 48, color: '#0F172A', text: 'Text', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: true, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
  connector: { w: 180, h: 0, color: '#334155', text: '', textColor: '#0F172A', fontFamily: 'sans', fontSize: 0, isBold: false, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
  frame: { w: 520, h: 360, color: '#E2E8F0', text: 'Frame', textColor: '#475569', fontFamily: 'sans', fontSize: 0, isBold: true, isItalic: false, bgColor: '', flipX: false, flipY: false, textAlign: '', textVAlign: '', zIndex: 0, rotation: 0 },
};
const TOOL_HINTS = {
  select: 'Click or drag to select · Drag top handle to rotate (Shift = 15° snap) · Double-click to edit',
  hand: 'Drag canvas to pan · Ctrl+Wheel to zoom',
  sticky: 'Click on the canvas to place a sticky note',
  rect: 'Click or drag on the canvas to draw a rectangle',
  ellipse: 'Click or drag on the canvas to draw an ellipse',
  halfcircle: 'Click or drag on the canvas to draw a half circle',
  text: 'Click on the canvas to add a text block',
  connector: 'Drag from start point to end point to draw an arrow',
  frame: 'Click or drag on the canvas to create a frame',
};

let canEdit = false;
let canComment = false;
let isOwner = false;
let currentBoardName = '';
let boardBgColor = '#F8FAFC';
let objects = [];
let selectedIds = new Set();
let hoveredLayerId = null;
let hoveredBadgeCovererId = null;
let hiddenBadgeHits = [];
let commentBadgeHits = [];
let commentFocusObjectId = null;
let commentFocusPin = null;
let commentHoverObjectId = null;
let commentHoverPin = null;
let stackPopoverState = null;
let activeTool = 'select';
let spaceHeld = false;
let editingId = null;
let toastTimer = null;
let rafPending = false;
let dpr = Math.min(2, window.devicePixelRatio || 1);

// Camera transform (screen = world * zoom + pan)
let panX = 0;
let panY = 0;
let zoom = 1;

// Active pointer interaction
// Modes: null | 'pan' | 'marquee' | 'move' | 'resize' | 'rotate' | 'conn-start' | 'conn-end' | 'create'
let dragState = null;

function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2600);
}

