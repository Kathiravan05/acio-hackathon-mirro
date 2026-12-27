// Mirro board module: client-side G1 export to PNG, SVG, and PDF.
// Reuses the live Canvas 2D drawObject() pipeline for lossless PNG and PDF output,
// and generates standalone XML-escaped vector SVG directly from board objects.

const EXPORT_PADDING = 48;
const EXPORT_FRAME_TITLE_HEADROOM = 28;
const EXPORT_MAX_SIDE_PX = 8192;
const EXPORT_MAX_PIXELS = 32000000;
const EXPORT_MAX_PDF_SIDE_PT = 842; // A4 long edge in PDF points

/**
 * Builds a filesystem-safe download filename slug from the board title.
 *
 * @param {string} name
 * @param {'png'|'svg'|'pdf'} ext
 * @returns {string}
 */
function buildExportFilename(name, ext) {
  const base = String(name || 'mirro-board')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return `${base || 'mirro-board'}.${ext}`;
}

/**
 * Escapes text for safe inclusion inside XML/SVG attributes and text nodes.
 *
 * @param {unknown} value
 * @returns {string}
 */
function escapeExportXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Triggers a browser file download using a temporary object URL (iframe-safe).
 *
 * @param {Blob} blob
 * @param {string} filename
 */
function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

/**
 * Splits board objects into the exact paint order used by the live renderer:
 * frames first, then shapes/stickies/text, then connectors on top.
 *
 * @param {Array<object>} sourceObjects
 * @returns {Array<object>}
 */
function getExportOrderedObjects(sourceObjects) {
  const frames = [];
  const shapes = [];
  const connectors = [];
  for (const obj of sourceObjects) {
    if (obj.type === 'frame') frames.push(obj);
    else if (obj.type === 'connector') connectors.push(obj);
    else shapes.push(obj);
  }
  return [...frames, ...shapes, ...connectors];
}

/**
 * Computes the padded world-space bounding box covering all objects,
 * including rotated bounds, signed connector vectors, and frame title labels.
 *
 * @param {Array<object>} sourceObjects
 * @returns {{ minX: number, minY: number, width: number, height: number } | null}
 */
function computeExportBounds(sourceObjects) {
  if (!Array.isArray(sourceObjects) || sourceObjects.length === 0) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const obj of sourceObjects) {
    const b = getBounds(obj);
    let topPad = 0;
    if (obj.type === 'frame') topPad = EXPORT_FRAME_TITLE_HEADROOM;
    if (obj.type === 'connector') {
      minX = Math.min(minX, b.minX - 14);
      minY = Math.min(minY, b.minY - 14);
      maxX = Math.max(maxX, b.maxX + 14);
      maxY = Math.max(maxY, b.maxY + 14);
    } else {
      minX = Math.min(minX, b.minX);
      minY = Math.min(minY, b.minY - topPad);
      maxX = Math.max(maxX, b.maxX);
      maxY = Math.max(maxY, b.maxY);
    }
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  const x = Math.floor(minX - EXPORT_PADDING);
  const y = Math.floor(minY - EXPORT_PADDING);
  const width = Math.max(120, Math.ceil(maxX - minX + EXPORT_PADDING * 2));
  const height = Math.max(120, Math.ceil(maxY - minY + EXPORT_PADDING * 2));
  return { minX: x, minY: y, width, height };
}

/**
 * Renders the full board content onto an offscreen HiDPI canvas safely clamped
 * to browser memory limits so large 2,000-object boards export cleanly.
 *
 * @param {object} [options]
 * @param {number} [options.preferredScale=2]
 * @returns {{ canvas: HTMLCanvasElement, bounds: object, scale: number } | null}
 */
