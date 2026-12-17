import assert from 'node:assert/strict';
import test from 'node:test';
import { newProject, packProject, unpackProject } from '../js/archive.js';
import { applyStroke, findRegions, make3mf, makeModel, smoothLineMask } from '../js/artwork.js';
import { wheelZoom, zoomAtPointer } from '../js/viewport-controls.js';

test('滚轮缩放遵循方向、灵敏度与上下限', () => {
  const settings = { wheelEnabled: true, wheelDirection: 'forward', wheelSensitivity: 100 };
  const up = { deltaMode: 0, deltaY: -100 };
  assert.ok(wheelZoom(1, up, settings, 8) > 1);
  assert.ok(wheelZoom(1, { ...up, deltaY: 100 }, settings, 8) < 1);
  assert.ok(wheelZoom(1, up, { ...settings, wheelDirection: 'reverse' }, 8) < 1);
  assert.ok(wheelZoom(1, up, { ...settings, wheelSensitivity: 200 }, 8) > wheelZoom(1, up, settings, 8));
  assert.equal(wheelZoom(1, up, { ...settings, wheelEnabled: false }, 8), 1);
  assert.equal(wheelZoom(7.9, up, settings, 8), 8);
  assert.equal(wheelZoom(0.36, { ...up, deltaY: 100 }, settings, 8), 0.35);
});

test('线稿缩放后鼠标仍指向同一个图稿位置', () => {
  const rect = { left: 50, top: 30, width: 300, height: 240 };
  const view = { zoom: 1.5, x: 20, y: -15 };
  const next = zoomAtPointer(view, 3, rect, 110, 210);
  assert.deepEqual(next, { zoom: 3, x: 110, y: -75 });
  const doubledRect = { left: -10, top: -150, width: 600, height: 480 };
  assert.deepEqual(zoomAtPointer(next, view.zoom, doubledRect, 110, 210), view);
});

test('工程存档可恢复原图字节、参数、笔画与配色', async () => {
  const project = newProject();
  project.name = '测试 · 八瓣花';
  project.source = { name: '图稿.png', type: 'image/png', bytes: Uint8Array.of(137, 80, 78, 71) };
  project.settings.size = 81.2;
  project.settings.smoothing = 3;
  project.settings.baseShape = 'octagon';
  project.settings.wireWidth = 0.8;
  project.settings.modelSmoothing = 85;
  project.settings.processingResolution = 2048;
  project.holePoints = [[0.5, 0.5]];
  project.settings.modelMode = 'vector';
  project.strokes = [{ tool: 'draw', brush: 5, points: [[0.2, 0.2], [0.4, 0.4]] }];
  project.colors = [{ point: [0.5, 0.5], color: '#e79272' }];
  const bytes = new Uint8Array(await packProject(project).arrayBuffer());
  assert.deepEqual(unpackProject(bytes), project);
  bytes[bytes.indexOf(137)] ^= 1;
  assert.throws(() => unpackProject(bytes), /校验失败/);
});

test('选择通孔会移除底板上下表面同一区域，取消后恢复', () => {
  const width = 40;
  const mask = Uint8Array.from({ length: width ** 2 }, (_, i) => {
    const x = i % width, y = Math.floor(i / width);
    return Number(x >= 8 && x < 32 && y >= 8 && y < 32 &&
      (x < 10 || x >= 30 || y < 10 || y >= 30));
  });
  function coversCenter(mesh, z, x, y) {
    const side = (a, b) => (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]);
    for (let i = 0; i < mesh.triangles.length; i += 3) {
      const [a, b, c] = mesh.triangles.slice(i, i + 3).map(index => mesh.positions.slice(index * 3, index * 3 + 3));
      if (a[2] !== z || b[2] !== z || c[2] !== z) continue;
      const signs = [side(a, b), side(b, c), side(c, a)];
      if (signs.every(value => value >= 0) || signs.every(value => value <= 0)) return true;
    }
    return false;
  }
  for (const baseShape of ['rectangle', 'circle', 'octagon', 'outline']) {
    for (const modelMode of ['raster', 'vector']) {
      const settings = { size: 40, base: 2, height: 1, baseShape, modelMode };
      const solid = makeModel(mask, width, width, settings);
      const drilled = makeModel(mask, width, width, settings, [[0.5, 0.5]]);
      for (const z of [0, 2]) {
        assert.ok(coversCenter(solid.parts[0], z, solid.width / 2, solid.height / 2));
        assert.ok(!coversCenter(drilled.parts[0], z, drilled.width / 2, drilled.height / 2));
      }
      assert.deepEqual(drilled.parts[1].triangles, solid.parts[1].triangles);
    }
  }
});

