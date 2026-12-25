// Mirro board module: coordinate transforms, bounds, sizing, colors, and text alignment defaults
function clampZoom(z) {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
}

function normalizeRotation(deg) {
  const n = Number(deg);
  if (!Number.isFinite(n)) return 0;
  return ((Math.round(n) % 360) + 360) % 360;
}

function normalizeHex(hex, fallback = '#0F172A') {
  const raw = String(hex || '').trim();
  if (/^#[0-9a-fA-F]{6}$/.test(raw)) return raw.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(raw)) {
    return `#${raw[1]}${raw[1]}${raw[2]}${raw[2]}${raw[3]}${raw[3]}`.toUpperCase();
  }
  return fallback;
}

function darkenHex(hex, amount = 0.28) {
  const h = normalizeHex(hex, '#64748B').slice(1);
  const r = Math.max(0, Math.round(parseInt(h.slice(0, 2), 16) * (1 - amount)));
  const g = Math.max(0, Math.round(parseInt(h.slice(2, 4), 16) * (1 - amount)));
  const b = Math.max(0, Math.round(parseInt(h.slice(4, 6), 16) * (1 - amount)));
  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

function getFontStack(fontFamily) {
  return FONT_STACKS[String(fontFamily || 'sans').toLowerCase()] || FONT_STACKS.sans;
}

function getEffectiveFontSize(obj) {
  const custom = Number(obj?.fontSize || 0);
  if (custom >= 10 && custom <= 96) return custom;
  if (obj?.type === 'text') return 18;
  if (obj?.type === 'frame') return 13;
  return 14;
}

function getEffectiveTextColor(obj) {
  if (obj?.textColor) return obj.textColor;
  if (obj?.type === 'frame') return '#475569';
  if (obj?.type === 'text') return obj.color && obj.color !== '#FEF08A' ? obj.color : '#0F172A';
  return '#0F172A';
}

function isDarkColor(hex) {
  const h = normalizeHex(hex, '#0F172A').slice(1);
  const r = parseInt(h.slice(0, 2), 16);
  const g = parseInt(h.slice(2, 4), 16);
  const b = parseInt(h.slice(4, 6), 16);
  return (r * 299 + g * 587 + b * 114) / 1000 < 150;
}

function screenToWorld(sx, sy) {
  const rect = viewportEl.getBoundingClientRect();
  return {
    x: (sx - rect.left - panX) / zoom,
    y: (sy - rect.top - panY) / zoom,
  };
}

function worldToScreen(wx, wy) {
  return {
    x: wx * zoom + panX,
    y: wy * zoom + panY,
  };
}

function worldToLocal(wx, wy, obj) {
  const rot = obj.type === 'connector' ? 0 : normalizeRotation(obj.rotation);
  if (rot === 0) return { x: wx, y: wy };
  const cx = obj.x + obj.w / 2;
  const cy = obj.y + obj.h / 2;
  const rad = (-rot * Math.PI) / 180;
  const dx = wx - cx;
  const dy = wy - cy;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
  };
}

function localToWorld(lx, ly, obj) {
  const rot = obj.type === 'connector' ? 0 : normalizeRotation(obj.rotation);
  if (rot === 0) return { x: lx, y: ly };
  const cx = obj.x + obj.w / 2;
  const cy = obj.y + obj.h / 2;
  const rad = (rot * Math.PI) / 180;
  const dx = lx - cx;
  const dy = ly - cy;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    x: cx + dx * cos - dy * sin,
    y: cy + dx * sin + dy * cos,
  };
}

function getBounds(obj) {
  const x = Number(obj.x || 0);
  const y = Number(obj.y || 0);
  const w = Number(obj.w || 0);
  const h = Number(obj.h || 0);
  const rot = obj.type === 'connector' ? 0 : normalizeRotation(obj.rotation);
  if (rot === 0) {
    return {
      minX: Math.min(x, x + w),
      minY: Math.min(y, y + h),
      maxX: Math.max(x, x + w),
      maxY: Math.max(y, y + h),
    };
  }
  const cx = x + w / 2;
  const cy = y + h / 2;
  const rad = (rot * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const hw = w / 2;
  const hh = h / 2;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [lx, ly] of [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]) {
    const wx = cx + lx * cos - ly * sin;
    const wy = cy + lx * sin + ly * cos;
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
  }
  return { minX, minY, maxX, maxY };
}

function normalizeSize(type, w, h) {
  if (type === 'connector') {
    const rw = Math.round(w);
    const rh = Math.round(h);
    return { w: rw === 0 && rh === 0 ? 180 : rw, h: rh };
  }
  const minW = type === 'text' ? 40 : type === 'frame' ? 120 : 60;
  const minH = type === 'text' ? 28 : type === 'frame' ? 80 : 40;
  return {
    w: Math.min(4000, Math.max(minW, Math.round(w))),
    h: Math.min(4000, Math.max(minH, Math.round(h))),
  };
}

function findObj(id) {
  return objects.find((o) => o.id === id) || null;
}

function getStrokeFor(color) {
  const key = normalizeHex(color, '#64748B');
  return STROKE_COLORS[key] || darkenHex(key, 0.28);
}

function getRotateHandleOffset(obj) {
  return (obj.type === 'frame' ? 40 : 28) / zoom;
}


function getEffectiveTextAlign(obj) {
  const val = String(obj?.textAlign || '').toLowerCase();
  if (val === 'left' || val === 'center' || val === 'right') return val;
  if (obj?.type === 'rect' || obj?.type === 'ellipse' || obj?.type === 'halfcircle') return 'center';
  return 'left';
}

function getEffectiveTextVAlign(obj) {
  const val = String(obj?.textVAlign || '').toLowerCase();
  if (val === 'top' || val === 'middle' || val === 'bottom') return val;
  if (obj?.type === 'rect' || obj?.type === 'ellipse' || obj?.type === 'halfcircle') return 'middle';
  return 'top';
}


function distToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}


function isPointInFrameLocal(px, py, frame) {
  const lp = worldToLocal(px, py, frame);
  return lp.x >= frame.x && lp.x <= frame.x + frame.w && lp.y >= frame.y && lp.y <= frame.y + frame.h;
}

