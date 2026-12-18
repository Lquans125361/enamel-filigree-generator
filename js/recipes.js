import { defaults, baseShapes, limits, modelModes, resolutionTiers } from './archive.js';

export const recipeStorageKey = 'enamel-filigree-recipes';

// 配方只保存参数；缺失的新参数沿用默认值，避免旧配方无法使用
export function recipeSettings(stored) {
  const settings = Object.fromEntries(Object.keys(defaults).map(key => [key, stored?.[key] ?? defaults[key]]));
  const valid = baseShapes.includes(settings.baseShape) && modelModes.includes(settings.modelMode) &&
    resolutionTiers.includes(settings.processingResolution) && typeof settings.invert === 'boolean' &&
    typeof settings.edgeWire === 'boolean' && Object.entries(limits).every(([key, [min, max]]) =>
      Number.isFinite(settings[key]) && settings[key] >= min && settings[key] <= max);
  if (!valid) throw new Error('配方参数不正确。');
  return settings;
}

export function defaultRecipes() {
  return { selectedId: 'default', items: [{ id: 'default', name: '默认配方', settings: { ...defaults } }] };
}

export function readRecipes(storage) {
  const raw = storage.getItem(recipeStorageKey);
  if (!raw) return defaultRecipes();
  const data = JSON.parse(raw);
  if (!Array.isArray(data.items) || !data.items.length) throw new Error('配方列表不正确。');
  const ids = new Set();
  const items = data.items.map(item => {
    if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id) ||
        typeof item.name !== 'string' || !item.name.trim() || item.name.length > 80) {
      throw new Error('配方名称或编号不正确。');
    }
    ids.add(item.id);
    return { id: item.id, name: item.name, settings: recipeSettings(item.settings) };
  });
  return { items, selectedId: ids.has(data.selectedId) ? data.selectedId : items[0].id };
}

export function writeRecipes(storage, recipes) {
  storage.setItem(recipeStorageKey, JSON.stringify(recipes));
}

export function sameSettings(left, right) {
  return Object.keys(defaults).every(key => left[key] === right[key]);
}
