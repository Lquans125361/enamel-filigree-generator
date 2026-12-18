import { zip } from './archive.js';
import { thresholdImage, smoothLineMask, makeModel, make3mf } from './artwork.js';
import { readImageFile, decodeSource, prepareImage } from './image-processing.js';

export function batchFilename(name, used) {
  const stem = name.replace(/\.[^.]+$/, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || '未命名掐丝';
  let candidate = `${stem}.3mf`;
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) candidate = `${stem} (${suffix++}).3mf`;
  used.add(candidate.toLowerCase());
  return candidate;
}

// 逐张释放图像画布，只保留导出文件；每张之间让出主线程以响应取消操作
export async function exportBatch(files, settings, onProgress, shouldCancel) {
  const fixedSettings = { ...settings };
  const entries = Object.create(null);
  const used = new Set();
  const results = [];
  let success = 0;
  for (const file of files) {
    await new Promise(resolve => setTimeout(resolve, 0));
    if (shouldCancel()) break;
    onProgress({ index: results.length, total: files.length, name: file.name, status: 'processing' });
    let source;
    let buffer;
    try {
      source = await decodeSource(await readImageFile(file));
      if (shouldCancel()) break;
      buffer = document.createElement('canvas');
      const image = prepareImage(source, fixedSettings.processingResolution, buffer);
      let mask = thresholdImage(image.rgba, fixedSettings.threshold, fixedSettings.invert);
      mask = smoothLineMask(mask, image.width, image.height, fixedSettings.smoothing);
      if (!mask.includes(1)) throw new Error('未识别到有效线条，请检查图片或阈值。');
      const model = makeModel(mask, image.width, image.height, fixedSettings);
      const name = batchFilename(file.name, used);
      entries[name] = new Uint8Array(await make3mf(model).arrayBuffer());
      success++;
      results.push({ name: file.name, output: name });
    } catch (error) {
      results.push({ name: file.name, error: error.message });
    } finally {
      if (source) source.buffer.width = source.buffer.height = 1;
      if (buffer) buffer.width = buffer.height = 1;
    }
    onProgress({ index: results.length, total: files.length, ...results.at(-1), status: 'done' });
  }
  const cancelled = shouldCancel();
  if (success) {
    entries['处理结果.txt'] = `成功 ${success}，失败 ${results.length - success}，未处理 ${files.length - results.length}\n` +
      results.map(item => item.error ? `${item.name}：失败，${item.error}` : `${item.name} → ${item.output}`).join('\n');
  }
  return { archive: success ? zip(entries) : null, results, success, cancelled };
}