function renderBoardToExportCanvas({ preferredScale = 2 } = {}) {
  const bounds = computeExportBounds(objects);
  if (!bounds) return null;

  let scale = preferredScale;
  const maxDimScale = EXPORT_MAX_SIDE_PX / Math.max(bounds.width, bounds.height);
  const maxAreaScale = Math.sqrt(EXPORT_MAX_PIXELS / (bounds.width * bounds.height));
  scale = Math.max(0.25, Math.min(scale, maxDimScale, maxAreaScale));

  const outW = Math.max(1, Math.round(bounds.width * scale));
  const outH = Math.max(1, Math.round(bounds.height * scale));
  const offscreen = document.createElement('canvas');
  offscreen.width = outW;
  offscreen.height = outH;
  const offCtx = offscreen.getContext('2d');
  if (!offCtx) {
    throw new Error('Could not initialize offscreen canvas for export.');
  }

  offCtx.fillStyle = normalizeHex(boardBgColor, '#F8FAFC');
  offCtx.fillRect(0, 0, outW, outH);
  offCtx.save();
  offCtx.scale(scale, scale);
  offCtx.translate(-bounds.minX, -bounds.minY);

  const prevCtx = ctx;
  const prevEditingId = editingId;
  ctx = offCtx;
  editingId = null;
  try {
    const ordered = getExportOrderedObjects(objects);
    const exportOpts = { fast: false, zoom: 1, isExport: true };
    for (const obj of ordered) {
      drawObject(obj, exportOpts);
    }
  } finally {
    ctx = prevCtx;
    editingId = prevEditingId;
    offCtx.restore();
  }

  return { canvas: offscreen, bounds, scale };
}

/**
 * Wraps text into lines using an offscreen Canvas 2D context for accurate SVG layout.
 */
function wrapTextForSvg(measureCtx, text, maxW, fontSize, fontFamily, isBold, isItalic) {
  const raw = String(text || '');
  if (!raw || maxW <= 8) return [];
  measureCtx.font = buildCanvasFont(fontSize, fontFamily, isBold, isItalic);
  const lines = [];
  for (const para of raw.split('\n')) {
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (measureCtx.measureText(candidate).width > maxW && current) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    lines.push(current);
  }
  return lines;
}

/**
 * Builds an SVG <text> block clipped to its box with horizontal/vertical alignment.
 */
function buildSvgTextElement(measureCtx, clipId, text, x, y, maxW, maxH, style) {
  const {
    fontSize = 14,
    color = '#0F172A',
    align = 'left',
    valign = 'top',
    bold = false,
    italic = false,
    fontFamily = 'sans',
  } = style;
  const lines = wrapTextForSvg(measureCtx, text, maxW, fontSize, fontFamily, bold, italic);
  if (lines.length === 0) return { defs: '', markup: '' };

  const lineHeight = fontSize * 1.4;
  const totalH = lines.length * lineHeight;
  let startY = y;
  if (valign === 'middle' && totalH < maxH) startY = y + (maxH - totalH) / 2;
  else if (valign === 'bottom' && totalH < maxH) startY = y + (maxH - totalH);

  const drawX = align === 'center' ? x + maxW / 2 : align === 'right' ? x + maxW : x;
  const textAnchor = align === 'center' ? 'middle' : align === 'right' ? 'end' : 'start';
  const fontStack = escapeExportXml(getFontStack(fontFamily));
  const weight = bold ? '700' : '400';
  const fontStyle = italic ? 'italic' : 'normal';

  const tspans = [];
  for (let i = 0; i < lines.length; i += 1) {
    const ly = startY + i * lineHeight;
    if (ly > y + maxH) break;
    tspans.push(
      `<tspan x="${drawX.toFixed(1)}" y="${(ly + fontSize * 0.92).toFixed(1)}">${escapeExportXml(lines[i] || ' ')}</tspan>`,
    );
  }
  if (tspans.length === 0) return { defs: '', markup: '' };

  const defs = `<clipPath id="${clipId}"><rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(1, maxW).toFixed(1)}" height="${Math.max(1, maxH).toFixed(1)}"/></clipPath>`;
  const markup = `<text clip-path="url(#${clipId})" font-family="${fontStack}" font-size="${fontSize}" font-weight="${weight}" font-style="${fontStyle}" fill="${escapeExportXml(color)}" text-anchor="${textAnchor}">${tspans.join('')}</text>`;
  return { defs, markup };
}

/**
 * Generates a standalone vector SVG string representing the current board.
 *
 * @returns {string | null}
 */
