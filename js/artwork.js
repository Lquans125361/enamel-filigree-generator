import { zip } from './archive.js';
import { extrudePerforatedBase, extrudeVector } from './vector-mesh.js';

export function thresholdImage(rgba, threshold, invert) {
  const mask = new Uint8Array(rgba.length / 4);
  for (let i = 0; i < mask.length; i++) {
    const offset = i * 4;
    const alpha = rgba[offset + 3];
    const luminance = 0.2126 * rgba[offset] + 0.7152 * rgba[offset + 1] + 0.0722 * rgba[offset + 2];
    const gray = 255 + (luminance - 255) * (alpha / 255);
    mask[i] = Number(alpha > 0 && (invert ? gray >= threshold : gray <= threshold));
  }
  return mask;
}

export function smoothLineMask(mask, width, height, passes) {
  for (let pass = 0; pass < passes; pass++) {
    const next = mask.slice();
    for (let y = 1; y < height - 1; y++) {
      for (let x = 1; x < width - 1; x++) {
        const i = y * width + x;
        const n = mask[i - width], e = mask[i + 1], s = mask[i + width], w = mask[i - 1];
        const neighbors = n + e + s + w;
        if (!mask[i] && neighbors >= 3) next[i] = 1;
        // Keep straight or diagonal thin strokes. Trim only protrusions on wider lines.
        if (mask[i] && neighbors === 1) {
          if ((n && mask[i - width - 1] && mask[i - width + 1]) ||
              (s && mask[i + width - 1] && mask[i + width + 1]) ||
              (e && mask[i - width + 1] && mask[i + width + 1]) ||
              (w && mask[i - width - 1] && mask[i + width - 1])) next[i] = 0;
        }
      }
    }
    mask = next;
  }
  return mask;
}

export function isShapeTool(tool) {
  return tool === 'rectangle' || tool === 'circle';
}

function shapePath(tool, [start, end], width, height) {
  const [x, y] = start, [endX, endY] = end;
  if (tool === 'rectangle') return [start, [endX, y], end, [x, endY], start];
  const scaleX = Math.max(1, width - 1), scaleY = Math.max(1, height - 1);
  const radius = Math.hypot((endX - x) * scaleX, (endY - y) * scaleY);
  const segments = Math.max(12, Math.ceil(Math.PI * Math.sqrt(radius * 2)));
  return Array.from({ length: segments + 1 }, (_, index) => {
    const angle = index * 2 * Math.PI / segments;
    return [x + radius * Math.cos(angle) / scaleX, y + radius * Math.sin(angle) / scaleY];
  });
}

export function applyStroke(mask, width, height, { tool, brush, points }) {
  if (isShapeTool(tool)) points = shapePath(tool, points, width, height);
  const radius = brush / 2;
  const value = Number(tool !== 'erase');
  function dab(x, y) {
    for (let py = Math.max(0, Math.ceil(y - radius)); py <= Math.min(height - 1, y + radius); py++) {
      for (let px = Math.max(0, Math.ceil(x - radius)); px <= Math.min(width - 1, x + radius); px++) {
        if ((px - x) ** 2 + (py - y) ** 2 <= radius ** 2) mask[py * width + px] = value;
      }
    }
  }
  const firstX = points[0][0] * (width - 1);
  const firstY = points[0][1] * (height - 1);
  dab(firstX, firstY);
  let x = firstX;
  let y = firstY;
  for (const [nx, ny] of points.slice(1)) {
    const nextX = nx * (width - 1);
    const nextY = ny * (height - 1);
    const steps = Math.max(1, Math.ceil(Math.hypot(nextX - x, nextY - y) * 2));
    for (let step = 1; step <= steps; step++) dab(x + (nextX - x) * step / steps, y + (nextY - y) * step / steps);
    x = nextX;
    y = nextY;
  }
}

