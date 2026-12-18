import assert from 'node:assert/strict';
import test from 'node:test';
import { defaults, maxImageBytes } from '../js/archive.js';
import { batchFilename, exportBatch } from '../js/batch-export.js';
import { readImageFile, prepareImage } from '../js/image-processing.js';

test('批量文件名移除路径字符并避免大小写和编号冲突', () => {
  const used = new Set();
  assert.equal(batchFilename('花.png', used), '花.3mf');
  assert.equal(batchFilename('花 (2).png', used), '花 (2).3mf');
  assert.equal(batchFilename('花.jpg', used), '花 (3).3mf');
  assert.equal(batchFilename('../A.png', used), '.._A.3mf');
  assert.equal(batchFilename('../a.webp', used), '.._a (2).3mf');
});

test('图片读取按单图规则校验类型和大小', async () => {
  const file = { name: '花.PNG', type: '', size: 1, arrayBuffer: async () => Uint8Array.of(1).buffer };
  assert.equal((await readImageFile(file)).type, 'image/png');
  await assert.rejects(readImageFile({ ...file, name: 'a.txt' }), /PNG/);
  await assert.rejects(readImageFile({ ...file, size: maxImageBytes + 1 }), /20 MB/);
});

test('批量固定参数、继续处理失败图片，并可取消保留已完成文件', async t => {
  const canvases = [];
  t.mock.method(globalThis, 'setTimeout', callback => { callback(); });
  t.after(() => { delete globalThis.createImageBitmap; delete globalThis.document; });
  globalThis.createImageBitmap = async blob => {
    const [code] = new Uint8Array(await blob.arrayBuffer());
    if (code === 2) throw new Error('损坏图片');
    return { width: 4, height: 2, code, close() {} };
  };
  globalThis.document = { createElement() {
    const canvas = { width: 0, height: 0, code: 0, getContext() { return {
      drawImage(source) { canvas.code = source.code; },
      getImageData() {
        const data = new Uint8ClampedArray(canvas.width * canvas.height * 4).fill(255);
        if (canvas.code === 1) data[0] = data[1] = data[2] = 0;
        return { data };
      },
    }; } };
    canvases.push(canvas);
    return canvas;
  } };
  const file = (name, code) => ({ name, type: 'image/png', size: 1, arrayBuffer: async () => Uint8Array.of(code).buffer });
  const files = [file('花.png', 1), file('损坏.png', 2), file('空白.png', 0), file('花.jpg', 1)];
  const settings = { ...defaults, processingResolution: 0, modelSmoothing: 0 };
  const result = await exportBatch(files, settings, () => { settings.threshold = 0; }, () => false);
  assert.equal(result.success, 2);
  assert.match(result.results[1].error, /损坏/);
  assert.match(result.results[2].error, /有效线条/);
  assert.equal(result.results[3].output, '花 (2).3mf');
  assert.ok(result.archive.size > 0);
  assert.ok(canvases.every(canvas => canvas.width === 1 && canvas.height === 1));
  let cancel = false;
  const cancelled = await exportBatch(files, { ...defaults, processingResolution: 0 }, progress => {
    if (progress.status === 'done') cancel = true;
  }, () => cancel);
  assert.equal(cancelled.cancelled, true);
  assert.equal(cancelled.results.length, 1);
  assert.equal(cancelled.success, 1);
  const empty = await exportBatch(files, defaults, () => {}, () => true);
  assert.equal(empty.archive, null);
  const canvas = document.createElement('canvas');
  const image = prepareImage({ width: 100, height: 50, buffer: { code: 1 } }, 640, canvas);
  assert.equal(image.width, 640);
  assert.equal(image.height, 320);
});
