import { resolutionTiers, imageTypes, maxImageBytes } from './archive.js';

// 单图和批量使用相同的读取、缩放流程，保证同一参数得到相同模型
export async function readImageFile(file) {
  const extensions = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
  const type = imageTypes.includes(file.type) ? file.type : extensions[file.name.split('.').pop().toLowerCase()];
  if (!imageTypes.includes(type)) throw new Error('请选择 PNG、JPG 或 WebP 图片。');
  if (file.size > maxImageBytes) throw new Error('图片最大为 20 MB。');
  return { name: file.name, type, bytes: new Uint8Array(await file.arrayBuffer()) };
}

export async function decodeSource(source) {
  const bitmap = await createImageBitmap(new Blob([source.bytes], { type: source.type }));
  try {
    const ratio = Math.min(1, resolutionTiers.at(-1) / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * ratio));
    const height = Math.max(1, Math.round(bitmap.height * ratio));
    const buffer = document.createElement('canvas');
    buffer.width = width;
    buffer.height = height;
    const context = buffer.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, width, height);
    return { width: bitmap.width, height: bitmap.height, buffer };
  } finally {
    bitmap.close();
  }
}

export function prepareImage(source, resolution, buffer) {
  const longest = Math.max(source.width, source.height);
  const target = resolution || Math.min(420, longest);
  const width = Math.max(1, Math.round(source.width * target / longest));
  const height = Math.max(1, Math.round(source.height * target / longest));
  buffer.width = width;
  buffer.height = height;
  const context = buffer.getContext('2d');
  context.imageSmoothingQuality = 'high';
  context.drawImage(source.buffer, 0, 0, width, height);
  return { width, height, rgba: context.getImageData(0, 0, width, height).data, brushScale: target / Math.min(420, longest) };
}