export function findRegions(mask, width, height) {
  const labels = new Int32Array(mask.length).fill(-1);
  const regions = [];
  const queue = new Int32Array(mask.length);
  for (let seed = 0; seed < mask.length; seed++) {
    if (mask[seed] || labels[seed] !== -1) continue;
    const label = regions.length;
    let end = 0;
    let exterior = false;
    function queuePixel(index) {
      if (mask[index] || labels[index] !== -1) return;
      labels[index] = label;
      queue[end++] = index;
    }
    queuePixel(seed);
    for (let start = 0; start < end; start++) {
      const index = queue[start];
      const x = index % width;
      const y = Math.floor(index / width);
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) exterior = true;
      if (x > 0) queuePixel(index - 1);
      if (x < width - 1) queuePixel(index + 1);
      if (y > 0) queuePixel(index - width);
      if (y < height - 1) queuePixel(index + width);
    }
    regions.push({ exterior, area: end });
  }
  return { labels, regions };
}

export function pointIndex([x, y], width, height) {
  return Math.round(y * (height - 1)) * width + Math.round(x * (width - 1));
}

function extrude(mask, width, height, stepX, stepY, bottom, top, smoothing) {
  const positions = [];
  const triangles = [];
  const vertices = new Map();
  const boundary = new Map();
  const fixed = new Set();
  const filled = (x, y) => x >= 0 && y >= 0 && x < width && y < height && mask[(height - 1 - y) * width + x];
  function connect(a, b) {
    if (!boundary.has(a)) boundary.set(a, []);
    if (!boundary.has(b)) boundary.set(b, []);
    boundary.get(a).push(b);
    boundary.get(b).push(a);
  }
  function vertex(cx, cy, level, cell = 0) {
    const sw = filled(cx - 1, cy - 1), se = filled(cx, cy - 1);
    const ne = filled(cx, cy), nw = filled(cx - 1, cy);
    const diagonal = (sw && ne && !se && !nw) || (se && nw && !sw && !ne);
    const corner = (cy * (width + 1) + cx) * 4 + level * 2;
    const key = corner + Number(Boolean(diagonal && cell >= cy * width));
    if (!vertices.has(key)) {
      vertices.set(key, positions.length / 3);
      if (smoothing && diagonal) fixed.add(positions.length / 3);
      positions.push(cx * stepX, cy * stepY, level ? top : bottom);
    }
    return vertices.get(key);
  }

  // Merge solid tiles on large rasters, keeping every seam vertex so adjacent caps still match.
  const tileSize = Math.max(width, height) >= 1024 ? 16 : 0;
  const tileColumns = tileSize ? Math.ceil(width / tileSize) : 0;
  const solidTiles = new Uint8Array(tileSize ? tileColumns * Math.ceil(height / tileSize) : 0);
  if (tileSize) {
    for (let y = 0; y + tileSize <= height; y += tileSize) {
      for (let x = 0; x + tileSize <= width; x += tileSize) {
        let solid = true;
        for (let dy = 0; dy < tileSize && solid; dy++) {
          for (let dx = 0; dx < tileSize && solid; dx++) solid = Boolean(filled(x + dx, y + dy));
        }
        if (!solid) continue;
        solidTiles[y / tileSize * tileColumns + x / tileSize] = 1;
        const contour = [];
        for (let j = 0; j < tileSize; j++) contour.push([x + j, y]);
        for (let j = 0; j < tileSize; j++) contour.push([x + tileSize, y + j]);
        for (let j = 0; j < tileSize; j++) contour.push([x + tileSize - j, y + tileSize]);
        for (let j = 0; j < tileSize; j++) contour.push([x, y + tileSize - j]);
        const lower = vertex(x + tileSize / 2, y + tileSize / 2, 0);
        const upper = vertex(x + tileSize / 2, y + tileSize / 2, 1);
        const tileCell = (cx, cy) => Math.min(cy, y + tileSize - 1) * width + Math.min(cx, x + tileSize - 1);
        for (let j = 0; j < contour.length; j++) {
          const [ax, ay] = contour[j], [bx, by] = contour[(j + 1) % contour.length];
          const a = tileCell(ax, ay), b = tileCell(bx, by);
          triangles.push(lower, vertex(bx, by, 0, b), vertex(ax, ay, 0, a));
          triangles.push(upper, vertex(ax, ay, 1, a), vertex(bx, by, 1, b));
        }
      }
    }
  }

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!filled(x, y)) continue;
      const tiled = tileSize && solidTiles[Math.floor(y / tileSize) * tileColumns + Math.floor(x / tileSize)];
      if (tiled && x % tileSize !== 0 && x % tileSize !== tileSize - 1 &&
          y % tileSize !== 0 && y % tileSize !== tileSize - 1) continue;
      const corners = [[x, y], [x + 1, y], [x + 1, y + 1], [x, y + 1]];
      const cell = y * width + x;
      const upper = corners.map(([cx, cy]) => vertex(cx, cy, 1, cell));
      const lower = corners.map(([cx, cy]) => vertex(cx, cy, 0, cell));
      const quad = (a, b, c, d) => triangles.push(a, b, c, a, c, d);
      if (!tiled) {
        quad(...upper);
        quad(...lower.slice().reverse());
      }
      const neighbors = [[x, y - 1], [x + 1, y], [x, y + 1], [x - 1, y]];
      neighbors.forEach((neighbor, side) => {
        if (filled(...neighbor)) return;
        const next = (side + 1) % 4;
        quad(lower[side], lower[next], upper[next], upper[side]);
        if (smoothing) {
          connect(lower[side], lower[next]);
          connect(upper[side], upper[next]);
        }
      });
    }
  }
  if (smoothing) {
    // Keep each coordinate shift below a quarter cell so cap triangles cannot flip.
    const strength = smoothing * 0.0049;
    const shifted = positions.slice();
    for (const [vertex, neighbors] of boundary) {
      if (fixed.has(vertex) || neighbors.length !== 2) continue;
      const [a, b] = neighbors;
      for (let axis = 0; axis < 2; axis++) {
        const index = vertex * 3 + axis;
        const midpoint = (positions[a * 3 + axis] + positions[b * 3 + axis]) / 2;
        shifted[index] += (midpoint - positions[index]) * strength;
      }
    }
    return { positions: shifted, triangles };
  }
  return { positions, triangles };
}

