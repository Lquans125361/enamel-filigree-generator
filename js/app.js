import { decodeSource, prepareImage, readImageFile } from './image-processing.js';
import { exportBatch } from './batch-export.js';
import { baseShapes, defaults, limits, modelModes, newProject, packProject, resolutionTiers, unpackProject } from './archive.js';
import { applyStroke, findRegions, isShapeTool, make3mf, makeModel, pointIndex, smoothLineMask, thresholdImage } from './artwork.js';
import { createModelPreview } from './model-preview.js';
import { operationSettings, wheelZoom, zoomAtPointer } from './viewport-controls.js';
import { defaultRecipes, readRecipes, writeRecipes, sameSettings } from './recipes.js';

const el = id => document.getElementById(id);
const art = el('art');
const stage = art.parentElement;
const brushOutline = el('brush-outline');
const modelCanvas = el('model');
const canvas = art.getContext('2d');
const readOperationSettings = operationSettings(el('operation-dialog'), el('operation-settings'), settings => {
  preview?.setGridSize(settings.gridWidth, settings.gridLength);
});
const centeredArt = { zoom: 1, x: 0, y: 0 };
const settingsInputs = [...document.querySelectorAll('[data-setting]')];
const tools = [...document.querySelectorAll('[data-tool]')];
const defaultName = newProject().name;
let project = newProject();
let recipes = defaultRecipes();
let recipeNotice = '';
try {
  recipes = readRecipes(localStorage);
} catch (error) {
  recipeNotice = `无法读取本地配方，已使用默认参数。${error.message}`;
}
project.settings = { ...recipes.items.find(item => item.id === recipes.selectedId).settings };
let projectParameters = false;
let image = null;
let sourceImage = null;
let revision = 0;
let savedRevision = 0;
let loadToken = 0;
let tool = 'inspect';
let view = 'art';
let inspection = -1;
let stroke;
let shapeBeforeDrag;
let textCanvas;
let mask;
let segmentation;
let cachedModel;
let preview;
let undo = [];
let artViewport = centeredArt;
let modelZoom = 1;
let pan;

function message(text, error = false) {
  el('message').textContent = text;
  el('message').dataset.error = String(error);
}

function updateSaveState() {
  el('save-state').textContent = revision === savedRevision ? '无未保存的更改' : '有未保存的更改';
}

function changed() {
  revision++;
  updateSaveState();
}

function allowReplace() {
  return revision === savedRevision || confirm('当前工程有未保存的更改。要放弃这些更改吗？');
}

window.addEventListener('beforeunload', event => {
  if (revision === savedRevision) return;
  event.preventDefault();
  event.returnValue = '';
});

function updateSettingsUI() {
  el('project-name').value = project.name;
  for (const input of settingsInputs) {
    const value = project.settings[input.dataset.setting];
    if (input.type === 'checkbox') input.checked = value;
    else input.value = value;
  }
  updateLineOutputs();
  updateRecipeUI();
}

function currentRecipe() {
  return recipes.items.find(item => item.id === recipes.selectedId);
}

function updateRecipeUI() {
  el('recipe-select').replaceChildren(...recipes.items.map(item => new Option(item.name, item.id)));
  el('recipe-select').value = recipes.selectedId;
  const modified = !sameSettings(project.settings, currentRecipe().settings);
  el('recipe-update').disabled = !modified;
  el('recipe-delete').disabled = recipes.items.length === 1;
  el('recipe-status').textContent = projectParameters
    ? '当前使用工程参数；可另存为配方或更新所选配方。'
    : modified ? '参数已修改，尚未更新到配方。' : '已加载配方；下次打开自动恢复。';
}

// 先写入本地存储，成功后才更新界面，避免保存失败却显示已保存
function saveRecipes(next) {
  try {
    writeRecipes(localStorage, next);
    recipes = next;
    return true;
  } catch (error) {
    message(`无法保存配方。${error.message}`, true);
    return false;
  }
}

function updateRecipe() {
  const next = { ...recipes, items: recipes.items.map(item => item.id === recipes.selectedId
    ? { ...item, settings: { ...project.settings } } : item) };
  if (!saveRecipes(next)) return false;
  projectParameters = false;
  updateRecipeUI();
  message('已更新配方。');
  return true;
}

