const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const signatures = { local: 0x04034b50, central: 0x02014b50, end: 0x06054b50 };
const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

function header(size, signature) {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, signature, true);
  return { bytes, view };
}

export function zip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  let centralLength = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const data = typeof content === 'string' ? encoder.encode(content) : content;
    const checksum = crc32(data);
    const record = header(30, signatures.local);
    record.view.setUint16(4, 20, true);
    record.view.setUint16(6, 0x800, true);
    record.view.setUint16(12, 33, true);
    record.view.setUint32(14, checksum, true);
    record.view.setUint32(18, data.length, true);
    record.view.setUint32(22, data.length, true);
    record.view.setUint16(26, nameBytes.length, true);
    local.push(record.bytes, nameBytes, data);

    const directory = header(46, signatures.central);
    directory.view.setUint16(4, 20, true);
    directory.bytes.set(record.bytes.subarray(4, 30), 6);
    directory.view.setUint32(42, offset, true);
    central.push(directory.bytes, nameBytes);
    offset += 30 + nameBytes.length + data.length;
    centralLength += 46 + nameBytes.length;
  }
  const end = header(22, signatures.end);
  const count = central.length / 2;
  end.view.setUint16(8, count, true);
  end.view.setUint16(10, count, true);
  end.view.setUint32(12, centralLength, true);
  end.view.setUint32(16, offset, true);
  return new Blob([...local, ...central, end.bytes], { type: 'application/zip' });
}

function readProjectZip(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files = new Map();
  const end = bytes.length - 22;
  if (end < 0 || view.getUint32(end, true) !== signatures.end) throw new Error('工程文件不完整。');
  const limit = view.getUint32(end + 16, true);
  if (limit >= end || limit + view.getUint32(end + 12, true) !== end) throw new Error('工程目录损坏。');
  let offset = 0;
  while (offset < limit) {
    if (offset + 30 > limit || view.getUint32(offset, true) !== signatures.local) throw new Error('工程文件格式不正确。');
    const flags = view.getUint16(offset + 6, true);
    const method = view.getUint16(offset + 8, true);
    const length = view.getUint32(offset + 18, true);
    const nameLength = view.getUint16(offset + 26, true);
    const start = offset + 30 + nameLength + view.getUint16(offset + 28, true);
    if (flags & ~0x800 || method || start + length > limit || files.size >= 2) throw new Error('工程文件的数据格式不受支持。');
    const name = decoder.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    if (files.has(name)) throw new Error('工程文件有重复条目。');
    const data = bytes.subarray(start, start + length);
    if (crc32(data) !== view.getUint32(offset + 14, true)) throw new Error('工程文件校验失败。');
    files.set(name, data);
    offset = start + length;
  }
  return files;
}

export const imageTypes = ['image/png', 'image/jpeg', 'image/webp'];
export const maxImageBytes = 20 * 1024 * 1024;
export const baseShapes = ['outline', 'rectangle', 'circle', 'octagon', 'none'];
export const resolutionTiers = [0, 640, 1024, 2048];
export const modelModes = ['raster', 'vector'];
export const defaults = Object.freeze({ threshold: 150, smoothing: 0, processingResolution: 2048, invert: false, size: 60, base: 1.6, height: 1.2, baseShape: 'rectangle', wireWidth: 0, outlineExpansion: 1, edgeWire: false, edgeInset: 0, artworkClearance: 0, modelSmoothing: 60, modelMode: 'raster' });
export const limits = { threshold: [0, 255], smoothing: [0, 4], size: [10, 300], base: [0, 20], height: [0.1, 20], wireWidth: [0, 5], outlineExpansion: [0, 30], edgeInset: [0, 30], artworkClearance: [0, 30], modelSmoothing: [0, 100] };

export function newProject() {
  return { name: '未命名掐丝', source: null, settings: { ...defaults }, strokes: [], colors: [], holePoints: [] };
}