function thinLineMask(mask, width, height) {
  const result = mask.slice();
  const offsets = [-width, 1 - width, 1, 1 + width, width, width - 1, -1, -1 - width];
  let changed;
  do {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      const remove = [];
      for (let y = 1; y < height - 1; y++) {
        for (let x = 1; x < width - 1; x++) {
          const i = y * width + x;
          if (!result[i]) continue;
          let count = 0;
          let transitions = 0;
          for (let j = 0; j < 8; j++) {
            const neighbor = result[i + offsets[j]];
            count += neighbor;
            if (!neighbor && result[i + offsets[(j + 1) % 8]]) transitions++;
          }
          if (count < 2 || count > 6 || transitions !== 1) continue;
          const n = result[i - width], e = result[i + 1], s = result[i + width], w = result[i - 1];
          if ((pass === 0 && ((n && e && s) || (e && s && w))) ||
              (pass === 1 && ((n && e && w) || (n && s && w)))) continue;
          remove.push(i);
        }
      }
      for (const i of remove) result[i] = 0;
      changed ||= remove.length > 0;
    }
  } while (changed);
  return result.includes(1) ? result : mask;
}

function expandMask(mask, width, height, radius) {
  if (radius < 1) return mask.slice();
  const stride = width + 1;
  const runs = new Int32Array(stride * height);
  const halfWidths = Array.from({ length: Math.floor(radius) + 1 },
    (_, offset) => Math.floor(Math.sqrt(radius ** 2 - offset ** 2)));
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i]) continue;
    const x = i % width, y = Math.floor(i / width);
    for (let dy = 1 - halfWidths.length; dy < halfWidths.length; dy++) {
      if (y + dy < 0 || y + dy >= height) continue;
      const half = halfWidths[Math.abs(dy)], row = (y + dy) * stride;
      runs[row + Math.max(0, x - half)]++;
      runs[row + Math.min(width, x + half + 1)]--;
    }
  }
  const expanded = new Uint8Array(mask.length);
  for (let y = 0; y < height; y++) {
    let count = 0;
    for (let x = 0; x < width; x++) {
      count += runs[y * stride + x];
      expanded[y * width + x] = Number(count > 0);
    }
  }
  return expanded;
}