function applyRecipe() {
  loadToken++;
  project.settings = { ...currentRecipe().settings };
  projectParameters = false;
  stroke = null;
  shapeBeforeDrag = null;
  undo = [];
  updateImageResolution();
  updateSettingsUI();
  changed();
  rebuild();
  if (image) showRegions();
}

el('recipe-update').addEventListener('click', updateRecipe);
el('recipe-save-as').addEventListener('click', () => {
  el('recipe-name').value = '';
  el('recipe-name-error').textContent = '';
  el('recipe-dialog').showModal();
  el('recipe-name').focus();
});
el('recipe-cancel').addEventListener('click', () => el('recipe-dialog').close());
el('recipe-form').addEventListener('submit', event => {
  event.preventDefault();
  const trimmed = el('recipe-name').value.trim();
  if (!trimmed || trimmed.length > 80) {
    el('recipe-name-error').textContent = '配方名称不能为空，且最多 80 个字。';
    return;
  }
  if (recipes.items.some(item => item.name === trimmed)) {
    el('recipe-name-error').textContent = '已有同名配方，请使用其他名称。';
    return;
  }
  const item = { id: crypto.randomUUID(), name: trimmed, settings: { ...project.settings } };
  if (!saveRecipes({ selectedId: item.id, items: [...recipes.items, item] })) return;
  projectParameters = false;
  updateRecipeUI();
  el('recipe-dialog').close();
  message(`已保存配方「${trimmed}」。`);
});
el('recipe-select').addEventListener('change', event => {
  const selectedId = event.target.value;
  el('recipe-select').value = recipes.selectedId;
  if (!sameSettings(project.settings, currentRecipe().settings)) {
    if (confirm('当前参数尚未保存到所选配方。是否先更新该配方？')) {
      if (!updateRecipe()) return;
    } else if (!confirm('放弃当前参数调整并切换配方？')) return;
  }
  if (!saveRecipes({ ...recipes, selectedId })) return;
  applyRecipe();
  message(`已加载配方「${currentRecipe().name}」。`);
});
el('recipe-delete').addEventListener('click', () => {
  if (recipes.items.length === 1 || !confirm(`删除配方「${currentRecipe().name}」并加载第一份可用配方？当前参数调整将被放弃。`)) return;
  const items = recipes.items.filter(item => item.id !== recipes.selectedId);
  if (!saveRecipes({ selectedId: items[0].id, items })) return;
  applyRecipe();
  message('已删除配方并加载可用配方。');
});

function updateLineOutputs() {
  el('threshold-value').value = project.settings.threshold;
  el('smoothing-value').value = project.settings.smoothing || '关闭';
}

function updateZoomLabel() {
  const zoom = view === 'art' ? artViewport.zoom : modelZoom;
  el('zoom-level').textContent = `${Math.round(zoom * 100)}%`;
}