function validPoint(point) {
  return Array.isArray(point) && point.length === 2 &&
    point.every(value => Number.isFinite(value) && value >= 0 && value <= 1);
}

export function packProject(project) {
  const { source, ...state } = project;
  const manifest = { ...state, format: 'enamel-filigree', version: 1, source: null };
  if (source) manifest.source = { name: source.name, type: source.type };
  const files = { 'project.json': JSON.stringify(manifest) };
  if (source) files['original-image'] = source.bytes;
  return zip(files);
}

export function unpackProject(bytes) {
  const files = readProjectZip(bytes);
  const manifest = files.get('project.json');
  if (!manifest || manifest.length > 10 * 1024 * 1024) throw new Error('缺少有效的工程数据。');
  const { format, version, name, source, settings: storedSettings, strokes, colors, holePoints = [] } = JSON.parse(decoder.decode(manifest));
  const { smoothing, baseShape, wireWidth, outlineExpansion, edgeWire, edgeInset, artworkClearance, modelSmoothing } = defaults;
  const { highResolution, ...stored } = storedSettings ?? {};
  const settings = { smoothing, baseShape, wireWidth, outlineExpansion, edgeWire, edgeInset, artworkClearance, modelSmoothing,
    modelMode: defaults.modelMode, processingResolution: highResolution === true ? 640 : 0, ...stored };
  if (format !== 'enamel-filigree' || version !== 1) throw new Error('此工程版本不受支持。');
  const validSettings = baseShapes.includes(settings.baseShape) && typeof settings.invert === 'boolean' && typeof settings.edgeWire === 'boolean' &&
    resolutionTiers.includes(settings.processingResolution) && modelModes.includes(settings.modelMode) &&
    Object.entries(limits).every(([key, [min, max]]) => Number.isFinite(settings[key]) && settings[key] >= min && settings[key] <= max);
  if (typeof name !== 'string' || name.length > 80 || !validSettings ||
      !Array.isArray(strokes) || !Array.isArray(colors)) throw new Error('工程参数不正确。');
  let pointCount = 0;
  for (const stroke of strokes) {
    if (!stroke || !Array.isArray(stroke.points) || !stroke.points.length ||
        !stroke.points.every(validPoint)) throw new Error('工程中的笔画记录不正确。');
    if (stroke.tool === 'text') {
      if (stroke.points.length !== 1 || typeof stroke.text !== 'string' || !stroke.text.trim() ||
          stroke.text.length > 64 || !Number.isInteger(stroke.fontSize) || stroke.fontSize < 8 || stroke.fontSize > 160) {
        throw new Error('工程中的文字记录不正确。');
      }
    } else if (!['draw', 'erase', 'rectangle', 'circle'].includes(stroke.tool) ||
        !Number.isFinite(stroke.brush) || stroke.brush < 1 || stroke.brush > 24 ||
        (['rectangle', 'circle'].includes(stroke.tool) && stroke.points.length !== 2)) {
      throw new Error('工程中的笔画记录不正确。');
    }
    pointCount += stroke.points.length;
  }
  if (pointCount > 250000 || colors.length > 10000 ||
      !colors.every(entry => entry && validPoint(entry.point) && /^#[0-9a-f]{6}$/i.test(entry.color))) {
    throw new Error('工程中的编辑记录不正确或过大。');
  }
  if (!Array.isArray(holePoints) || holePoints.length > 10000 || !holePoints.every(validPoint)) {
    throw new Error('工程中的通孔选择不正确。');
  }
  const image = files.get('original-image');
  if (source === null && !image && !strokes.length && !colors.length && !holePoints.length) {
    return { name, source: null, settings, strokes, colors, holePoints };
  }
  if (!source || typeof source.name !== 'string' || !imageTypes.includes(source.type) ||
      !image?.length || image.length > maxImageBytes) throw new Error('缺少有效的原始线稿。');
  return { name, source: { name: source.name, type: source.type, bytes: image }, settings, strokes, colors, holePoints };
}