function polygonBase(vertices, height) {
  const positions = vertices.flatMap(([x, y]) => [x, y, 0, x, y, height]);
  const triangles = [];
  for (let i = 1; i < vertices.length - 1; i++) {
    triangles.push(0, (i + 1) * 2, i * 2, 1, i * 2 + 1, (i + 1) * 2 + 1);
  }
  for (let i = 0; i < vertices.length; i++) {
    const a = i * 2, b = ((i + 1) % vertices.length) * 2;
    triangles.push(a, b, b + 1, a, b + 1, a + 1);
  }
  return { positions, triangles };
}

function radialOutline(wire, centerX, centerY, sides, step, minimumRadius, clearance) {
  const angles = Array.from({ length: sides }, (_, i) => 2 * Math.PI * i / sides);
  const normals = angles.map(angle => [Math.cos(angle + Math.PI / sides), Math.sin(angle + Math.PI / sides)]);
  const cornerScale = Math.cos(Math.PI / sides);
  let apothem = minimumRadius * cornerScale;
  if (wire.positions.length) {
    const supports = normals.map(([nx, ny]) => {
      let furthest = -Infinity;
      for (let i = 0; i < wire.positions.length; i += 3) {
        furthest = Math.max(furthest, (wire.positions[i] - centerX) * nx + (wire.positions[i + 1] - centerY) * ny);
      }
      return furthest;
    });
    let low = 0, high = Math.max(...supports);
    const extent = high / cornerScale + step;
    let candidates = [[0, 0]];
    // Each edge limits where the plate center may sit. Find the tightest enclosing outline.
    for (let pass = 0; pass < 28; pass++) {
      const trial = (low + high) / 2;
      let polygon = [[-extent, -extent], [extent, -extent], [extent, extent], [-extent, extent]];
      for (let side = 0; side < sides && polygon.length; side++) {
        const [nx, ny] = normals[side];
        const distance = ([x, y]) => x * nx + y * ny - supports[side] + trial;
        const clipped = [];
        for (let i = 0; i < polygon.length; i++) {
          const a = polygon[i], b = polygon[(i + 1) % polygon.length];
          const da = distance(a), db = distance(b);
          if (da >= 0) clipped.push(a);
          if ((da >= 0) !== (db >= 0)) {
            const t = da / (da - db);
            clipped.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
          }
        }
        polygon = clipped;
      }
      if (polygon.length) {
        high = trial;
        candidates = polygon;
      } else {
        low = trial;
      }
    }
    centerX += candidates.reduce((sum, [x]) => sum + x, 0) / candidates.length;
    centerY += candidates.reduce((sum, [, y]) => sum + y, 0) / candidates.length;
    apothem = Math.max(apothem, high + Math.max(step, clearance));
  }
  const radius = apothem / cornerScale;
  return angles.map(angle => [centerX + radius * Math.cos(angle), centerY + radius * Math.sin(angle)]);
}

