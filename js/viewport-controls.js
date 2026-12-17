const storageKey = 'enamel-filigree:operation-settings';
const defaults = Object.freeze({
  wheelEnabled: true,
  wheelDirection: 'forward',
  wheelSensitivity: 100,
  gridWidth: 250,
  gridLength: 250,
});

export function operationSettings(dialog, openButton, onChange) {
  const form = dialog.querySelector('form');
  const fields = form.elements;
  const gridFields = ['gridWidth', 'gridLength'];
  const validGridSize = value => Number.isInteger(value) && value >= 10 && value <= 1000;
  let settings = { ...defaults };
  try {
    const stored = JSON.parse(localStorage.getItem(storageKey));
    for (const name of gridFields) {
      if (validGridSize(stored?.[name])) settings[name] = stored[name];
    }
    if (typeof stored?.wheelEnabled === 'boolean') settings.wheelEnabled = stored.wheelEnabled;
    if (stored?.wheelDirection === 'reverse') settings.wheelDirection = 'reverse';
    if (Number.isFinite(stored?.wheelSensitivity) && stored.wheelSensitivity >= 50 && stored.wheelSensitivity <= 200) {
      settings.wheelSensitivity = stored.wheelSensitivity;
    }
  } catch {
    // Preferences can still be used for this session if browser storage is unavailable.
  }

  function syncFields() {
    fields.wheelEnabled.checked = settings.wheelEnabled;
    fields.wheelDirection.value = settings.wheelDirection;
    fields.wheelSensitivity.value = settings.wheelSensitivity;
    fields.wheelDirection.disabled = !settings.wheelEnabled;
    fields.wheelSensitivity.disabled = !settings.wheelEnabled;
    fields.wheelSensitivityValue.value = `${settings.wheelSensitivity}%`;
    for (const name of gridFields) fields[name].value = settings[name];
  }

  function save(next) {
    settings = next;
    syncFields();
    try {
      localStorage.setItem(storageKey, JSON.stringify(settings));
    } catch {
      // Leave the current session's preferences active.
    }
    onChange(settings);
  }

  syncFields();
  openButton.addEventListener('click', () => dialog.showModal());
  form.addEventListener('input', event => {
    if (gridFields.includes(event.target.name)) return;
    save({
      ...settings,
      wheelEnabled: fields.wheelEnabled.checked,
      wheelDirection: fields.wheelDirection.value,
      wheelSensitivity: fields.wheelSensitivity.valueAsNumber,
    });
  });
  form.addEventListener('change', event => {
    const { name, valueAsNumber } = event.target;
    if (!gridFields.includes(name)) return;
    if (!validGridSize(valueAsNumber)) return;
    save({ ...settings, [name]: valueAsNumber });
  });
  dialog.addEventListener('close', syncFields);
  dialog.querySelector('[data-reset-settings]').addEventListener('click', () => save({ ...defaults }));
  return () => settings;
}

export function wheelZoom(current, event, settings, max) {
  if (!settings.wheelEnabled || !event.deltaY) return current;
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 120 : 1;
  const delta = Math.max(-180, Math.min(180, event.deltaY * unit));
  const direction = settings.wheelDirection === 'reverse' ? 1 : -1;
  return Math.max(0.35, Math.min(max,
    current * Math.exp(delta * direction * settings.wheelSensitivity / 50000)));
}

export function zoomAtPointer(view, nextZoom, rect, clientX, clientY) {
  const shift = 1 - nextZoom / view.zoom;
  return {
    zoom: nextZoom,
    x: view.x + (clientX - rect.left - rect.width / 2) * shift,
    y: view.y + (clientY - rect.top - rect.height / 2) * shift,
  };
}