test('矩形与圆描出可填色的封闭区域，绘制记录可以回读', async () => {
  const width = 100, height = 80;
  const mask = new Uint8Array(width * height);
  const project = newProject();
  project.source = { name: '线稿.png', type: 'image/png', bytes: Uint8Array.of(137, 80, 78, 71) };
  project.strokes = [
    { tool: 'rectangle', brush: 3, points: [[0.06, 0.15], [0.38, 0.48]] },
    { tool: 'circle', brush: 3, points: [[0.72, 0.58], [0.86, 0.58]] },
    { tool: 'text', text: '小羊 2027', fontSize: 28, points: [[0.4, 0.25]] },
  ];
  for (const entry of project.strokes.slice(0, 2)) applyStroke(mask, width, height, entry);
  assert.equal(findRegions(mask, width, height).regions.filter(region => !region.exterior).length, 2);
  assert.deepEqual(unpackProject(new Uint8Array(await packProject(project).arrayBuffer())), project);
});

test('矢量模式把带孔轮廓挤成封闭网格并保留贯通孔', () => {
  const width = 36;
  const mask = Uint8Array.from({ length: width ** 2 }, (_, index) => {
    const x = index % width, y = Math.floor(index / width);
    return Number(x >= 4 && x < 32 && y >= 4 && y < 32 && !(x >= 12 && x < 24 && y >= 12 && y < 24));
  });
  const settings = { size: 36, base: 0, height: 1, modelSmoothing: 60 };
  const raster = makeModel(mask, width, width, settings).parts[0];
  const { positions, triangles } = makeModel(mask, width, width, { ...settings, modelMode: 'vector' }).parts[0];
  assert.ok(triangles.length < raster.triangles.length);
  const edges = new Map();
  let topArea = 0;
  for (let i = 0; i < triangles.length; i += 3) {
    const face = triangles.slice(i, i + 3);
    for (let j = 0; j < 3; j++) {
      const a = face[j], b = face[(j + 1) % 3];
      const key = a < b ? `${a}/${b}` : `${b}/${a}`;
      const edge = edges.get(key) ?? { count: 0, orientation: 0 };
      edge.count++;
      edge.orientation += a < b ? 1 : -1;
      edges.set(key, edge);
    }
    const [a, b, c] = face.map(index => positions.slice(index * 3, index * 3 + 3));
    if (a[2] !== 1 || b[2] !== 1 || c[2] !== 1) continue;
    const area = ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
    assert.ok(area > 0);
    topArea += area;
  }
  assert.ok([...edges.values()].every(edge => edge.count === 2 && edge.orientation === 0));
  assert.ok(Math.abs(topArea - (28 ** 2 - 12 ** 2)) < 40);
});

test('旧高分辨率开关迁移为 640 px 档位', async () => {
  const project = newProject();
  delete project.settings.processingResolution;
  project.settings.highResolution = true;
  const reopened = unpackProject(new Uint8Array(await packProject(project).arrayBuffer()));
  assert.equal(reopened.settings.processingResolution, 640);
});