function buildBoardSvgMarkup() {
  const bounds = computeExportBounds(objects);
  if (!bounds) return null;

  const measureCanvas = document.createElement('canvas');
  const measureCtx = measureCanvas.getContext('2d');
  const defs = [
    '<filter id="stickyShadow" x="-10%" y="-10%" width="124%" height="128%"><feDropShadow dx="0" dy="3" stdDeviation="4" flood-color="#0F172A" flood-opacity="0.14"/></filter>',
  ];
  const body = [];
  const bg = normalizeHex(boardBgColor, '#F8FAFC');
  body.push(`<rect x="${bounds.minX}" y="${bounds.minY}" width="${bounds.width}" height="${bounds.height}" fill="${escapeExportXml(bg)}"/>`);

  const ordered = getExportOrderedObjects(objects);
  let clipCounter = 0;

  for (const obj of ordered) {
    const x = Number(obj.x || 0);
    const y = Number(obj.y || 0);
    const w = Number(obj.w || 0);
    const h = Number(obj.h || 0);
    const type = obj.type;
    const color = obj.color || '#FEF08A';
    const textColor = getEffectiveTextColor(obj);
    const fontFamily = obj.fontFamily || 'sans';
    const fontSize = getEffectiveFontSize(obj);
    const isBold = Boolean(obj.isBold);
    const isItalic = Boolean(obj.isItalic);
    const flipX = Boolean(obj.flipX);
    const flipY = Boolean(obj.flipY);
    const bgColor = obj.bgColor || '';

    if (type === 'connector') {
      const x2 = x + w;
      const y2 = y + h;
      const angle = Math.atan2(y2 - y, x2 - x);
      const headLen = 12;
      const stroke = escapeExportXml(color && color !== '#FEF08A' ? getStrokeFor(color) : '#334155');
      const p1x = (x2 - headLen * Math.cos(angle - Math.PI / 6)).toFixed(1);
      const p1y = (y2 - headLen * Math.sin(angle - Math.PI / 6)).toFixed(1);
      const p2x = (x2 - headLen * Math.cos(angle + Math.PI / 6)).toFixed(1);
      const p2y = (y2 - headLen * Math.sin(angle + Math.PI / 6)).toFixed(1);
      body.push(
        `<g><line x1="${x.toFixed(1)}" y1="${y.toFixed(1)}" x2="${x2.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${stroke}" stroke-width="2.5" stroke-linecap="round"/><polygon points="${x2.toFixed(1)},${y2.toFixed(1)} ${p1x},${p1y} ${p2x},${p2y}" fill="${stroke}"/></g>`,
      );
      continue;
    }

    const rot = normalizeRotation(obj.rotation);
    const cx = x + w / 2;
    const cy = y + h / 2;
    const transforms = [];
    if (rot !== 0 || flipX || flipY) {
      transforms.push(`translate(${cx.toFixed(1)} ${cy.toFixed(1)})`);
      if (rot !== 0) transforms.push(`rotate(${rot})`);
      if (flipX || flipY) transforms.push(`scale(${flipX ? -1 : 1} ${flipY ? -1 : 1})`);
      transforms.push(`translate(${(-cx).toFixed(1)} ${(-cy).toFixed(1)})`);
    }
    const openG = transforms.length ? `<g transform="${transforms.join(' ')}">` : '<g>';
    const parts = [];

    if (type === 'frame') {
      const fill = normalizeHex(color) !== '#E2E8F0'
        ? `${escapeExportXml(normalizeHex(color))}33`
        : 'rgba(241, 245, 249, 0.55)';
      const stroke = escapeExportXml(getStrokeFor(color));
      parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" ry="10" fill="${fill}" stroke="${stroke}" stroke-width="1.5" stroke-dasharray="7 5"/>`);
      parts.push(
        `<text x="${(x + 6).toFixed(1)}" y="${(y - 6).toFixed(1)}" font-family="${escapeExportXml(getFontStack(fontFamily))}" font-size="${fontSize}" font-weight="${isBold ? '700' : '400'}" font-style="${isItalic ? 'italic' : 'normal'}" fill="${escapeExportXml(textColor)}">${escapeExportXml(obj.text || 'Frame')}</text>`,
      );
    } else if (type === 'sticky') {
      parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" ry="8" fill="${escapeExportXml(color)}" stroke="rgba(15,23,42,0.12)" stroke-width="1" filter="url(#stickyShadow)"/>`);
      const t = buildSvgTextElement(measureCtx, `clip-${clipCounter++}`, obj.text || '', x + 14, y + 14, w - 28, h - 28, {
        fontSize, color: textColor, align: getEffectiveTextAlign(obj), valign: getEffectiveTextVAlign(obj), bold: isBold, italic: isItalic, fontFamily,
      });
      if (t.defs) defs.push(t.defs);
      if (t.markup) parts.push(t.markup);
    } else if (type === 'rect') {
      parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" ry="8" fill="${escapeExportXml(color || '#BFDBFE')}" stroke="${escapeExportXml(getStrokeFor(color))}" stroke-width="2"/>`);
      const t = buildSvgTextElement(measureCtx, `clip-${clipCounter++}`, obj.text || '', x + 12, y + 12, w - 24, h - 24, {
        fontSize, color: textColor, align: getEffectiveTextAlign(obj), valign: getEffectiveTextVAlign(obj), bold: isBold, italic: isItalic, fontFamily,
      });
      if (t.defs) defs.push(t.defs);
      if (t.markup) parts.push(t.markup);
    } else if (type === 'ellipse') {
      parts.push(`<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${Math.max(1, w / 2).toFixed(1)}" ry="${Math.max(1, h / 2).toFixed(1)}" fill="${escapeExportXml(color || '#BBF7D0')}" stroke="${escapeExportXml(getStrokeFor(color))}" stroke-width="2"/>`);
      const t = buildSvgTextElement(measureCtx, `clip-${clipCounter++}`, obj.text || '', x + w * 0.16, y + h * 0.16, w * 0.68, h * 0.68, {
        fontSize, color: textColor, align: getEffectiveTextAlign(obj), valign: getEffectiveTextVAlign(obj), bold: isBold, italic: isItalic, fontFamily,
      });
      if (t.defs) defs.push(t.defs);
      if (t.markup) parts.push(t.markup);
    } else if (type === 'halfcircle') {
      const rx = Math.max(1, w / 2).toFixed(1);
      const ry = Math.max(1, h).toFixed(1);
      const d = `M ${x.toFixed(1)} ${(y + h).toFixed(1)} A ${rx} ${ry} 0 0 1 ${(x + w).toFixed(1)} ${(y + h).toFixed(1)} Z`;
      parts.push(`<path d="${d}" fill="${escapeExportXml(color || '#DDD6FE')}" stroke="${escapeExportXml(getStrokeFor(color))}" stroke-width="2"/>`);
      const t = buildSvgTextElement(measureCtx, `clip-${clipCounter++}`, obj.text || '', x + w * 0.16, y + h * 0.34, w * 0.68, h * 0.58, {
        fontSize, color: textColor, align: getEffectiveTextAlign(obj), valign: getEffectiveTextVAlign(obj), bold: isBold, italic: isItalic, fontFamily,
      });
      if (t.defs) defs.push(t.defs);
      if (t.markup) parts.push(t.markup);
    } else if (type === 'text') {
      if (bgColor) {
        parts.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="8" ry="8" fill="${escapeExportXml(bgColor)}"/>`);
      }
      const t = buildSvgTextElement(measureCtx, `clip-${clipCounter++}`, obj.text || 'Text', x + 8, y + 6, w - 16, h - 12, {
        fontSize, color: textColor, align: getEffectiveTextAlign(obj), valign: getEffectiveTextVAlign(obj), bold: isBold, italic: isItalic, fontFamily,
      });
      if (t.defs) defs.push(t.defs);
      if (t.markup) parts.push(t.markup);
    }

    body.push(`${openG}${parts.join('')}</g>`);
  }

  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${bounds.width}" height="${bounds.height}" viewBox="${bounds.minX} ${bounds.minY} ${bounds.width} ${bounds.height}"><defs>${defs.join('')}</defs>${body.join('')}</svg>`;
}

/**
 * Encodes a single JPEG image into a valid binary PDF 1.4 document with zero external dependencies.
 *
 * @param {Uint8Array} jpegBytes
 * @param {number} imgW
 * @param {number} imgH
 * @returns {Uint8Array}
 */
function buildSingleImagePdfBytes(jpegBytes, imgW, imgH) {
  const aspect = imgW / Math.max(1, imgH);
  const pageW = aspect >= 1 ? EXPORT_MAX_PDF_SIDE_PT : Number((EXPORT_MAX_PDF_SIDE_PT * aspect).toFixed(2));
  const pageH = aspect >= 1 ? Number((EXPORT_MAX_PDF_SIDE_PT / aspect).toFixed(2)) : EXPORT_MAX_PDF_SIDE_PT;

  const encoder = new TextEncoder();
  const chunks = [];
  let cursor = 0;
  const offsets = [0];

  function pushBytes(bytes) {
    chunks.push(bytes);
    cursor += bytes.length;
  }

  function pushAscii(str) {
    pushBytes(encoder.encode(str));
  }

  function beginObj(num) {
    offsets[num] = cursor;
    pushAscii(`${num} 0 obj\n`);
  }

  function endObj() {
    pushAscii('\nendobj\n');
  }

  pushAscii('%PDF-1.4\n');
  pushBytes(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]));

  // 1. Catalog
  beginObj(1);
  pushAscii('<< /Type /Catalog /Pages 2 0 R >>');
  endObj();

  // 2. Pages
  beginObj(2);
  pushAscii('<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
  endObj();

  // 3. Page
  beginObj(3);
  pushAscii(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`,
  );
  endObj();

  // 4. Image XObject (DCTDecode JPEG)
  beginObj(4);
  pushAscii(
    `<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`,
  );
  pushBytes(jpegBytes);
  pushAscii('\nendstream');
  endObj();

  // 5. Drawing content stream
  const contentStream = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`;
  beginObj(5);
  pushAscii(`<< /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream`);
  endObj();

  // Cross-reference table
  const xrefPos = cursor;
  pushAscii(`xref\n0 6\n0000000000 65535 f \n`);
  for (let i = 1; i <= 5; i += 1) {
    pushAscii(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  }
  pushAscii(`trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF`);

  const output = new Uint8Array(cursor);
  let writePos = 0;
  for (const chunk of chunks) {
    output.set(chunk, writePos);
    writePos += chunk.length;
  }
  return output;
}

/**
 * Exports the entire board as a high-resolution PNG image.
 */
function exportBoardAsPng() {
  if (typeof closeInlineEditor === 'function' && editingId) closeInlineEditor(true);
  const rendered = renderBoardToExportCanvas({ preferredScale: 2 });
  if (!rendered) {
    showToast('Nothing on the board to export yet.');
    return;
  }
  const filename = buildExportFilename(currentBoardName, 'png');
  rendered.canvas.toBlob((blob) => {
    if (!blob) {
      showToast('Could not generate PNG image.');
      return;
    }
    triggerBlobDownload(blob, filename);
    showToast(`Exported ${filename}`);
  }, 'image/png');
}

/**
 * Exports the entire board as a scalable vector SVG graphic.
 */
function exportBoardAsSvg() {
  if (typeof closeInlineEditor === 'function' && editingId) closeInlineEditor(true);
  const svg = buildBoardSvgMarkup();
  if (!svg) {
    showToast('Nothing on the board to export yet.');
    return;
  }
  const filename = buildExportFilename(currentBoardName, 'svg');
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  triggerBlobDownload(blob, filename);
  showToast(`Exported ${filename}`);
}

/**
 * Exports the entire board as a downloadable single-page PDF document.
 */
function exportBoardAsPdf() {
  if (typeof closeInlineEditor === 'function' && editingId) closeInlineEditor(true);
  const rendered = renderBoardToExportCanvas({ preferredScale: 2 });
  if (!rendered) {
    showToast('Nothing on the board to export yet.');
    return;
  }
  const dataUrl = rendered.canvas.toDataURL('image/jpeg', 0.92);
  const base64 = dataUrl.split(',')[1] || '';
  const binaryStr = atob(base64);
  const jpegBytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i += 1) {
    jpegBytes[i] = binaryStr.charCodeAt(i);
  }
  const pdfBytes = buildSingleImagePdfBytes(jpegBytes, rendered.canvas.width, rendered.canvas.height);
  const filename = buildExportFilename(currentBoardName, 'pdf');
  const blob = new Blob([pdfBytes], { type: 'application/pdf' });
  triggerBlobDownload(blob, filename);
  showToast(`Exported ${filename}`);
}
