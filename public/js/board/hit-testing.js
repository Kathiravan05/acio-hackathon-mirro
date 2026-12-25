// Mirro board module: canvas hit testing for handles, hidden badges, and stacked objects
function hitHandle(wx, wy) {
  if (!canEdit || selectedIds.size !== 1) return null;
  const obj = findObj([...selectedIds][0]);
  if (!obj) return null;
  const tol = 11 / zoom;
  if (obj.type === 'connector') {
    if (Math.hypot(wx - obj.x, wy - obj.y) <= tol) return { obj, mode: 'conn-start' };
    if (Math.hypot(wx - (obj.x + obj.w), wy - (obj.y + obj.h)) <= tol) return { obj, mode: 'conn-end' };
    return null;
  }
  const lp = worldToLocal(wx, wy, obj);
  const rhx = obj.x + obj.w / 2;
  const rhy = obj.y - getRotateHandleOffset(obj);
  if (Math.hypot(lp.x - rhx, lp.y - rhy) <= tol) return { obj, mode: 'rotate' };

  const hx = obj.x + obj.w;
  const hy = obj.y + obj.h;
  if (Math.abs(lp.x - hx) <= tol && Math.abs(lp.y - hy) <= tol) return { obj, mode: 'resize' };
  return null;
}


function hitHiddenBadge(clientX, clientY) {
  if (hiddenBadgeHits.length === 0) return null;
  const rect = viewportEl.getBoundingClientRect();
  const sx = clientX - rect.left;
  const sy = clientY - rect.top;
  for (let i = hiddenBadgeHits.length - 1; i >= 0; i -= 1) {
    const h = hiddenBadgeHits[i];
    if (sx >= h.x - 2 && sx <= h.x + h.w + 2 && sy >= h.y - 2 && sy <= h.y + h.h + 2) {
      return h;
    }
  }
  return null;
}


function hitObjectsAt(wx, wy) {
  const tol = 8 / zoom;
  // Check top layer first: connectors -> shapes -> frames
  const ordered = [
    ...objects.filter((o) => o.type === 'connector').reverse(),
    ...objects.filter((o) => o.type !== 'frame' && o.type !== 'connector').reverse(),
    ...objects.filter((o) => o.type === 'frame').reverse(),
  ];

  const hits = [];
  for (const obj of ordered) {
    if (obj.type === 'connector') {
      if (distToSegment(wx, wy, obj.x, obj.y, obj.x + obj.w, obj.y + obj.h) <= tol) {
        hits.push(obj);
      }
      continue;
    }
    const lp = worldToLocal(wx, wy, obj);
    if (obj.type === 'ellipse') {
      const cx = obj.x + obj.w / 2;
      const cy = obj.y + obj.h / 2;
      const rx = Math.max(1, obj.w / 2);
      const ry = Math.max(1, obj.h / 2);
      if (((lp.x - cx) ** 2) / (rx ** 2) + ((lp.y - cy) ** 2) / (ry ** 2) <= 1) {
        hits.push(obj);
      }
    } else if (obj.type === 'halfcircle') {
      if (lp.y >= obj.y && lp.y <= obj.y + obj.h) {
        const cx = obj.x + obj.w / 2;
        const baseY = obj.flipY ? obj.y : obj.y + obj.h;
        const rx = Math.max(1, obj.w / 2);
        const ry = Math.max(1, obj.h);
        if (((lp.x - cx) ** 2) / (rx ** 2) + ((lp.y - baseY) ** 2) / (ry ** 2) <= 1) {
          hits.push(obj);
        }
      }
    } else if (obj.type === 'frame') {
      const label = String(obj.text || 'Frame');
      const labelW = Math.max(80, Math.min(obj.w, label.length * 8 + 20));
      const titleX = obj.flipX ? obj.x + obj.w - labelW : obj.x;
      const titleY = obj.flipY ? obj.y + obj.h : obj.y - 28;
      const inTitle = lp.x >= titleX && lp.x <= titleX + labelW && lp.y >= titleY && lp.y <= titleY + 28;
      const inBody = lp.x >= obj.x && lp.x <= obj.x + obj.w && lp.y >= obj.y && lp.y <= obj.y + obj.h;
      if (inTitle || inBody) {
        hits.push(obj);
      }
    } else {
      if (lp.x >= obj.x && lp.x <= obj.x + obj.w && lp.y >= obj.y && lp.y <= obj.y + obj.h) {
        hits.push(obj);
      }
    }
  }
  return hits;
}

function hitObject(wx, wy) {
  return hitObjectsAt(wx, wy)[0] || null;
}

// ==========================================
// ZOOM & FIT
// ==========================================
