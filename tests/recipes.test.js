import assert from 'node:assert/strict';
import test from 'node:test';
import { defaults, newProject, packProject, unpackProject } from '../js/archive.js';
import { defaultRecipes, readRecipes, writeRecipes, recipeSettings, recipeStorageKey, sameSettings } from '../js/recipes.js';

function memoryStorage() {
  const data = new Map();
  return { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) };
}

test('首次使用默认配方，多配方与最后选择可在重新读取后恢复', () => {
  const storage = memoryStorage();
  const recipes = readRecipes(storage);
  assert.deepEqual(recipes, defaultRecipes());
  recipes.items.push({ id: 'flower', name: '花瓣', settings: { ...defaults, size: 85, threshold: 120 } });
  recipes.selectedId = 'flower';
  writeRecipes(storage, recipes);
  const restored = readRecipes(storage);
  assert.deepEqual(restored, recipes);
  restored.items[1].settings.size = 90;
  assert.equal(readRecipes(storage).items[1].settings.size, 85);
  assert.equal(defaults.size, 60);
});

test('删除所选配方后，失效的选择回退到可用配方', () => {
  const storage = memoryStorage();
  writeRecipes(storage, { ...defaultRecipes(), selectedId: 'deleted' });
  assert.equal(readRecipes(storage).selectedId, 'default');
});

test('旧配方补齐新参数，非法参数和损坏数据被拒绝', () => {
  assert.deepEqual(recipeSettings({ size: 80 }), { ...defaults, size: 80 });
  assert.throws(() => recipeSettings({ size: -1 }));
  assert.throws(() => recipeSettings({ modelMode: 'unknown' }));
  const storage = memoryStorage();
  storage.setItem(recipeStorageKey, '{broken');
  assert.throws(() => readRecipes(storage));
  writeRecipes(storage, { selectedId: 'default', items: [] });
  assert.throws(() => readRecipes(storage));
  const recipes = defaultRecipes();
  recipes.items.push({ ...recipes.items[0] });
  writeRecipes(storage, recipes);
  assert.throws(() => readRecipes(storage));
});

test('工程参数独立恢复，不覆盖本地配方；参数比较覆盖全部字段', async () => {
  const storage = memoryStorage();
  writeRecipes(storage, defaultRecipes());
  const project = newProject();
  project.settings.size = 92;
  const restored = unpackProject(new Uint8Array(await packProject(project).arrayBuffer()));
  assert.equal(restored.settings.size, 92);
  assert.equal(readRecipes(storage).items[0].settings.size, defaults.size);
  assert.equal(sameSettings(restored.settings, defaults), false);
  assert.equal(sameSettings({ ...defaults }, defaults), true);
  for (const key of Object.keys(defaults)) {
    assert.equal(sameSettings({ ...defaults, [key]: null }, defaults), false);
  }
});
