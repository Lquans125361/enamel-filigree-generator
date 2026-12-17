import earcut, { deviation } from '../vendor/earcut.js';

// Marching squares edges in counterclockwise order: south, east, north, west.
// Saddle cells keep diagonally touching foreground regions separate.
const segments = [
  [], [0, 3], [1, 0], [1, 3], [2, 1], [0, 3, 2, 1], [2, 0], [2, 3],
  [3, 2], [0, 2], [1, 0, 3, 2], [1, 2], [3, 1], [0, 1], [3, 0], [],
];

function traceContours(mask, width, height) {
  const stride = width * 2 + 1;
  const edges = new Map();
  const offsets = [1, stride + 2, 2 * stride + 1, stride];
  const filled = (x, y) => x >= 0 && x < width && y >= 0 && y < height &&
    mask[(height - 1 - y) * width + x];
  for (let y = -1; y < height; y++) {
    for (let x = -1; x < width; x++) {
      const code = Number(Boolean(filled(x, y))) | Number(Boolean(filled(x + 1, y))) << 1 |
        Number(Boolean(filled(x + 1, y + 1))) << 2 | Number(Boolean(filled(x, y + 1))) << 3;
      const connections = segments[code];
      const origin = (y * 2 + 1) * stride + x * 2 + 1;
      for (let i = 0; i < connections.length; i += 2) {
        edges.set(origin + offsets[connections[i]], origin + offsets[connections[i + 1]]);
      }
    }
  }
  const loops = [];
  for (const start of edges.keys()) {
    const points = [];
    let index = start;
    do {
      points.push([(index % stride) / 2, Math.floor(index / stride) / 2]);
      const next = edges.get(index);
      edges.delete(index);
      index = next;
    } while (index !== start && index !== undefined);
    if (index !== start) throw new Error('矢量轮廓未闭合，请检查线稿。');
    if (points.length >= 4) loops.push(points);
  }
  return loops;
}

function signedArea(points) {
  let twiceArea = 0;
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i], [nx, ny] = points[(i + 1) % points.length];
    twiceArea += x * ny - nx * y;
  }
  return twiceArea / 2;
}

function contains(points, [x, y]) {
  let inside = false;
  for (let i = 0, previous = points.length - 1; i < points.length; previous = i++) {
    const [ax, ay] = points[previous], [bx, by] = points[i];
    if ((ay > y) !== (by > y) && x < ax + (bx - ax) * (y - ay) / (by - ay)) inside = !inside;
  }
  return inside;
}

function groupContours(loops) {
  const shells = [], holes = [];
  for (const points of loops) {
    const area = signedArea(points);
    if (area > 0) shells.push({ points, area, holes: [] });
    if (area < 0) holes.push(points);
  }
  shells.sort((a, b) => a.area - b.area);
  for (const hole of holes) {
    const [[x, y], [nx, ny]] = hole;
    const point = [(x + nx) / 2 + (ny - y) * 0.001, (y + ny) / 2 - (nx - x) * 0.001];
    const owner = shells.find(shell => contains(shell.points, point));
    if (!owner) throw new Error('矢量轮廓中的孔洞缺少外边界。');
    owner.holes.push(hole);
  }
  return shells;
}

function distanceSquared([x, y], [ax, ay], [bx, by]) {
  const vx = bx - ax, vy = by - ay;
  const length = vx * vx + vy * vy;
  const t = length ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / length)) : 0;
  return (x - ax - vx * t) ** 2 + (y - ay - vy * t) ** 2;
}

function simplify(points, tolerance) {
  // Split the ring at two distant points, then simplify both open chains without recursion.
  const closed = [...points, points[0]];
  let split = 1;
  let farthest = 0;
  for (let i = 1; i < points.length; i++) {
    const distance = distanceSquared(points[i], points[0], points[0]);
    if (distance > farthest) {
      farthest = distance;
      split = i;
    }
  }
  const keep = new Uint8Array(closed.length);
  keep[0] = keep[split] = keep[points.length] = 1;
  const stack = [[0, split], [split, points.length]];
  while (stack.length) {
    const [start, end] = stack.pop();
    let best = tolerance * tolerance, index = -1;
    for (let i = start + 1; i < end; i++) {
      const candidate = distanceSquared(closed[i], closed[start], closed[end]);
      if (candidate > best) {
        index = i;
        best = candidate;
      }
    }
    if (index < 0) continue;
    keep[index] = 1;
    stack.push([start, index], [index, end]);
  }
  const reduced = points.filter((_, index) => keep[index]);
  return reduced.length >= 3 ? reduced : points;
}

