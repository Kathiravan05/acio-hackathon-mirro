// Mirro board module: HiDPI Canvas 2D renderer, viewport culling, ghosts, badges, and zoom/pan
function scheduleRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    render();
  });
}

function resizeCanvas() {
  const rect = viewportEl.getBoundingClientRect();
  dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.floor(rect.width * dpr));
  canvas.height = Math.max(1, Math.floor(rect.height * dpr));
  canvas.style.width = `${rect.width}px`;
  canvas.style.height = `${rect.height}px`;
  scheduleRender();
}

function updateCursor() {
  if (dragState?.mode === 'pan') {
    canvas.style.cursor = 'grabbing';
    return;
  }
  if (hoveredBadgeCovererId && !dragState) {
    canvas.style.cursor = 'pointer';
    return;
  }
  if (spaceHeld || activeTool === 'hand' || !canEdit) {
    canvas.style.cursor = 'grab';
    return;
  }
  if (activeTool === 'select') {
    canvas.style.cursor = 'default';
    return;
  }
  canvas.style.cursor = 'crosshair';
}


function drawRoundedRect(x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + w - rad, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rad);
  ctx.lineTo(x + w, y + h - rad);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rad, y + h);
  ctx.lineTo(x + rad, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rad);
  ctx.lineTo(x, y + rad);
  ctx.quadraticCurveTo(x, y, x + rad, y);
  ctx.closePath();
}

function buildCanvasFont(fontSize, fontFamily, isBold, isItalic) {
  return `${isItalic ? 'italic ' : ''}${isBold ? '700 ' : '400 '}${fontSize}px ${getFontStack(fontFamily)}`;
}


function wrapAndDrawText(
  text,
  x,
  y,
  maxW,
  maxH,
  { fontSize = 14, color = '#0F172A', align = 'left', valign = 'top', bold = false, italic = false, fontFamily = 'sans' } = {},
) {
  const raw = String(text || '');
  if (!raw || maxW <= 8 || maxH <= 8) return;

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, maxW, maxH);
  ctx.clip();

  ctx.fillStyle = color;
  ctx.font = buildCanvasFont(fontSize, fontFamily, bold, italic);
  ctx.textAlign = align;
  ctx.textBaseline = 'top';

  const lineHeight = fontSize * 1.4;
  const lines = [];
  for (const para of raw.split('\n')) {
    const words = para.split(/\s+/);
    let current = '';
    for (const word of words) {
      const candidate = current ? `${current} ${word}` : word;
      if (ctx.measureText(candidate).width > maxW && current) {
        lines.push(current);
        current = word;
      } else {
        current = candidate;
      }
    }
    lines.push(current);
  }

  const totalH = lines.length * lineHeight;
  let startY = y;
  if (valign === 'middle' && totalH < maxH) {
    startY = y + (maxH - totalH) / 2;
  } else if (valign === 'bottom' && totalH < maxH) {
    startY = y + (maxH - totalH);
  }
  const drawX = align === 'center' ? x + maxW / 2 : align === 'right' ? x + maxW : x;

  for (let i = 0; i < lines.length; i += 1) {
    const ly = startY + i * lineHeight;
    if (ly > y + maxH) break;
    ctx.fillText(lines[i], drawX, ly);
  }
  ctx.restore();
}