function artworkBounds(wire, fallbackX, fallbackY) {
  if (!wire.positions.length) return [fallbackX, fallbackY, 0, 0];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (let i = 0; i < wire.positions.length; i += 3) {
    const x = wire.positions[i], y = wire.positions[i + 1];
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  return [(minX + maxX) / 2, (minY + maxY) / 2, (maxX - minX) / 2, (maxY - minY) / 2];
}

function edgeWireMesh(vertices, inset, width, bottom, top) {
  const count = vertices.length;
  const normals = vertices.map(([x, y], i) => {
    const [nx, ny] = vertices[(i + 1) % count];
    const length = Math.hypot(nx - x, ny - y);
    return [(y - ny) / length, (nx - x) / length];
  });
  const cx = vertices.reduce((sum, point) => sum + point[0], 0) / count;
  const cy = vertices.reduce((sum, point) => sum + point[1], 0) / count;
  const maxInset = Math.min(...vertices.map(([x, y], i) =>
    (cx - x) * normals[i][0] + (cy - y) * normals[i][1]));
  if (inset + width >= maxInset) throw new Error('边缘掐丝放不下，请减小边缘掐丝边距或掐丝宽度。');
  const positions = [];
  for (let i = 0; i < count; i++) {
    const [x, y] = vertices[i], [ax, ay] = normals[(i + count - 1) % count], [bx, by] = normals[i];
    const divisor = 1 + ax * bx + ay * by;
    const dx = (ax + bx) / divisor, dy = (ay + by) / divisor;
    for (const distance of [inset, inset + width]) {
      const px = x + dx * distance, py = y + dy * distance;
      positions.push(px, py, bottom, px, py, top);
    }
  }
  const triangles = [];
  const quad = (a, b, c, d) => triangles.push(a, b, c, a, c, d);
  for (let i = 0; i < count; i++) {
    const a = i * 4, b = ((i + 1) % count) * 4;
    quad(a, b, b + 1, a + 1);
    quad(a + 1, b + 1, b + 3, a + 3);
    quad(a + 2, a + 3, b + 3, b + 2);
    quad(a, a + 2, b + 2, b);
  }
  return { positions, triangles };
}

export function makeModel(mask, width, height, settings, holePoints = []) {
  const step = settings.size / Math.max(width, height);
  const shape = settings.baseShape ?? 'rectangle';
  const baseHeight = shape === 'none' ? 0 : settings.base;
  const radius = (settings.wireWidth ?? 0) / (2 * step);
  const expansion = settings.outlineExpansion ?? 1;
  const margin = shape === 'outline' && baseHeight > 0 && expansion > 0 ? Math.max(1, Math.round(expansion / step)) : 0;
  const pad = radius || margin ? Math.ceil(radius) + margin + 1 : 0;
  const rasterWidth = width + 2 * pad, rasterHeight = height + 2 * pad;
  let wireMask = mask;
  if (pad) {
    wireMask = new Uint8Array(rasterWidth * rasterHeight);
    for (let y = 0; y < height; y++) {
      wireMask.set(mask.subarray(y * width, (y + 1) * width), (y + pad) * rasterWidth + pad);
    }
  }
  if (radius > 0) {
    wireMask = expandMask(thinLineMask(wireMask, rasterWidth, rasterHeight), rasterWidth, rasterHeight, Math.max(0, radius - 0.25));
  }
  const depth = baseHeight + settings.height;
  const smoothing = settings.modelSmoothing ?? 0;
  const extrudeArtwork = (raster, bottom, top) => settings.modelMode === 'vector'
    ? extrudeVector(raster, rasterWidth, rasterHeight, step, bottom, top, smoothing)
    : extrude(raster, rasterWidth, rasterHeight, step, step, bottom, top, smoothing);
  const wire = extrudeArtwork(wireMask, baseHeight, depth);
  const parts = [];
  if (baseHeight > 0) {
    let cutMask;
    if (holePoints.length) {
      const { labels, regions } = findRegions(wireMask, rasterWidth, rasterHeight);
      const original = wireMask === mask ? { labels, regions } : findRegions(mask, width, height);
      const selected = new Set();
      const covered = new Map();
      for (const [x, y] of holePoints) {
        const col = Math.round(x * (width - 1));
        const row = Math.round(y * (height - 1));
        const originalLabel = original.labels[row * width + col];
        if (originalLabel < 0 || original.regions[originalLabel].exterior) continue;
        const label = labels[(row + pad) * rasterWidth + col + pad];
        if (label >= 0 && !regions[label].exterior) selected.add(label);
        else if (label < 0) covered.set(originalLabel, new Map());
      }
      if (covered.size) {
        for (let y = 0; y < height; y++) {
          for (let x = 0; x < width; x++) {
            const overlap = covered.get(original.labels[y * width + x]);
            if (!overlap) continue;
            const label = labels[(y + pad) * rasterWidth + x + pad];
            if (label >= 0 && !regions[label].exterior) overlap.set(label, (overlap.get(label) ?? 0) + 1);
          }
        }
        for (const overlap of covered.values()) {
          let best, count = 0;
          for (const [label, area] of overlap) {
            if (area > count) {
              best = label;
              count = area;
            }
          }
          if (count) selected.add(best);
        }
      }
      if (selected.size) cutMask = Uint8Array.from(labels, label => Number(selected.has(label)));
    }
    let base;
    let perimeter;
    if (shape === 'outline') {
      const outline = expandMask(wireMask, rasterWidth, rasterHeight, margin);
      const { labels, regions } = findRegions(outline, rasterWidth, rasterHeight);
      for (let i = 0; i < outline.length; i++) {
        if (labels[i] >= 0 && !regions[labels[i]].exterior) outline[i] = 1;
        if (cutMask?.[i]) outline[i] = 0;
      }
      base = extrudeArtwork(outline, 0, baseHeight);
    } else {
      const [centerX, centerY, artHalfWidth, artHalfHeight] = artworkBounds(wire, rasterWidth * step / 2, rasterHeight * step / 2);
      const edgeInset = settings.edgeInset ?? 0;
      const edgeWidth = settings.wireWidth || 0.8;
      const clearance = Math.max(settings.artworkClearance ?? 0,
        settings.edgeWire ? edgeInset + edgeWidth + 0.1 : 0);
      if (shape === 'circle' || shape === 'octagon') {
        perimeter = radialOutline(wire, centerX, centerY, shape === 'circle' ? 96 : 8, step, Math.max(rasterWidth, rasterHeight) * step / 2, clearance);
      } else {
        const halfWidth = Math.max((width / 2 + Math.ceil(radius)) * step, artHalfWidth + clearance);
        const halfHeight = Math.max((height / 2 + Math.ceil(radius)) * step, artHalfHeight + clearance);
        const left = centerX - halfWidth, right = centerX + halfWidth;
        const bottom = centerY - halfHeight, top = centerY + halfHeight;
        perimeter = [[left, bottom], [right, bottom], [right, top], [left, top]];
      }
    }
    if (perimeter) base = cutMask
      ? extrudePerforatedBase(perimeter, cutMask, rasterWidth, rasterHeight, step, baseHeight, settings.modelMode === 'vector' ? smoothing : 0)
      : polygonBase(perimeter, baseHeight);
    if (base.triangles.length) parts.push({ name: '底板', ...base });
    if (perimeter && settings.edgeWire) {
      parts.push({ name: '边缘掐丝', ...edgeWireMesh(perimeter, settings.edgeInset ?? 0, settings.wireWidth || 0.8, baseHeight, depth) });
    }
  }
  if (wire.triangles.length) parts.push({ name: '掐丝墙', ...wire });
  if (!parts.length) return { width: width * step, height: height * step, depth, parts };

  const min = [Infinity, Infinity], max = [-Infinity, -Infinity];
  for (const { positions } of parts) {
    for (let i = 0; i < positions.length; i += 3) {
      for (let axis = 0; axis < 2; axis++) {
        min[axis] = Math.min(min[axis], positions[i + axis]);
        max[axis] = Math.max(max[axis], positions[i + axis]);
      }
    }
  }
  for (const { positions } of parts) {
    for (let i = 0; i < positions.length; i += 3) {
      positions[i] -= min[0];
      positions[i + 1] -= min[1];
    }
  }
  return { width: max[0] - min[0], height: max[1] - min[1], depth, parts };
}

export function make3mf(model) {
  const objects = model.parts.map(({ name, positions, triangles }, index) => {
    const vertices = [];
    const faces = [];
    for (let i = 0; i < positions.length; i += 3) {
      vertices.push(`<vertex x="${positions[i].toFixed(5)}" y="${positions[i + 1].toFixed(5)}" z="${positions[i + 2].toFixed(5)}"/>`);
    }
    for (let i = 0; i < triangles.length; i += 3) {
      faces.push(`<triangle v1="${triangles[i]}" v2="${triangles[i + 1]}" v3="${triangles[i + 2]}"/>`);
    }
    return `<object id="${index + 1}" type="model" name="${name}"><mesh><vertices>${vertices.join('')}</vertices><triangles>${faces.join('')}</triangles></mesh></object>`;
  });
  const id = objects.length + 1;
  const components = objects.map((_, index) => `<component objectid="${index + 1}"/>`).join('');
  return zip({
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/></Relationships>',
    '3D/3dmodel.model': `<?xml version="1.0" encoding="UTF-8"?><model unit="millimeter" xml:lang="zh-CN" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02"><resources>${objects.join('')}<object id="${id}" type="model"><components>${components}</components></object></resources><build><item objectid="${id}"/></build></model>`,
  });
}