function soften(points, strength, tolerance) {
  if (!strength) return points;
  const result = [];
  for (let i = 0; i < points.length; i++) {
    const [x, y] = points[i];
    const [ax, ay] = points[(i + points.length - 1) % points.length];
    const [bx, by] = points[(i + 1) % points.length];
    const inLength = Math.hypot(ax - x, ay - y), outLength = Math.hypot(bx - x, by - y);
    const cosine = ((ax - x) * (bx - x) + (ay - y) * (by - y)) / (inLength * outLength);
    if (cosine >= -0.5 || cosine < -0.999999) {
      result.push(points[i]);
      continue;
    }
    const cut = Math.min(Math.min(inLength, outLength) * 0.25, tolerance * 2) * strength;
    const before = [x + (ax - x) * cut / inLength, y + (ay - y) * cut / inLength];
    const after = [x + (bx - x) * cut / outLength, y + (by - y) * cut / outLength];
    result.push(before);
    // Subdivide the rounded corner with a quadratic Bézier passing near the traced vertex.
    result.push([(before[0] + 2 * x + after[0]) / 4, (before[1] + 2 * y + after[1]) / 4]);
    result.push(after);
  }
  return result;
}

function triangulate(rings) {
  const points = rings.flat();
  const flat = points.flat();
  const holes = [];
  for (let i = 1, offset = rings[0].length; i < rings.length; offset += rings[i++].length) holes.push(offset);
  const indices = earcut(flat, holes);
  if (!indices.length || deviation(flat, holes, 2, indices) > 1e-6) return null;
  // Earcut can discard collapsed segments. Require one cap edge for each wall edge.
  const edgeCounts = new Map();
  const key = (a, b) => Math.min(a, b) * points.length + Math.max(a, b);
  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = indices.slice(i, i + 3);
    for (const edge of [key(a, b), key(b, c), key(c, a)]) edgeCounts.set(edge, (edgeCounts.get(edge) ?? 0) + 1);
  }
  let first = 0;
  for (const ring of rings) {
    for (let j = 0; j < ring.length; j++) {
      if (edgeCounts.get(key(first + j, first + (j + 1) % ring.length)) !== 1) return null;
    }
    first += ring.length;
  }
  return { points, indices };
}

export function extrudeVector(mask, width, height, step, bottom, top, smoothing) {
  return extrudeContours(traceContours(mask, width, height), step, bottom, top, smoothing);
}

export function extrudePerforatedBase(perimeter, cutMask, width, height, step, top, smoothing) {
  const outer = perimeter.map(([x, y]) => [x / step, y / step]);
  const holes = traceContours(cutMask, width, height).map(ring => ring.reverse());
  return extrudeContours([outer, ...holes], step, 0, top, smoothing, outer);
}

function extrudeContours(loops, step, bottom, top, smoothing, fixedRing) {
  const positions = [], triangles = [];
  const tolerance = Math.max(0.72, Math.min(2.5, 0.035 / step));
  const strength = Math.max(0, Math.min(1, smoothing / 100));
  for (const { points: shell, holes } of groupContours(loops)) {
    const rawRings = [shell, ...holes];
    const optimized = rawRings.map(ring => ring === fixedRing ? ring : soften(simplify(ring, tolerance), strength, tolerance));
    let rings = optimized, cap = triangulate(rings);
    if (!cap) {
      rings = rawRings.map(ring => ring === fixedRing ? ring : simplify(ring, 0.01));
      cap = triangulate(rings);
    }
    if (!cap) throw new Error('矢量轮廓存在相交或退化的边界，无法生成封闭网格。');
    const offset = positions.length / 3;
    for (const [x, y] of cap.points) positions.push(x * step, y * step, bottom, x * step, y * step, top);
    for (let i = 0; i < cap.indices.length; i += 3) {
      const [a, b, c] = cap.indices.slice(i, i + 3).map(index => offset + 2 * index);
      triangles.push(a, c, b, a + 1, b + 1, c + 1);
    }
    let start = offset;
    for (const ring of rings) {
      for (let i = 0; i < ring.length; i++) {
        const a = start + 2 * i, b = start + 2 * ((i + 1) % ring.length);
        triangles.push(a, b, b + 1, a, b + 1, a + 1);
      }
      start += ring.length * 2;
    }
  }
  return { positions, triangles };
}