function setArtViewport(next) {
  artViewport = next;
  art.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.zoom})`;
}

function updateView() {
  el('empty').hidden = Boolean(image);
  art.hidden = !image || view !== 'art';
  modelCanvas.hidden = !image || view !== 'model';
  el('reset-zoom').hidden = !image;
  el('reimport').hidden = !image;
  brushOutline.hidden = true;
  updateZoomLabel();
  el('editor-tools').hidden = !image || view !== 'art';
  el('art-settings').hidden = view !== 'art';
  el('model-settings').hidden = view !== 'model';
  el('base').disabled = project.settings.baseShape === 'none';
  el('model-smoothing-hint').textContent = project.settings.modelMode === 'vector'
    ? '平滑矢量轮廓的转折。0% 保留简化后的折线路径。'
    : '减轻掐丝墙和贴合底板的像素台阶。0% 保留栅格轮廓。';
  const { baseShape, base, edgeWire } = project.settings;
  const hasEdge = base > 0 && ['rectangle', 'circle', 'octagon'].includes(baseShape);
  el('outline-expansion-control').hidden = baseShape !== 'outline' || base <= 0;
  el('edge-wire-control').hidden = !hasEdge;
  el('artwork-clearance-control').hidden = !hasEdge;
  el('edge-inset-control').hidden = !hasEdge || !edgeWire;
  el('settings-title').textContent = view === 'art' ? '线稿参数' : '打印尺寸';
  el('view-art').setAttribute('aria-pressed', String(view === 'art'));
  el('view-model').setAttribute('aria-pressed', String(view === 'model'));
  el('source-name').textContent = project.source?.name ?? '尚未导入';
  el('image-resolution').hidden = !image;
  if (image) {
    el('original-resolution').textContent = `${sourceImage.width} × ${sourceImage.height} px`;
    el('working-resolution').textContent = `${image.width} × ${image.height} px`;
  }
  el('undo').disabled = !undo.length;
  const hasLine = Boolean(mask?.includes(1));
  el('view-model').disabled = !hasLine;
  el('export').disabled = !hasLine;
  if (image) {
    const { width, height } = image;
    const scale = project.settings.size / Math.max(width, height);
    el('dimensions').textContent = `${(width * scale).toFixed(1)} × ${(height * scale).toFixed(1)} mm`;
  } else {
    el('dimensions').textContent = '';
  }
}

function renderArt() {
  if (!image) return;
  const { width, height } = image;
  const data = canvas.createImageData(width, height);
  const palette = new Map();
  for (const { point, color } of project.colors) {
    const region = segmentation.labels[pointIndex(point, width, height)];
    if (region >= 0 && !segmentation.regions[region].exterior) {
      palette.set(region, color.slice(1).match(/../g).map(channel => parseInt(channel, 16)));
    }
  }
  for (const point of project.holePoints) {
    const region = segmentation.labels[pointIndex(point, width, height)];
    if (region >= 0 && !segmentation.regions[region].exterior) palette.set(region, [137, 198, 233]);
  }
  const ink = [39, 57, 48];
  const paper = [255, 253, 245];
  const highlighted = [242, 207, 137];
  for (let i = 0; i < mask.length; i++) {
    const label = segmentation.labels[i];
    const rgb = mask[i] ? ink :
      (inspection >= 0 && label === inspection ? highlighted : palette.get(label) ?? paper);
    data.data[i * 4] = rgb[0];
    data.data[i * 4 + 1] = rgb[1];
    data.data[i * 4 + 2] = rgb[2];
    data.data[i * 4 + 3] = 255;
  }
  canvas.putImageData(data, 0, 0);
}

function getModel() {
  cachedModel ??= makeModel(mask, image.width, image.height, project.settings, project.holePoints);
  return cachedModel;
}

function refreshModel() {
  if (view !== 'model') return;
  try {
    preview ??= createModelPreview(modelCanvas);
    const { gridWidth, gridLength } = readOperationSettings();
    const model = getModel();
    modelCanvas.hidden = false;
    preview.setGridSize(gridWidth, gridLength);
    preview.setModel(model);
    el('dimensions').textContent = `${model.width.toFixed(1)} × ${model.height.toFixed(1)} mm`;
    preview.setZoom(modelZoom);
    if (el('message').dataset.error === 'true') message('');
  } catch (error) {
    modelCanvas.hidden = true;
    el('dimensions').textContent = '';
    message(error.message, true);
  }
}

function markMaskChanged() {
  segmentation = findRegions(mask, image.width, image.height);
  inspection = -1;
  cachedModel = undefined;
  if (!mask.includes(1)) view = 'art';
  renderArt();
  updateView();
  refreshModel();
}

function rebuild() {
  if (!image) {
    mask = null;
    segmentation = null;
    cachedModel = undefined;
    updateView();
    return;
  }
  const { rgba, width, height } = image;
  mask = thresholdImage(rgba, project.settings.threshold, project.settings.invert);
  mask = smoothLineMask(mask, width, height, project.settings.smoothing);
  for (const savedStroke of project.strokes) applyEditorStroke(savedStroke);
  markMaskChanged();
}

function showRegions() {
  const count = segmentation?.regions.filter(region => !region.exterior).length ?? 0;
  message(mask?.includes(1) ? `识别到 ${count} 个封闭区域。点击空白处可检查它是否连到外部。` :
    '当前没有识别到深色线条，可调整阈值或反转黑白。');
}

function replaceProject(next, nextImage, saved) {
  project = next;
  sourceImage = nextImage;
  updateImageResolution();
  view = 'art';
  stroke = null;
  shapeBeforeDrag = null;
  pan = null;
  art.classList.remove('panning');
  undo = [];
  inspection = -1;
  setArtViewport(centeredArt);
  modelZoom = 1;
  preview?.resetPosition();
  revision++;
  if (saved) savedRevision = revision;
  updateSettingsUI();
  updateSaveState();
  rebuild();
}

function updateImageResolution() {
  if (!sourceImage) {
    image = null;
    return;
  }
  const { width, height, buffer } = sourceImage;
  const longest = Math.max(width, height);
  const baseline = Math.min(420, longest);
  image = prepareImage(sourceImage, project.settings.processingResolution, art);
  art.style.width = `${Math.max(1, Math.round(width * baseline / longest))}px`;
}

function applyEditorStroke(entry) {
  if (entry.tool === 'text') {
    drawTextStroke(entry);
    return;
  }
  applyStroke(mask, image.width, image.height, { ...entry, brush: entry.brush * image.brushScale });
}

function drawTextStroke({ points: [[nx, ny]], text, fontSize }) {
  const { width, height, brushScale } = image;
  const size = fontSize * brushScale;
  const x = nx * (width - 1), y = ny * (height - 1);
  textCanvas ??= document.createElement('canvas');
  const context = textCanvas.getContext('2d', { willReadFrequently: true });
  const font = `600 ${size}px "Microsoft YaHei UI", "PingFang SC", sans-serif`;
  context.font = font;
  context.textBaseline = 'top';
  const metrics = context.measureText(text);
  const left = Math.max(0, Math.floor(x - metrics.actualBoundingBoxLeft - 1));
  const right = Math.min(width, Math.ceil(x + metrics.actualBoundingBoxRight + 1));
  const top = Math.max(0, Math.floor(y - metrics.actualBoundingBoxAscent - 1));
  const bottom = Math.min(height, Math.ceil(y + metrics.actualBoundingBoxDescent + 1));
  if (right <= left || bottom <= top) return;
  textCanvas.width = right - left;
  textCanvas.height = bottom - top;
  context.font = font;
  context.textBaseline = 'top';
  context.fillText(text, x - left, y - top);
  const data = context.getImageData(0, 0, textCanvas.width, textCanvas.height).data;
  for (let row = 0; row < textCanvas.height; row++) {
    for (let col = 0; col < textCanvas.width; col++) {
      if (data[(row * textCanvas.width + col) * 4 + 3] >= 128) mask[(top + row) * width + left + col] = 1;
    }
  }
}

async function importSource(sourcePromise) {
  const token = ++loadToken;
  const initialRevision = revision;
  try {
    const source = await sourcePromise();
    const nextImage = await decodeSource(source);
    if (token !== loadToken || initialRevision !== revision) return;
    const baseName = source.name.replace(/\.[^.]+$/, '');
    const name = project.name === defaultName ? baseName.slice(0, 80) : project.name;
    replaceProject({ ...project, name, source, strokes: [], colors: [], holePoints: [] }, nextImage, false);
    showRegions();
  } catch (error) {
    if (token === loadToken) message(`无法导入线稿。 ${error.message}`, true);
  }
}

function allowImageReplace() {
  return !(project.strokes.length || project.colors.length || project.holePoints.length) ||
    confirm('替换原图会清除当前的线稿编辑、填色和通孔选择。继续替换吗？');
}

function download(blob, name) {
  const file = document.createElement('a');
  const url = URL.createObjectURL(blob);
  file.href = url;
  file.download = name;
  document.body.append(file);
  file.click();
  file.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function filename() {
  return project.name.trim().replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, '') || '未命名掐丝';
}

el('new').addEventListener('click', () => {
  if (!allowReplace()) return;
  loadToken++;
  projectParameters = false;
  replaceProject({ ...newProject(), settings: { ...currentRecipe().settings } }, null, true);
  message('已新建工程。');
});
el('open').addEventListener('click', () => { if (allowReplace()) el('project-file').click(); });
el('save').addEventListener('click', () => {
  if (stroke) return;
  try {
    download(packProject(project), `${filename()}.cloisonne`);
    savedRevision = revision;
    updateSaveState();
    message('已发起工程文件下载。可用「打开工程」继续编辑。');
  } catch (error) {
    message(`无法保存工程。 ${error.message}`, true);
  }
});
window.addEventListener('keydown', event => {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault();
    el('save').click();
  }
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
      event.key.toLowerCase() === 'z' && view === 'art' && image && !stroke &&
      !el('operation-dialog').open && !el('recipe-dialog').open && !el('batch-dialog').open && !event.target.closest?.('input, textarea, select, [contenteditable]') &&
      undo.length) {
    event.preventDefault();
    el('undo').click();
  }
});
el('project-file').addEventListener('change', async event => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  const token = ++loadToken;
  const initialRevision = revision;
  try {
    if (file.size > 31 * 1024 * 1024) throw new Error('工程文件过大。');
    const next = unpackProject(new Uint8Array(await file.arrayBuffer()));
    const nextImage = next.source ? await decodeSource(next.source) : null;
    if (token !== loadToken || initialRevision !== revision) return;
    projectParameters = true;
    replaceProject(next, nextImage, true);
    message(`已打开 ${file.name}。`);
  } catch (error) {
    if (token === loadToken) message(`无法打开工程。 ${error.message}`, true);
  }
});

for (const id of ['upload', 'upload-empty', 'reimport']) {
  el(id).addEventListener('click', () => { if (allowImageReplace()) el('image-file').click(); });
}
el('image-file').addEventListener('change', event => {
  const [file] = event.target.files;
  event.target.value = '';
  if (!file) return;
  importSource(() => readImageFile(file));
});

el('demo').addEventListener('click', () => {
  importSource(async () => {
    const demo = document.createElement('canvas');
    demo.width = demo.height = 360;
    const ctx = demo.getContext('2d');
    ctx.translate(180, 180);
    ctx.strokeStyle = '#202820';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4.5;
    ctx.beginPath();
    ctx.arc(0, 0, 151, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 137, 0, Math.PI * 2);
    ctx.stroke();
    for (let i = 0; i < 8; i++) {
      ctx.rotate(Math.PI / 4);
      ctx.beginPath();
      ctx.moveTo(0, -27);
      ctx.bezierCurveTo(-18, -54, -37, -84, 0, -121);
      ctx.bezierCurveTo(37, -84, 18, -54, 0, -27);
      ctx.closePath();
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.arc(0, 0, 21, 0, Math.PI * 2);
    ctx.stroke();
    const blob = await new Promise(resolve => demo.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('无法生成示例。');
    return { name: '八瓣花.png', type: blob.type, bytes: new Uint8Array(await blob.arrayBuffer()) };
  });
});

el('project-name').addEventListener('input', event => {
  project.name = event.target.value;
  changed();
});
for (const input of settingsInputs) {
  input.addEventListener(input.type === 'range' ? 'input' : 'change', () => {
    const key = input.dataset.setting;
    const value = input.type === 'checkbox' ? input.checked : input.valueAsNumber;
    const [min, max] = limits[key] ?? [];
    const tier = Number(input.value);
    const next = key === 'processingResolution' ? (resolutionTiers.includes(tier) ? tier : defaults.processingResolution) :
      key === 'baseShape' ? (baseShapes.includes(input.value) ? input.value : defaults.baseShape) :
      key === 'modelMode' ? (modelModes.includes(input.value) ? input.value : defaults.modelMode) :
      typeof value === 'boolean' ? value :
      Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : (project.settings[key] ?? defaults[key]);
    if (input.type !== 'checkbox') input.value = next;
    if (project.settings[key] === next) return;
    project.settings[key] = next;
    updateLineOutputs();
    updateRecipeUI();
    changed();
    if (key === 'processingResolution') updateImageResolution();
    if (key === 'threshold' || key === 'invert' || key === 'smoothing' || key === 'processingResolution') {
      rebuild();
      if (image) showRegions();
    } else {
      cachedModel = undefined;
      updateView();
      refreshModel();
    }
  });
}

for (const button of tools) {
  button.addEventListener('click', () => {
    tool = button.dataset.tool;
    for (const control of tools) control.setAttribute('aria-pressed', String(control === button));
    el('brush-control').hidden = !['draw', 'erase'].includes(tool) && !isShapeTool(tool);
    brushOutline.hidden = true;
    el('color-control').hidden = tool !== 'paint';
    el('text-controls').hidden = tool !== 'text';
    if (tool === 'hole') message('点击封闭区域选为通孔，蓝色表示已选。再次点击同一区域取消。');
    if (tool === 'rectangle') message('拖动两个对角绘制矩形。');
    if (tool === 'circle') message('从圆心向外拖动，确定半径。');
    if (tool === 'text') {
      message('输入文字和字号，再点击画布放置。点击的位置是文字的左上角。');
      el('drawing-text').focus();
    }
    inspection = -1;
    renderArt();
  });
}

function normalizedPointer(event) {
  const rect = art.getBoundingClientRect();
  return [(event.clientX - rect.left) / rect.width, (event.clientY - rect.top) / rect.height]
    .map(value => Math.round(Math.min(1, Math.max(0, value)) * 1000000) / 1000000);
}

function editRegion(point) {
  inspection = -1;
  const index = pointIndex(point, image.width, image.height);
  const regionId = segmentation.labels[index];
  const region = segmentation.regions[regionId];
  if (!region) {
    message('这里是掐丝线。请点击两条线之间的空白。');
  } else if (tool === 'inspect') {
    inspection = regionId;
    message(region.exterior ? '高亮区域连到了画布边缘。可用补线工具闭合。' : '高亮区域已闭合，可以独立填色。');
  } else if (region.exterior) {
    inspection = regionId;
    message('此区域与画布边缘相连，请先补线闭合。');
  } else if (tool === 'hole') {
    const remainder = project.holePoints.filter(seed =>
      segmentation.labels[pointIndex(seed, image.width, image.height)] !== regionId);
    const canceled = remainder.length < project.holePoints.length;
    if (!canceled && remainder.length >= 10000) {
      message('通孔选择数量已达上限。', true);
      return;
    }
    undo.push({ holePoints: project.holePoints });
    project.holePoints = canceled ? remainder : [...remainder, point];
    cachedModel = undefined;
    changed();
    message(canceled ? '已取消通孔。' : '已选为通孔，生成模型时会挖穿该区域的底板。');
  } else {
    undo.push({ colors: project.colors });
    project.colors = project.colors.filter(entry =>
      segmentation.labels[pointIndex(entry.point, image.width, image.height)] !== regionId);
    project.colors.push({ point, color: el('color').value });
    changed();
    message('已记录该区域的配色。');
  }
  updateView();
  renderArt();
}

el('brush').addEventListener('input', event => {
  el('brush-value').value = `${event.target.value} px`;
});

function showBrush(event) {
  const rect = art.getBoundingClientRect();
  const { clientX, clientY } = event;
  brushOutline.hidden = event.altKey || Boolean(pan) || !['draw', 'erase'].includes(tool) ||
    clientX < rect.left || clientX >= rect.right || clientY < rect.top || clientY >= rect.bottom;
  if (brushOutline.hidden) return;
  const bounds = stage.getBoundingClientRect();
  const size = (stroke?.brush ?? el('brush').valueAsNumber) * image.brushScale;
  brushOutline.style.left = `${clientX - bounds.left}px`;
  brushOutline.style.top = `${clientY - bounds.top - stage.clientTop}px`;
  brushOutline.style.width = `${size * rect.width / art.width}px`;
  brushOutline.style.height = `${size * rect.height / art.height}px`;
}

stage.addEventListener('pointerdown', event => {
  if (!event.altKey || event.button !== 0 || art.hidden || stroke || pan) return;
  event.preventDefault();
  pan = { id: event.pointerId, x: event.clientX, y: event.clientY, start: artViewport };
  stage.setPointerCapture(event.pointerId);
  art.classList.add('panning');
  brushOutline.hidden = true;
});
stage.addEventListener('pointermove', event => {
  if (pan?.id !== event.pointerId) return;
  setArtViewport({
    zoom: artViewport.zoom,
    x: pan.start.x + event.clientX - pan.x,
    y: pan.start.y + event.clientY - pan.y,
  });
});
stage.addEventListener('lostpointercapture', event => {
  if (event.target !== stage || pan?.id !== event.pointerId) return;
  pan = null;
  art.classList.remove('panning');
});

art.addEventListener('pointerleave', () => { brushOutline.hidden = true; });
art.addEventListener('pointerdown', event => {
  if (event.button !== 0 || event.altKey || !image || stroke || pan) return;
  const point = normalizedPointer(event);
  if (tool === 'inspect' || tool === 'paint' || tool === 'hole') {
    editRegion(point);
    return;
  }
  if (tool === 'text') {
    const input = el('drawing-text');
    const text = input.value.trim();
    if (!text) {
      message('请输入要绘制的文字。', true);
      input.focus();
      return;
    }
    const sizeInput = el('drawing-text-size');
    const fontSize = Math.max(8, Math.min(160, Math.round(sizeInput.valueAsNumber || 28)));
    sizeInput.value = fontSize;
    recordStroke({ tool, points: [point], text, fontSize });
    return;
  }
  stroke = { tool, brush: el('brush').valueAsNumber, points: [point], pointer: event.pointerId };
  art.setPointerCapture(event.pointerId);
  inspection = -1;
  if (isShapeTool(tool)) {
    shapeBeforeDrag = mask.slice();
    stroke.points.push(point);
    return;
  }
  applyEditorStroke(stroke);
  renderArt();
});

art.addEventListener('pointermove', event => {
  showBrush(event);
  if (stroke?.pointer !== event.pointerId) return;
  const point = normalizedPointer(event);
  const previous = stroke.points.at(-1);
  if (point.every((value, axis) => value === previous[axis])) return;
  if (shapeBeforeDrag) {
    stroke.points[1] = point;
    mask.set(shapeBeforeDrag);
    applyEditorStroke(stroke);
    renderArt();
    return;
  }
  if (stroke.points.length >= 5000) return;
  stroke.points.push(point);
  applyEditorStroke({ ...stroke, points: [previous, point] });
  renderArt();
});

art.addEventListener('pointerup', event => {
  if (shapeBeforeDrag && stroke?.pointer === event.pointerId) stroke.points[1] = normalizedPointer(event);
});
art.addEventListener('pointercancel', event => {
  if (!shapeBeforeDrag || stroke?.pointer !== event.pointerId) return;
  mask.set(shapeBeforeDrag);
  shapeBeforeDrag = null;
  stroke = null;
  renderArt();
});
art.addEventListener('lostpointercapture', event => {
  if (stroke?.pointer !== event.pointerId) return;
  const { pointer, ...entry } = stroke;
  stroke = null;
  if (shapeBeforeDrag) {
    const [[x, y], [endX, endY]] = entry.points;
    const dx = Math.abs(x - endX) * image.width, dy = Math.abs(y - endY) * image.height;
    const tooSmall = entry.tool === 'rectangle' ? Math.min(dx, dy) < 2 : Math.hypot(dx, dy) < 2;
    mask.set(shapeBeforeDrag);
    shapeBeforeDrag = null;
    if (tooSmall) {
      renderArt();
      return;
    }
  }
  recordStroke(entry);
});

function recordStroke(entry) {
  const count = project.strokes.reduce((total, saved) => total + saved.points.length, entry.points.length);
  if (count > 250000) {
    rebuild();
    message('笔画记录已达到工程上限。可撤销最近的笔画后继续。', true);
    return;
  }
  undo.push({ colors: project.colors, stroke: true });
  project.strokes.push(entry);
  changed();
  rebuild();
  showRegions();
}

el('undo').addEventListener('click', () => {
  if (!undo.length || stroke) return;
  const last = undo.pop();
  if (last.stroke) project.strokes.pop();
  if (last.colors) project.colors = last.colors;
  if (last.holePoints) project.holePoints = last.holePoints;
  changed();
  rebuild();
  showRegions();
});

el('view-art').addEventListener('click', () => {
  view = 'art';
  updateView();
});
el('view-model').addEventListener('click', () => {
  view = 'model';
  updateView();
  refreshModel();
  if (!modelCanvas.hidden) message('拖动旋转模型，滚轮缩放。');
});

art.addEventListener('wheel', event => {
  const settings = readOperationSettings();
  if (!settings.wheelEnabled || event.ctrlKey || event.metaKey || !event.deltaY) return;
  event.preventDefault();
  if (stroke || pan) return;
  const nextZoom = wheelZoom(artViewport.zoom, event, settings, 8);
  if (nextZoom === artViewport.zoom) return;
  setArtViewport(zoomAtPointer(artViewport, nextZoom, art.getBoundingClientRect(), event.clientX, event.clientY));
  showBrush(event);
  updateZoomLabel();
}, { passive: false });

modelCanvas.addEventListener('wheel', event => {
  const settings = readOperationSettings();
  if (!settings.wheelEnabled || event.ctrlKey || event.metaKey || !event.deltaY || !preview) return;
  event.preventDefault();
  modelZoom = wheelZoom(modelZoom, event, settings, 50);
  preview.setZoom(modelZoom);
  updateZoomLabel();
}, { passive: false });

el('reset-zoom').addEventListener('click', () => {
  if (view === 'art') {
    setArtViewport(centeredArt);
  } else {
    modelZoom = 1;
    preview?.resetPosition();
    preview?.setZoom(modelZoom);
  }
  updateZoomLabel();
});

el('export').addEventListener('click', () => {
  if (!mask?.includes(1) || stroke) return;
  try {
    download(make3mf(getModel()), `${filename()}.3mf`);
    message('已发起 3MF 下载。文件使用毫米单位。');
  } catch (error) {
    message(`无法导出 3MF。 ${error.message}`, true);
  }
});

let batchFiles = [];
let batchRunning = false;
let batchCancelled = false;
let batchArchive = null;

function setBatchRunning(running) {
  batchRunning = running;
  el('batch-choose').disabled = running;
  el('batch-start').disabled = running || !batchFiles.length;
  el('batch-close').disabled = running;
  el('batch-cancel').hidden = !running;
}

el('batch-open').addEventListener('click', () => {
  el('batch-recipe').textContent = `所选配方：${currentRecipe().name}。` +
    (projectParameters ? '当前使用工程参数。' : sameSettings(project.settings, currentRecipe().settings)
      ? '当前参数与配方一致。' : '包含尚未保存到配方的参数调整。');
  el('batch-dialog').showModal();
});
el('batch-choose').addEventListener('click', () => el('batch-files').click());
el('batch-files').addEventListener('change', event => {
  if (!event.target.files.length) return;
  batchFiles = [...event.target.files];
  event.target.value = '';
  batchArchive = null;
  el('batch-download').hidden = true;
  el('batch-list').replaceChildren(...batchFiles.map(file => {
    const item = document.createElement('li');
    item.textContent = `${file.name} · 等待处理`;
    return item;
  }));
  el('batch-progress').max = batchFiles.length;
  el('batch-progress').value = 0;
  el('batch-status').textContent = `已选择 ${batchFiles.length} 张图片。`;
  setBatchRunning(false);
});
el('batch-close').addEventListener('click', () => el('batch-dialog').close());
el('batch-dialog').addEventListener('cancel', event => {
  if (batchRunning) {
    event.preventDefault();
    el('batch-cancel').click();
  }
});
el('batch-cancel').addEventListener('click', () => {
  batchCancelled = true;
  el('batch-cancel').disabled = true;
  el('batch-status').textContent = '正在取消，将保留已生成的文件。';
});
el('batch-download').addEventListener('click', () => {
  if (batchArchive) download(batchArchive, '掐丝批量导出.zip');
});
el('batch-start').addEventListener('click', async () => {
  if (batchRunning || !batchFiles.length) return;
  batchCancelled = false;
  batchArchive = null;
  el('batch-cancel').disabled = false;
  el('batch-download').hidden = true;
  el('batch-progress').value = 0;
  for (const [index, item] of [...el('batch-list').children].entries()) item.textContent = `${batchFiles[index].name} · 等待处理`;
  setBatchRunning(true);
  try {
    const result = await exportBatch(batchFiles, project.settings, progress => {
      el('batch-progress').value = progress.index;
      if (progress.status === 'processing') {
        el('batch-status').textContent = `正在处理 ${progress.index + 1}/${progress.total}：${progress.name}`;
      } else {
        el('batch-list').children[progress.index - 1].textContent = progress.error
          ? `${progress.name} · 失败：${progress.error}` : `${progress.name} → ${progress.output}`;
      }
    }, () => batchCancelled);
    batchArchive = result.archive;
    el('batch-download').hidden = !batchArchive;
    el('batch-status').textContent = `${result.cancelled ? '已取消' : '处理完成'}：成功 ${result.success}，失败 ${result.results.length - result.success}，未处理 ${batchFiles.length - result.results.length}。`;
    if (batchArchive) {
      download(batchArchive, '掐丝批量导出.zip');
      el('batch-status').textContent += '已发起 ZIP 下载，也可点击「下载 ZIP」再次下载。';
    }
  } catch (error) {
    el('batch-status').textContent = `批量导出失败：${error.message}`;
  } finally {
    setBatchRunning(false);
  }
});

updateSettingsUI();
updateSaveState();
updateView();
if (recipeNotice) message(recipeNotice, true);