test('高分辨率网格的合并区域和相邻像素共用封闭接缝', () => {
  const width = 1024;
  const mask = new Uint8Array(width * 32);
  for (let y = 0; y < 16; y++) mask.fill(1, y * width, y * width + 20);
  mask[16 * width + 20] = 1;
  const { triangles } = makeModel(mask, width, 32, { size: 60, base: 0, height: 1, modelSmoothing: 100 }).parts[0];
  const edges = new Map();
  for (let i = 0; i < triangles.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const a = triangles[i + j], b = triangles[i + (j + 1) % 3];
      const key = a < b ? `${a}/${b}` : `${b}/${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  assert.ok([...edges.values()].every(count => count === 2));
});

test('模型平滑调整栅格台阶的顶点，保留墙高与封闭网格的三角面连接', () => {
  const mask = Uint8Array.from([
    1, 1, 0, 0,
    1, 1, 1, 0,
    0, 1, 1, 1,
    0, 0, 1, 1,
  ]);
  const settings = { size: 12, base: 0, height: 1.2 };
  const plain = makeModel(mask, 4, 4, settings).parts[0];
  const smooth = makeModel(mask, 4, 4, { ...settings, modelSmoothing: 100 }).parts[0];
  const heights = part => part.positions.filter((_, index) => index % 3 === 2);
  assert.notDeepEqual(smooth.positions, plain.positions);
  assert.deepEqual(smooth.triangles, plain.triangles);
  assert.deepEqual(heights(smooth), heights(plain));
  assert.equal(wheelZoom(9.9, { deltaMode: 0, deltaY: -100 },
    { wheelEnabled: true, wheelDirection: 'forward', wheelSensitivity: 100 }, 10), 10);
});

test('旧工程打开时默认关闭平滑', async () => {
  const project = newProject();
  delete project.settings.smoothing;
  delete project.settings.baseShape;
  delete project.settings.wireWidth;
  const reopened = unpackProject(new Uint8Array(await packProject(project).arrayBuffer()));
  assert.equal(reopened.settings.smoothing, 0);
  assert.equal(reopened.settings.baseShape, 'rectangle');
  assert.equal(reopened.settings.wireWidth, 0);
});

test('底板轮廓与线宽改变打印网格，无底板时掐丝落在 Z=0', () => {
  const mask = new Uint8Array(40 * 40);
  for (let y = 10; y < 30; y++) mask[y * 40 + 20] = 1;
  const settings = { size: 20, base: 2, height: 1 };
  const rectangle = makeModel(mask, 40, 40, settings);
  const outline = makeModel(mask, 40, 40, { ...settings, baseShape: 'outline' });
  assert.ok(outline.width < rectangle.width);
  for (const [shape, sides] of [['circle', 96], ['octagon', 8]]) {
    const model = makeModel(mask, 40, 40, { ...settings, baseShape: shape });
    assert.equal(model.parts[0].positions.length, sides * 6);
  }
  const noBase = makeModel(mask, 40, 40, { ...settings, baseShape: 'none', wireWidth: 2 });
  assert.deepEqual(noBase.parts.map(part => part.name), ['掐丝墙']);
  assert.ok(noBase.width > 0.5);
  assert.equal(Math.min(...noBase.parts[0].positions.filter((_, i) => i % 3 === 2)), 0);
});

test('贴合底板支持零外扩，封闭边缘墙按毫米内缩', () => {
  const mask = Uint8Array.from([
    0, 0, 0, 0, 0,
    0, 1, 1, 1, 0,
    0, 1, 0, 1, 0,
    0, 1, 1, 1, 0,
    0, 0, 0, 0, 0,
  ]);
  const settings = { size: 10, base: 2, height: 1, baseShape: 'outline' };
  assert.equal(makeModel(mask, 5, 5, { ...settings, outlineExpansion: 0 }).width, 6);
  assert.equal(makeModel(mask, 5, 5, { ...settings, outlineExpansion: 2 }).width, 10);
  const edge = makeModel(mask, 5, 5, { ...settings, baseShape: 'rectangle', edgeWire: true, edgeInset: 1, wireWidth: 1 }).parts[1];
  assert.equal(edge.name, '边缘掐丝');
  const x = edge.positions.filter((_, i) => i % 3 === 0);
  assert.equal(Math.max(...x) - Math.min(...x), 12);
  const edges = new Map();
  for (let i = 0; i < edge.triangles.length; i += 3) {
    const a = edge.triangles.slice(i, i + 3);
    for (let j = 0; j < 3; j++) {
      const key = [a[j], a[(j + 1) % 3]].sort().join(',');
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  assert.ok([...edges.values()].every(count => count === 2));
});

test('线稿平滑修整凹口并保留独立的单像素斜线', () => {
  const mask = Uint8Array.from([
    0, 0, 0, 0, 0, 0,
    0, 1, 0, 1, 0, 0,
    0, 1, 1, 1, 0, 1,
    0, 0, 0, 0, 1, 0,
    0, 0, 0, 0, 0, 1,
  ]);
  const smoothed = smoothLineMask(mask, 6, 5, 1);
  assert.equal(mask[8], 0);
  assert.equal(smoothed[8], 1);
  assert.equal(smoothed[22], 1);
});

test('补线关闭开口，掐丝网格与底板对齐并封闭', async () => {
  const mask = Uint8Array.from([
    0, 0, 0, 0, 0,
    0, 1, 0, 1, 0,
    0, 1, 0, 1, 0,
    0, 1, 1, 1, 0,
    0, 0, 0, 0, 0,
  ]);
  assert.equal(findRegions(mask, 5, 5).regions.filter(region => !region.exterior).length, 0);
  applyStroke(mask, 5, 5, { tool: 'draw', brush: 1, points: [[0.5, 0.25]] });
  assert.equal(findRegions(mask, 5, 5).regions.filter(region => !region.exterior).length, 1);
  const model = makeModel(mask, 5, 5, { size: 60, base: 2, height: 1 });
  assert.deepEqual(model.parts.map(part => part.name), ['底板', '掐丝墙']);
  for (const part of model.parts) {
    const edges = new Map();
    for (let i = 0; i < part.triangles.length; i += 3) {
      const [a, b, c] = part.triangles.slice(i, i + 3);
      for (const [start, end] of [[a, b], [b, c], [c, a]]) {
        const edge = start < end ? [start, end].join(',') : [end, start].join(',');
        edges.set(edge, (edges.get(edge) ?? 0) + 1);
      }
    }
    assert.ok([...edges.values()].every(count => count === 2));
  }
  const coordinates = part => part.positions.filter((_, index) => index % 3 === 2);
  assert.equal(Math.max(...coordinates(model.parts[0])), Math.min(...coordinates(model.parts[1])));
  const archive = new TextDecoder().decode(await make3mf(model).arrayBuffer());
  assert.match(archive, /3D\/3dmodel\.model/);
  assert.match(archive, /<build><item objectid="3"\/><\/build>/);
});