function drawGrid(viewW, viewH) {
  const step = 28;
  if (step * zoom < 10) return; // Skip tiny dots when zoomed way out
  const left = -panX / zoom;
  const top = -panY / zoom;
  const right = left + viewW / zoom;
  const bottom = top + viewH / zoom;

  const startX = Math.floor(left / step) * step;
  const startY = Math.floor(top / step) * step;
  ctx.fillStyle = isDarkColor(boardBgColor) ? 'rgba(226, 232, 240, 0.22)' : '#cbd5e1';
  const r = Math.max(0.8, 1.1 / zoom);
  for (let gx = startX; gx <= right; gx += step) {
    for (let gy = startY; gy <= bottom; gy += step) {
      ctx.beginPath();
      ctx.arc(gx, gy, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
}

function drawHalfCirclePath(x, y, w, h) {
  ctx.beginPath();
  ctx.ellipse(x + w / 2, y + h, Math.max(1, w / 2), Math.max(1, h), 0, Math.PI, 0, false);
  ctx.closePath();
}

function drawObject(obj) {
  const { x, y, w, h, type, text, color } = obj;
  const rot = type === 'connector' ? 0 : normalizeRotation(obj.rotation);
  const textColor = getEffectiveTextColor(obj);
  const fontFamily = obj.fontFamily || 'sans';
  const fontSize = getEffectiveFontSize(obj);
  const isBold = Boolean(obj.isBold);
  const isItalic = Boolean(obj.isItalic);
  const flipX = Boolean(obj.flipX);
  const flipY = Boolean(obj.flipY);
  const bgColor = obj.bgColor || '';

  if (type === 'connector') {
    const x1 = x;
    const y1 = y;
    const x2 = x + w;
    const y2 = y + h;
    const angle = Math.atan2(y2 - y1, x2 - x1);
    const headLen = 12;

    ctx.save();
    ctx.strokeStyle = color && color !== '#FEF08A' ? getStrokeFor(color) : '#334155';
    ctx.fillStyle = ctx.strokeStyle;
    ctx.lineWidth = 2.5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x2, y2);
    ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
    ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
    ctx.closePath();
    ctx.fill();
    ctx.restore();
    return;
  }

  const cx = x + w / 2;
  const cy = y + h / 2;

  ctx.save();
  if (rot !== 0 || flipX || flipY) {
    ctx.translate(cx, cy);
    if (rot !== 0) ctx.rotate((rot * Math.PI) / 180);
    if (flipX || flipY) ctx.scale(flipX ? -1 : 1, flipY ? -1 : 1);
    ctx.translate(-cx, -cy);
  }

  if (editingId === obj.id && type !== 'frame') {
    ctx.fillStyle = type === 'text' ? (bgColor || 'rgba(255,255,255,0.2)') : (color || '#FEF08A');
    if (type === 'ellipse') {
      ctx.beginPath();
      ctx.ellipse(cx, cy, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
      ctx.fill();
    } else if (type === 'halfcircle') {
      drawHalfCirclePath(x, y, w, h);
      ctx.fill();
    } else {
      drawRoundedRect(x, y, w, h, 8);
      ctx.fill();
    }
    ctx.restore();
    return;
  }

  if (type === 'frame') {
    ctx.fillStyle = color && normalizeHex(color) !== '#E2E8F0'
      ? `${normalizeHex(color)}33`
      : 'rgba(241, 245, 249, 0.55)';
    ctx.strokeStyle = getStrokeFor(color);
    ctx.lineWidth = 1.5;
    ctx.setLineDash([7, 5]);
    drawRoundedRect(x, y, w, h, 10);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
    if (editingId !== obj.id) {
      ctx.fillStyle = textColor;
      ctx.font = buildCanvasFont(fontSize, fontFamily, isBold, isItalic);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'bottom';
      ctx.fillText(String(text || 'Frame'), x + 6, y - 6);
    }
    ctx.restore();
    return;
  }

  if (type === 'sticky') {
    ctx.save();
    ctx.shadowColor = 'rgba(15, 23, 42, 0.14)';
    ctx.shadowBlur = 10;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = color || '#FEF08A';
    drawRoundedRect(x, y, w, h, 8);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = 'rgba(15, 23, 42, 0.12)';
    ctx.lineWidth = 1;
    drawRoundedRect(x, y, w, h, 8);
    ctx.stroke();

    wrapAndDrawText(text || '', x + 14, y + 14, w - 28, h - 28, {
      fontSize,
      color: textColor,
      align: getEffectiveTextAlign(obj),
      valign: getEffectiveTextVAlign(obj),
      bold: isBold,
      italic: isItalic,
      fontFamily,
    });
    ctx.restore();
    return;
  }

  if (type === 'rect') {
    ctx.fillStyle = color || '#BFDBFE';
    ctx.strokeStyle = getStrokeFor(color);
    ctx.lineWidth = 2;
    drawRoundedRect(x, y, w, h, 8);
    ctx.fill();
    ctx.stroke();

    wrapAndDrawText(text || '', x + 12, y + 12, w - 24, h - 24, {
      fontSize,
      color: textColor,
      align: getEffectiveTextAlign(obj),
      valign: getEffectiveTextVAlign(obj),
      bold: isBold,
      italic: isItalic,
      fontFamily,
    });
    ctx.restore();
    return;
  }

  if (type === 'ellipse') {
    ctx.fillStyle = color || '#BBF7D0';
    ctx.strokeStyle = getStrokeFor(color);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(cx, cy, Math.max(1, w / 2), Math.max(1, h / 2), 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    wrapAndDrawText(text || '', x + w * 0.16, y + h * 0.16, w * 0.68, h * 0.68, {
      fontSize,
      color: textColor,
      align: getEffectiveTextAlign(obj),
      valign: getEffectiveTextVAlign(obj),
      bold: isBold,
      italic: isItalic,
      fontFamily,
    });
    ctx.restore();
    return;
  }

  if (type === 'halfcircle') {
    ctx.fillStyle = color || '#DDD6FE';
    ctx.strokeStyle = getStrokeFor(color);
    ctx.lineWidth = 2;
    drawHalfCirclePath(x, y, w, h);
    ctx.fill();
    ctx.stroke();

    wrapAndDrawText(text || '', x + w * 0.16, y + h * 0.34, w * 0.68, h * 0.58, {
      fontSize,
      color: textColor,
      align: getEffectiveTextAlign(obj),
      valign: getEffectiveTextVAlign(obj),
      bold: isBold,
      italic: isItalic,
      fontFamily,
    });
    ctx.restore();
    return;
  }

  if (type === 'text') {
    if (bgColor) {
      ctx.fillStyle = bgColor;
      drawRoundedRect(x, y, w, h, 8);
      ctx.fill();
    }
    wrapAndDrawText(text || 'Text', x + 8, y + 6, w - 16, h - 12, {
      fontSize,
      color: textColor,
      align: getEffectiveTextAlign(obj),
      valign: getEffectiveTextVAlign(obj),
      bold: isBold,
      italic: isItalic,
      fontFamily,
    });
  }
  ctx.restore();
}

function drawSelectionOverlay(sourceObjects) {
  if (selectedIds.size === 0) return;
  const handleR = 5 / zoom;
  const list = Array.isArray(sourceObjects) ? sourceObjects : objects;

  for (const obj of list) {
    if (!selectedIds.has(obj.id)) continue;
    ctx.save();
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 2 / zoom;

    if (obj.type === 'connector') {
      const x1 = obj.x;
      const y1 = obj.y;
      const x2 = obj.x + obj.w;
      const y2 = obj.y + obj.h;
      ctx.setLineDash([4 / zoom, 3 / zoom]);
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
      ctx.setLineDash([]);

      if (canEdit && selectedIds.size === 1) {
        for (const [hx, hy] of [[x1, y1], [x2, y2]]) {
          ctx.fillStyle = '#ffffff';
          ctx.beginPath();
          ctx.arc(hx, hy, handleR + 1 / zoom, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
    } else {
      const rot = normalizeRotation(obj.rotation);
      const cx = obj.x + obj.w / 2;
      const cy = obj.y + obj.h / 2;
      if (rot !== 0) {
        ctx.translate(cx, cy);
        ctx.rotate((rot * Math.PI) / 180);
        ctx.translate(-cx, -cy);
      }
      ctx.strokeRect(obj.x, obj.y, obj.w, obj.h);

      if (canEdit && selectedIds.size === 1) {
        // Resize handle (bottom-right)
        const hs = 9 / zoom;
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(obj.x + obj.w - hs / 2, obj.y + obj.h - hs / 2, hs, hs);
        ctx.strokeRect(obj.x + obj.w - hs / 2, obj.y + obj.h - hs / 2, hs, hs);

        // Rotate stem + handle (top-center)
        const rotOffset = getRotateHandleOffset(obj);
        const rhx = obj.x + obj.w / 2;
        const rhy = obj.y - rotOffset;
        ctx.beginPath();
        ctx.moveTo(rhx, obj.y);
        ctx.lineTo(rhx, rhy);
        ctx.stroke();

        ctx.fillStyle = dragState?.mode === 'rotate' ? '#2563eb' : '#ffffff';
        ctx.beginPath();
        ctx.arc(rhx, rhy, 6 / zoom, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        // Live rotation degree badge while dragging
        if (dragState?.mode === 'rotate' && dragState.obj?.id === obj.id) {
          ctx.restore();
          ctx.save();
          const badgePt = localToWorld(rhx, rhy - 18 / zoom, obj);
          const label = `${rot}°`;
          ctx.font = `600 ${11 / zoom}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
          const tw = ctx.measureText(label).width;
          const bw = tw + 12 / zoom;
          const bh = 20 / zoom;
          ctx.fillStyle = '#0f172a';
          drawRoundedRect(badgePt.x - bw / 2, badgePt.y - bh / 2, bw, bh, 5 / zoom);
          ctx.fill();
          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(label, badgePt.x, badgePt.y);
        }
      }
    }
    ctx.restore();
  }
}

function render() {
  const viewW = canvas.width / dpr;
  const viewH = canvas.height / dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, viewW, viewH);
  ctx.fillStyle = normalizeHex(boardBgColor, '#F8FAFC');
  ctx.fillRect(0, 0, viewW, viewH);

  ctx.save();
  ctx.translate(panX, panY);
  ctx.scale(zoom, zoom);

  drawGrid(viewW, viewH);

  // Viewport culling bounds in world space
  const pad = 80;
  const cullMinX = -panX / zoom - pad;
  const cullMinY = -panY / zoom - pad;
  const cullMaxX = cullMinX + viewW / zoom + pad * 2;
  const cullMaxY = cullMinY + viewH / zoom + pad * 2;

  const remoteTransforms = typeof getRemoteTransformMap === 'function' ? getRemoteTransformMap() : null;
  const localDragIds = typeof getActiveDragObjectIds === 'function' ? getActiveDragObjectIds() : null;
  const displayObjects = remoteTransforms && remoteTransforms.size > 0
    ? objects.map((obj) => {
        if (localDragIds && localDragIds.has(obj.id)) return obj;
        const patch = remoteTransforms.get(obj.id);
        return patch
          ? { ...obj, x: patch.x, y: patch.y, w: patch.w, h: patch.h, rotation: patch.rotation }
          : obj;
      })
    : objects;

  const frames = [];
  const shapes = [];
  const connectors = [];
  for (const obj of displayObjects) {
    const b = getBounds(obj);
    if (b.maxX < cullMinX || b.minX > cullMaxX || b.maxY < cullMinY || b.minY > cullMaxY) {
      continue;
    }
    if (obj.type === 'frame') frames.push(obj);
    else if (obj.type === 'connector') connectors.push(obj);
    else shapes.push(obj);
  }

  for (const obj of frames) drawObject(obj);
  for (const obj of shapes) drawObject(obj);
  for (const obj of connectors) drawObject(obj);

  // Creation preview
  if (dragState?.mode === 'create' && dragState.preview) {
    ctx.save();
    ctx.globalAlpha = 0.72;
    drawObject(dragState.preview);
    ctx.restore();
  }

  const hiddenGroups = objects.length >= 2 && objects.length <= 250 && dragState?.mode !== 'pan'
    ? getHiddenObjectGroupsLocal()
    : [];
  drawHiddenGhosts(hiddenGroups, cullMinX, cullMinY, cullMaxX, cullMaxY);

  if (typeof drawRemoteSelections === 'function') {
    drawRemoteSelections(ctx, [...frames, ...shapes, ...connectors]);
  }

  drawSelectionOverlay(displayObjects);
  drawLayerHoverOverlay();

  // Marquee multi-select box
  if (dragState?.mode === 'marquee') {
    const mx = Math.min(dragState.startX, dragState.curX);
    const my = Math.min(dragState.startY, dragState.curY);
    const mw = Math.abs(dragState.curX - dragState.startX);
    const mh = Math.abs(dragState.curY - dragState.startY);
    ctx.save();
    ctx.fillStyle = 'rgba(37, 99, 235, 0.1)';
    ctx.strokeStyle = '#2563eb';
    ctx.lineWidth = 1.5 / zoom;
    ctx.fillRect(mx, my, mw, mh);
    ctx.strokeRect(mx, my, mw, mh);
    ctx.restore();
  }

  if (typeof drawRemoteCursors === 'function') {
    drawRemoteCursors(ctx);
  }

  ctx.restore();

  // Draw crisp screen-space "N behind" pill badges directly on covering objects
  drawHiddenBadges(hiddenGroups, viewW, viewH);

  // Highlight the object or pin currently selected in the Comments drawer (all roles)
  drawCommentFocusHighlight();

  // Draw crisp screen-space M5 comment badges on commented objects and canvas pins
  drawCommentBadges(viewW, viewH);
}

function drawCommentFocusHighlight() {
  const targetObjId = commentHoverObjectId || commentFocusObjectId;
  const isHoverOnly = Boolean(commentHoverObjectId && commentHoverObjectId !== commentFocusObjectId);
  if (targetObjId) {
    const obj = findObj(targetObjId);
    if (obj) {
      const b = getBounds(obj);
      const pad = 8;
      const sx = (b.minX - pad) * zoom + panX;
      const sy = (b.minY - pad) * zoom + panY;
      const sw = Math.max(12, (b.maxX - b.minX + pad * 2) * zoom);
      const sh = Math.max(12, (b.maxY - b.minY + pad * 2) * zoom);
      ctx.save();
      drawRoundedRect(sx - 4, sy - 4, sw + 8, sh + 8, 14);
      ctx.fillStyle = isHoverOnly ? 'rgba(37, 99, 235, 0.09)' : 'rgba(37, 99, 235, 0.14)';
      ctx.fill();
      drawRoundedRect(sx, sy, sw, sh, 10);
      ctx.strokeStyle = isHoverOnly ? 'rgba(37, 99, 235, 0.72)' : '#2563EB';
      ctx.lineWidth = isHoverOnly ? 2.5 : 3;
      ctx.setLineDash(isHoverOnly ? [6, 4] : []);
      ctx.stroke();
      ctx.restore();
      return;
    }
  }
  const targetPin = commentHoverPin || commentFocusPin;
  const isHoverPin = Boolean(commentHoverPin && commentHoverPin !== commentFocusPin);
  if (targetPin && targetPin.x !== null && targetPin.y !== null) {
    const sx = Number(targetPin.x) * zoom + panX;
    const sy = Number(targetPin.y) * zoom + panY;
    ctx.save();
    ctx.beginPath();
    ctx.arc(sx, sy, 26, 0, Math.PI * 2);
    ctx.fillStyle = isHoverPin ? 'rgba(37, 99, 235, 0.1)' : 'rgba(37, 99, 235, 0.16)';
    ctx.fill();
    ctx.strokeStyle = isHoverPin ? 'rgba(37, 99, 235, 0.72)' : '#2563EB';
    ctx.lineWidth = isHoverPin ? 2.5 : 3;
    ctx.stroke();
    ctx.restore();
  }
}

function hitCommentBadge(clientX, clientY) {
  if (!Array.isArray(commentBadgeHits) || commentBadgeHits.length === 0) return null;
  const rect = canvas.getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  for (let i = commentBadgeHits.length - 1; i >= 0; i -= 1) {
    const h = commentBadgeHits[i];
    if (sx >= h.x && sx <= h.x + h.w && sy >= h.y && sy <= h.y + h.h) {
      return h;
    }
  }
  return null;
}

function drawCommentBadges(viewW, viewH) {
  commentBadgeHits = [];
  if (typeof getCommentPinSummary !== 'function') return;
  const summary = getCommentPinSummary();
  if (!summary || (summary.byObject.size === 0 && summary.canvasPins.length === 0)) return;

  ctx.save();
  ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  for (const [objId, info] of summary.byObject.entries()) {
    const obj = findObj(objId);
    if (!obj) continue;
    const b = getBounds(obj);
    const sx = b.maxX * zoom + panX - 10;
    const sy = b.minY * zoom + panY - 10;
    if (sx < -40 || sx > viewW + 40 || sy < -40 || sy > viewH + 40) continue;

    const label = info.hasPendingMention ? `@ ${info.count}` : `💬 ${info.count}`;
    const w = Math.max(info.hasPendingMention ? 38 : 34, ctx.measureText(label).width + 12);
    const h = 22;
    const rx = sx - w / 2;
    const ry = sy - h / 2;

    ctx.fillStyle = info.hasPendingMention ? '#DC2626' : '#2563EB';
    drawRoundedRect(rx, ry, w, h, 11);
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(label, sx, sy + 0.5);
    commentBadgeHits.push({ x: rx, y: ry, w, h, objectId: objId, commentId: info.firstCommentId });
  }

  for (const pin of summary.canvasPins) {
    const sx = pin.x * zoom + panX;
    const sy = pin.y * zoom + panY;
    if (sx < -40 || sx > viewW + 40 || sy < -40 || sy > viewH + 40) continue;
    const r = 13;
    ctx.beginPath();
    ctx.arc(sx, sy, r, 0, Math.PI * 2);
    ctx.fillStyle = pin.hasPendingMention ? '#DC2626' : (pin.authorColor || '#2563EB');
    ctx.fill();
    ctx.strokeStyle = '#FFFFFF';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#FFFFFF';
    ctx.fillText(pin.hasPendingMention ? '@' : '💬', sx, sy + 0.5);
    commentBadgeHits.push({ x: sx - r, y: sy - r, w: r * 2, h: r * 2, objectId: null, commentId: pin.commentId });
  }

  ctx.restore();
}

// ==========================================
// HIT TESTING
// ==========================================

function traceHiddenGhostShape(obj) {
  if (obj.type === 'connector') {
    ctx.beginPath();
    ctx.moveTo(obj.x, obj.y);
    ctx.lineTo(obj.x + obj.w, obj.y + obj.h);
    return;
  }
  const rot = normalizeRotation(obj.rotation);
  const cx = obj.x + obj.w / 2;
  const cy = obj.y + obj.h / 2;
  ctx.translate(cx, cy);
  if (rot !== 0) ctx.rotate((rot * Math.PI) / 180);

  const hw = obj.w / 2;
  const hh = obj.h / 2;
  if (obj.type === 'ellipse') {
    ctx.beginPath();
    ctx.ellipse(0, 0, Math.max(1, hw), Math.max(1, hh), 0, 0, Math.PI * 2);
  } else if (obj.type === 'halfcircle') {
    const baseY = obj.flipY ? -hh : hh;
    ctx.beginPath();
    if (obj.flipY) {
      ctx.ellipse(0, baseY, Math.max(1, hw), Math.max(1, obj.h), 0, 0, Math.PI, false);
    } else {
      ctx.ellipse(0, baseY, Math.max(1, hw), Math.max(1, obj.h), 0, Math.PI, 0, false);
    }
    ctx.closePath();
  } else if (obj.type === 'rect' || obj.type === 'sticky') {
    drawRoundedRect(-hw, -hh, obj.w, obj.h, obj.type === 'rect' ? 8 : 4);
  } else {
    ctx.beginPath();
    ctx.rect(-hw, -hh, obj.w, obj.h);
  }
}

function drawHiddenGhosts(hiddenGroups, cullMinX, cullMinY, cullMaxX, cullMaxY) {
  if (!hiddenGroups || hiddenGroups.length === 0) return;
  for (const group of hiddenGroups) {
    const isGroupHovered = hoveredBadgeCovererId === group.covererId
      || (stackPopoverState?.mode === 'badge' && stackPopoverState.covererId === group.covererId);
    for (const id of group.hiddenIds) {
      if (id === hoveredLayerId) continue; // drawLayerHoverOverlay paints the bright preview
      const obj = findObj(id);
      if (!obj) continue;
      const b = getBounds(obj);
      if (b.maxX < cullMinX || b.minX > cullMaxX || b.maxY < cullMinY || b.minY > cullMaxY) continue;

      ctx.save();
      traceHiddenGhostShape(obj);
      ctx.strokeStyle = isGroupHovered ? 'rgba(217, 119, 6, 0.95)' : 'rgba(217, 119, 6, 0.62)';
      ctx.lineWidth = (isGroupHovered ? 2.2 : 1.5) / zoom;
      ctx.setLineDash([5 / zoom, 4 / zoom]);
      if (obj.type !== 'connector') {
        ctx.fillStyle = isGroupHovered ? 'rgba(245, 158, 11, 0.24)' : 'rgba(251, 191, 36, 0.1)';
        ctx.fill();
      }
      ctx.stroke();
      ctx.restore();
    }
  }
}

function drawHiddenBadges(hiddenGroups, viewW, viewH) {
  hiddenBadgeHits = [];
  if (!hiddenGroups || hiddenGroups.length === 0) return;

  ctx.save();
  ctx.font = '700 11px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  ctx.textBaseline = 'middle';

  for (const group of hiddenGroups) {
    const coverer = findObj(group.covererId);
    if (!coverer) continue;
    const b = getBounds(coverer);
    const sxMax = b.maxX * zoom + panX;
    const sxMin = b.minX * zoom + panX;
    const syMin = b.minY * zoom + panY;
    const count = group.hiddenIds.length;
    const label = `${count} behind`;
    const textW = ctx.measureText(label).width;
    const iconW = 13;
    const padX = 7;
    const bh = 20;
    const bw = Math.ceil(padX + iconW + 4 + textW + padX);

    const screenW = sxMax - sxMin;
    let bx = sxMax - bw - 6;
    let by = syMin + 6;
    if (screenW < bw + 14) {
      bx = sxMax - bw;
      by = syMin - bh - 4;
    }

    // Skip if badge is outside viewport
    if (bx + bw < 0 || bx > viewW || by + bh < 0 || by > viewH) continue;

    const isActive = hoveredBadgeCovererId === group.covererId
      || (stackPopoverState?.mode === 'badge' && stackPopoverState.covererId === group.covererId);

    ctx.fillStyle = isActive ? '#fde68a' : '#fffbeb';
    ctx.strokeStyle = isActive ? '#d97706' : '#f59e0b';
    ctx.lineWidth = isActive ? 1.5 : 1;
    drawRoundedRect(bx, by, bw, bh, 10);
    ctx.fill();
    ctx.stroke();

    // Mini stacked-layers icon (2 overlapping squares)
    const ix = bx + padX;
    const iy = by + 5;
    ctx.fillStyle = '#f59e0b';
    ctx.fillRect(ix + 3, iy, 7, 7);
    ctx.fillStyle = '#92400e';
    ctx.fillRect(ix, iy + 3, 7, 7);
    ctx.strokeStyle = isActive ? '#fde68a' : '#fffbeb';
    ctx.lineWidth = 1;
    ctx.strokeRect(ix, iy + 3, 7, 7);

    ctx.fillStyle = '#92400e';
    ctx.textAlign = 'left';
    ctx.fillText(label, ix + iconW + 3, by + bh / 2 + 0.5);

    hiddenBadgeHits.push({
      covererId: group.covererId,
      hiddenIds: group.hiddenIds,
      x: bx,
      y: by,
      w: bw,
      h: bh,
    });
  }
  ctx.restore();
}


function drawLayerHoverOverlay() {
  if (!hoveredLayerId) return;
  const obj = findObj(hoveredLayerId);
  if (!obj) return;
  ctx.save();
  ctx.strokeStyle = '#d97706';
  ctx.lineWidth = 2.6 / zoom;
  ctx.setLineDash([6 / zoom, 4 / zoom]);
  traceHiddenGhostShape(obj);
  if (obj.type !== 'connector') {
    ctx.fillStyle = 'rgba(245, 158, 11, 0.24)';
    ctx.fill();
  }
  ctx.stroke();
  ctx.restore();

  // Draw crisp name tag above the previewed object
  const b = getBounds(obj);
  const snippet = String(obj.text || '').replace(/\s+/g, ' ').trim();
  const tagText = snippet ? snippet.slice(0, 22) : (TYPE_LABELS[obj.type] || obj.type);
  ctx.save();
  ctx.font = `600 ${11 / zoom}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
  const tw = ctx.measureText(tagText).width;
  const pw = tw + 12 / zoom;
  const ph = 18 / zoom;
  const px = (b.minX + b.maxX) / 2 - pw / 2;
  const py = b.minY - ph - 5 / zoom;
  ctx.fillStyle = '#92400e';
  drawRoundedRect(px, py, pw, ph, 5 / zoom);
  ctx.fill();
  ctx.fillStyle = '#ffffff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(tagText, px + pw / 2, py + ph / 2);
  ctx.restore();
}


function zoomAt(nextZoom, clientX, clientY) {
  const rect = viewportEl.getBoundingClientRect();
  const sx = clientX !== undefined ? clientX - rect.left : rect.width / 2;
  const sy = clientY !== undefined ? clientY - rect.top : rect.height / 2;
  const wx = (sx - panX) / zoom;
  const wy = (sy - panY) / zoom;
  zoom = clampZoom(nextZoom);
  panX = sx - wx * zoom;
  panY = sy - wy * zoom;
  zoomResetBtn.textContent = `${Math.round(zoom * 100)}%`;
  if (stackPopoverState) closeStackPopover();
  if (editingId) positionInlineEditor();
  scheduleRender();
}

function fitToContent() {
  const rect = viewportEl.getBoundingClientRect();
  if (objects.length === 0) {
    zoom = 1;
    panX = 0;
    panY = 0;
    zoomResetBtn.textContent = '100%';
    scheduleRender();
    return;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const obj of objects) {
    const b = getBounds(obj);
    minX = Math.min(minX, b.minX);
    minY = Math.min(minY, b.minY);
    maxX = Math.max(maxX, b.maxX);
    maxY = Math.max(maxY, b.maxY);
  }
  const pad = 90;
  const contentW = Math.max(120, maxX - minX);
  const contentH = Math.max(120, maxY - minY);
  zoom = clampZoom(Math.min((rect.width - pad * 2) / contentW, (rect.height - pad * 2) / contentH, 1));
  panX = rect.width / 2 - ((minX + maxX) / 2) * zoom;
  panY = rect.height / 2 - ((minY + maxY) / 2) * zoom;
  zoomResetBtn.textContent = `${Math.round(zoom * 100)}%`;
  scheduleRender();
}


function panToObjectIfOffscreen(obj) {
  const rect = viewportEl.getBoundingClientRect();
  const b = getBounds(obj);
  const cx = (b.minX + b.maxX) / 2;
  const cy = (b.minY + b.maxY) / 2;
  const sx = cx * zoom + panX;
  const sy = cy * zoom + panY;
  if (sx < 60 || sx > rect.width - 60 || sy < 60 || sy > rect.height - 60) {
    panX = rect.width / 2 - cx * zoom;
    panY = rect.height / 2 - cy * zoom;
  }
}

