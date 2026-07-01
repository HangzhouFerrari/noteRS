// =====================================================================
// NoteRS — app.js
// Homepage logic: notitielijst, zoeken, prullenbak en instellingen.
// Alle data wordt volledig lokaal opgeslagen in localStorage.
// =====================================================================

const STORAGE_KEYS = {
  notes: 'noters_notes',
  trash: 'noters_trash',
  settings: 'noters_settings',
};

const TRASH_RETENTION_DAYS = 30;

const DEFAULT_SETTINGS = {
  theme: 'system',        // 'system' | 'light' | 'dark'
  darkBackground: 'zwart', // 'zwart' | 'wit' — kleur van de notitiepagina zelf als het thema donker is; UI-chrome blijft altijd donker
  font: 'dmsans',          // 'dmsans' | 'roboto'
  useSystemAccent: true,   // alleen toegepast op Android/Windows
  accentColor: 'standaard', // 'standaard' | 'groen' | 'paars' | 'roze' | 'oranje' | 'teal' | 'rood' | 'indigo'
  searchEngine: 'google',
};

// ---------------------------------------------------------------------
// Opslag-helpers
// ---------------------------------------------------------------------

function readJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch (err) {
    console.error('Kon "' + key + '" niet lezen uit localStorage.', err);
    return fallback;
  }
}

function writeJSON(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    console.error('Kon "' + key + '" niet opslaan in localStorage.', err);
  }
}

function loadNotes() { return readJSON(STORAGE_KEYS.notes, []); }
function saveNotes(value) { writeJSON(STORAGE_KEYS.notes, value); }
function loadTrash() { return readJSON(STORAGE_KEYS.trash, []); }
function saveTrash(value) { writeJSON(STORAGE_KEYS.trash, value); }
function loadSettings() { return Object.assign({}, DEFAULT_SETTINGS, readJSON(STORAGE_KEYS.settings, {})); }
function saveSettings(value) { writeJSON(STORAGE_KEYS.settings, value); }

function generateId() {
  return 'note_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
}

// ---------------------------------------------------------------------
// Datum-helpers
// ---------------------------------------------------------------------

const dateFormatter = new Intl.DateTimeFormat('nl-NL', { day: 'numeric', month: 'short', year: 'numeric' });

function formatDate(iso) {
  try {
    return dateFormatter.format(new Date(iso));
  } catch {
    return '';
  }
}

function daysSince(iso) {
  const then = new Date(iso).getTime();
  if (Number.isNaN(then)) return 0;
  return Math.floor((Date.now() - then) / (1000 * 60 * 60 * 24));
}

// De editor slaat HTML op in note.content. Voor zoeken en previews op de
// homepage hebben we platte tekst nodig, anders zie je ruwe markup.
const htmlToTextScratch = document.createElement('div');
function htmlToPlainText(html) {
  if (!html) return '';
  htmlToTextScratch.innerHTML = html;
  return htmlToTextScratch.textContent || '';
}

// ---------------------------------------------------------------------
// .ntrs import-/exportformaat
// Een .ntrs-bestand is een Base64-string van JSON: {title, content, createdAt}.
// De editor (later te bouwen) moet bij export dezelfde codering gebruiken:
//   btoa(unescape(encodeURIComponent(JSON.stringify(payload))))
// zodat unicode-tekens (bijv. "ë") correct round-tript.
// ---------------------------------------------------------------------

function decodeNtrs(base64) {
  const jsonStr = decodeURIComponent(escape(atob(base64)));
  const data = JSON.parse(jsonStr);
  if (typeof data !== 'object' || data === null) throw new Error('Ongeldig .ntrs-bestand.');
  return data;
}

// ---------------------------------------------------------------------
// App-status
// ---------------------------------------------------------------------

let notes = loadNotes();
let trash = loadTrash();
let settings = loadSettings();
let trashSelectMode = false;
const selectedTrashIds = new Set();

function detectPlatform() {
  const ua = navigator.userAgent || '';
  if (/Android/i.test(ua)) return 'android';
  if (/Windows/i.test(ua)) return 'windows';
  return 'other';
}
const platform = detectPlatform();

// =====================================================================
// Init
// =====================================================================

document.addEventListener('DOMContentLoaded', init);

async function init() {
  purgeExpiredTrash();
  applySettingsToDocument();

  // Wacht tot de Material-componenten geregistreerd zijn voordat we
  // hun JS-eigenschappen (zoals .checked, .selected, .value) instellen,
  // anders werken die toewijzingen niet op de nog-niet-geüpgradede elementen.
  await Promise.all([
    'md-dialog', 'md-radio', 'md-switch', 'md-outlined-select',
    'md-checkbox', 'md-text-button', 'md-filled-button', 'md-icon-button',
    'md-outlined-text-field',
  ].map((tag) => customElements.whenDefined(tag)));

  renderNotes();
  renderTrash();
  syncSettingsUI();

  wireHomepage();
  wireNewNoteDialog();
  wireTrashDialog();
  wireSettingsDialog();

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (settings.theme === 'system') applySettingsToDocument();
  });
}

// =====================================================================
// Notities — rendering
// =====================================================================

function currentSearchQuery() {
  const field = document.getElementById('search-field');
  return field ? field.value || '' : '';
}

function renderNotes(filterText = '') {
  const list = document.getElementById('note-list');
  const emptyState = document.getElementById('empty-state');
  const searchField = document.getElementById('search-field');

  if (notes.length === 0) {
    list.classList.add('hidden');
    list.innerHTML = '';
    emptyState.classList.remove('hidden');
    searchField.classList.add('hidden');
    return;
  }

  searchField.classList.remove('hidden');

  const query = filterText.trim().toLowerCase();
  const filtered = query
    ? notes.filter((n) =>
        n.title.toLowerCase().includes(query) ||
        htmlToPlainText(n.content).toLowerCase().includes(query))
    : notes;

  const sorted = [...filtered].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));

  list.innerHTML = '';

  if (sorted.length === 0) {
    emptyState.classList.add('hidden');
    list.classList.remove('hidden');
    const li = document.createElement('li');
    li.className = 'note-empty-search';
    li.textContent = 'Geen notities gevonden voor "' + filterText.trim() + '".';
    list.appendChild(li);
    return;
  }

  emptyState.classList.add('hidden');
  list.classList.remove('hidden');

  for (const note of sorted) list.appendChild(buildNoteListItem(note));
}

function buildNoteListItem(note) {
  const li = document.createElement('li');
  li.className = 'note-item';
  li.tabIndex = 0;
  li.setAttribute('role', 'button');
  li.setAttribute('aria-label', 'Open notitie: ' + note.title);

  const text = document.createElement('div');
  text.className = 'note-item-text';

  const title = document.createElement('p');
  title.className = 'note-item-title';
  title.textContent = note.title;

  const preview = document.createElement('p');
  preview.className = 'note-item-preview';
  const previewText = htmlToPlainText(note.content).trim();
  preview.textContent = previewText ? previewText.slice(0, 120) : 'Geen inhoud';

  const date = document.createElement('p');
  date.className = 'note-item-date';
  date.textContent = formatDate(note.updatedAt);

  text.append(title, preview, date);

  const deleteBtn = document.createElement('md-icon-button');
  deleteBtn.className = 'note-delete-btn';
  deleteBtn.setAttribute('aria-label', 'Verwijder ' + note.title);
  const icon = document.createElement('md-icon');
  icon.textContent = 'delete';
  deleteBtn.appendChild(icon);
  deleteBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    moveNoteToTrash(note.id);
  });

  li.addEventListener('click', () => openNote(note.id));
  li.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openNote(note.id);
    }
  });

  li.append(text, deleteBtn);
  return li;
}

function openNote(id) {
  window.location.href = 'editor.html?id=' + encodeURIComponent(id);
}

// =====================================================================
// Notities — mutaties
// =====================================================================

function createNote(title) {
  const now = new Date().toISOString();
  const note = { id: generateId(), title, content: '', createdAt: now, updatedAt: now };
  notes.push(note);
  saveNotes(notes);
  return note;
}

function moveNoteToTrash(id) {
  const idx = notes.findIndex((n) => n.id === id);
  if (idx === -1) return;
  const [note] = notes.splice(idx, 1);
  note.deletedAt = new Date().toISOString();
  trash.push(note);
  saveNotes(notes);
  saveTrash(trash);
  renderNotes(currentSearchQuery());
  renderTrash();
}

// =====================================================================
// Homepage — events
// =====================================================================

function wireHomepage() {
  document.getElementById('search-field').addEventListener('input', (e) => {
    renderNotes(e.target.value);
  });

  document.getElementById('new-note-btn').addEventListener('click', openNewNoteDialog);

  document.getElementById('trash-btn').addEventListener('click', () => {
    exitTrashSelectMode();
    renderTrash();
    document.getElementById('trash-dialog').show();
  });

  document.getElementById('settings-btn').addEventListener('click', () => {
    document.getElementById('settings-dialog').show();
  });
}

// =====================================================================
// Dialoog: nieuwe notitie
// =====================================================================

function openNewNoteDialog() {
  const dialog = document.getElementById('new-note-dialog');
  const titleField = document.getElementById('new-note-title');
  titleField.value = '';
  dialog.show().then(() => titleField.focus());
}

function wireNewNoteDialog() {
  const dialog = document.getElementById('new-note-dialog');
  const titleField = document.getElementById('new-note-title');

  document.getElementById('new-note-cancel-btn').addEventListener('click', () => {
    dialog.close('cancel');
  });

  dialog.addEventListener('close', () => {
    if (dialog.returnValue !== 'create') return;
    const title = (titleField.value || '').trim();
    if (!title) return;
    const note = createNote(title);
    openNote(note.id);
  });
}

// =====================================================================
// Dialoog: prullenbak
// =====================================================================

function purgeExpiredTrash() {
  const before = trash.length;
  trash = trash.filter((t) => daysSince(t.deletedAt) < TRASH_RETENTION_DAYS);
  if (trash.length !== before) saveTrash(trash);
}

function renderTrash() {
  const list = document.getElementById('trash-list');
  const emptyState = document.getElementById('trash-empty-state');
  const selectToggle = document.getElementById('trash-select-toggle');

  list.innerHTML = '';

  if (trash.length === 0) {
    list.classList.add('hidden');
    emptyState.classList.remove('hidden');
    selectToggle.classList.add('hidden');
    renderTrashActions();
    return;
  }

  selectToggle.classList.remove('hidden');
  emptyState.classList.add('hidden');
  list.classList.remove('hidden');

  const sorted = [...trash].sort((a, b) => new Date(b.deletedAt) - new Date(a.deletedAt));
  for (const item of sorted) list.appendChild(buildTrashListItem(item));

  renderTrashActions();
}

function buildTrashListItem(item) {
  const li = document.createElement('li');
  li.className = 'trash-item';

  if (trashSelectMode) {
    const checkbox = document.createElement('md-checkbox');
    checkbox.setAttribute('touch-target', 'wrapper');
    checkbox.setAttribute('aria-label', 'Selecteer ' + item.title);
    checkbox.checked = selectedTrashIds.has(item.id);
    checkbox.addEventListener('change', (e) => {
      if (e.target.checked) selectedTrashIds.add(item.id);
      else selectedTrashIds.delete(item.id);
      renderTrashActions();
    });
    li.appendChild(checkbox);
  }

  const info = document.createElement('div');
  info.className = 'trash-item-info';

  const title = document.createElement('p');
  title.className = 'trash-item-title';
  title.textContent = item.title;

  const remaining = Math.max(0, TRASH_RETENTION_DAYS - daysSince(item.deletedAt));
  const meta = document.createElement('p');
  meta.className = 'trash-item-meta';
  meta.textContent = 'Verwijderd op ' + formatDate(item.deletedAt) +
    ' · nog ' + remaining + ' dag' + (remaining === 1 ? '' : 'en');

  info.append(title, meta);
  li.appendChild(info);
  return li;
}

function renderTrashActions() {
  const actions = document.getElementById('trash-actions');
  actions.innerHTML = '';

  if (!trashSelectMode) {
    const closeBtn = document.createElement('md-text-button');
    closeBtn.id = 'trash-close-btn';
    closeBtn.textContent = 'Sluiten';
    closeBtn.addEventListener('click', () => document.getElementById('trash-dialog').close());
    actions.appendChild(closeBtn);
    return;
  }

  const noneSelected = selectedTrashIds.size === 0;

  const deleteForeverBtn = document.createElement('md-text-button');
  deleteForeverBtn.textContent = 'Definitief verwijderen';
  deleteForeverBtn.disabled = noneSelected;
  deleteForeverBtn.addEventListener('click', deleteSelectedForever);

  const restoreBtn = document.createElement('md-filled-button');
  restoreBtn.textContent = 'Herstellen';
  restoreBtn.disabled = noneSelected;
  restoreBtn.addEventListener('click', restoreSelected);

  actions.append(deleteForeverBtn, restoreBtn);
}

function enterTrashSelectMode() {
  trashSelectMode = true;
  selectedTrashIds.clear();
  document.getElementById('trash-select-toggle').textContent = 'Annuleren';
  renderTrash();
}

function exitTrashSelectMode() {
  trashSelectMode = false;
  selectedTrashIds.clear();
  const toggle = document.getElementById('trash-select-toggle');
  if (toggle) toggle.textContent = 'Selecteren';
}

function restoreSelected() {
  const ids = new Set(selectedTrashIds);
  const restored = trash
    .filter((t) => ids.has(t.id))
    .map(({ deletedAt, ...rest }) => rest);

  trash = trash.filter((t) => !ids.has(t.id));
  notes.push(...restored);

  saveNotes(notes);
  saveTrash(trash);
  exitTrashSelectMode();
  renderTrash();
  renderNotes(currentSearchQuery());
}

function deleteSelectedForever() {
  const ids = new Set(selectedTrashIds);
  trash = trash.filter((t) => !ids.has(t.id));
  saveTrash(trash);
  exitTrashSelectMode();
  renderTrash();
}

function wireTrashDialog() {
  document.getElementById('trash-select-toggle').addEventListener('click', () => {
    if (trashSelectMode) exitTrashSelectMode();
    else enterTrashSelectMode();
    renderTrash();
  });

  document.getElementById('trash-dialog').addEventListener('close', exitTrashSelectMode);
}

// =====================================================================
// Dialoog: instellingen
// =====================================================================

const ACCENT_COLORS = ['groen', 'paars', 'roze', 'oranje', 'teal', 'rood', 'indigo'];

function applySettingsToDocument() {
  const root = document.documentElement;

  const dark = settings.theme === 'dark' ||
    (settings.theme === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);

  root.classList.toggle('theme-dark', dark);
  root.classList.toggle('theme-light', !dark);
  root.classList.toggle('font-roboto', settings.font === 'roboto');
  root.classList.toggle('page-bg-wit', settings.darkBackground === 'wit');

  // "Systeemkleuren volgen" is alleen functioneel op platformen waar de
  // browser de systeem-accentkleur via CSS blootlegt (vooral Windows).
  // Op Android bestaat hiervoor geen webstandaard, dus de schakelaar
  // heeft daar momenteel geen visueel effect.
  const canUseSystemAccent = platform === 'android' || platform === 'windows';
  const systemAccentActive = canUseSystemAccent && settings.useSystemAccent;
  root.classList.toggle('use-system-accent', systemAccentActive);

  // Handmatige accentkleur is alleen actief als "systeemkleuren volgen"
  // uit staat (of niet beschikbaar is op dit platform) — de twee sluiten
  // elkaar uit.
  ACCENT_COLORS.forEach((c) => root.classList.remove('accent-' + c));
  if (!systemAccentActive && settings.accentColor !== 'standaard') {
    root.classList.add('accent-' + settings.accentColor);
  }
}

function syncSettingsUI() {
  document.querySelectorAll('md-radio[name="theme"]').forEach((radio) => {
    radio.checked = radio.value === settings.theme;
  });
  document.querySelectorAll('md-radio[name="font"]').forEach((radio) => {
    radio.checked = radio.value === settings.font;
  });
  document.querySelectorAll('md-radio[name="dark-bg"]').forEach((radio) => {
    radio.checked = radio.value === settings.darkBackground;
  });

  const darkBgRow = document.getElementById('dark-bg-row');
  darkBgRow.classList.toggle('hidden', settings.theme !== 'dark');

  const accentRow = document.getElementById('system-accent-row');
  const accentDivider = document.getElementById('system-accent-divider');
  const accentSwitch = document.getElementById('system-accent-switch');
  const accentHelper = document.getElementById('system-accent-helper');

  const canUseSystemAccent = platform === 'android' || platform === 'windows';
  if (canUseSystemAccent) {
    accentRow.classList.remove('hidden');
    accentDivider.classList.remove('hidden');
    accentSwitch.selected = settings.useSystemAccent;
    accentHelper.textContent = platform === 'windows'
      ? 'Gebruikt de actuele Windows-accentkleur.'
      : 'Volgt de systeemkleur van je Android-toestel.';
  } else {
    accentRow.classList.add('hidden');
    accentDivider.classList.add('hidden');
  }

  const systemAccentActive = canUseSystemAccent && settings.useSystemAccent;
  document.getElementById('accent-color-row').classList.toggle('disabled-by-system', systemAccentActive);
  document.querySelectorAll('.accent-swatch').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.accent === settings.accentColor);
  });

  document.getElementById('search-engine-select').value = settings.searchEngine;
}

function wireSettingsDialog() {
  const dialog = document.getElementById('settings-dialog');
  document.getElementById('settings-close-btn').addEventListener('click', () => dialog.close());

  const navItems = document.querySelectorAll('.settings-nav-item');
  const panels = document.querySelectorAll('.settings-panel');
  navItems.forEach((btn) => {
    btn.addEventListener('click', () => {
      navItems.forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const target = btn.dataset.panel;
      panels.forEach((p) => p.classList.toggle('hidden', p.dataset.panel !== target));
    });
  });

  document.querySelectorAll('md-radio[name="theme"]').forEach((radio) => {
    radio.addEventListener('change', (e) => {
      if (!e.target.checked) return;
      settings.theme = e.target.value;
      saveSettings(settings);
      applySettingsToDocument();
      document.getElementById('dark-bg-row').classList.toggle('hidden', settings.theme !== 'dark');
    });
  });

  document.querySelectorAll('md-radio[name="dark-bg"]').forEach((radio) => {
    radio.addEventListener('change', (e) => {
      if (!e.target.checked) return;
      settings.darkBackground = e.target.value;
      saveSettings(settings);
      applySettingsToDocument();
    });
  });

  document.querySelectorAll('md-radio[name="font"]').forEach((radio) => {
    radio.addEventListener('change', (e) => {
      if (!e.target.checked) return;
      settings.font = e.target.value;
      saveSettings(settings);
      applySettingsToDocument();
    });
  });

  document.getElementById('system-accent-switch').addEventListener('change', (e) => {
    settings.useSystemAccent = e.target.selected;
    saveSettings(settings);
    applySettingsToDocument();
    syncSettingsUI();
  });

  document.querySelectorAll('.accent-swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      settings.accentColor = btn.dataset.accent;
      saveSettings(settings);
      applySettingsToDocument();
      syncSettingsUI();
    });
  });

  document.getElementById('search-engine-select').addEventListener('change', (e) => {
    settings.searchEngine = e.target.value;
    saveSettings(settings);
  });

  const importBtn = document.getElementById('import-btn');
  const importInput = document.getElementById('import-input');
  importBtn.addEventListener('click', () => importInput.click());
  importInput.addEventListener('change', handleImportFile);

  const wipeBtn = document.getElementById('wipe-data-btn');
  const confirmDialog = document.getElementById('confirm-wipe-dialog');
  wipeBtn.addEventListener('click', () => confirmDialog.show());
  document.getElementById('confirm-wipe-cancel').addEventListener('click', () => confirmDialog.close());
  document.getElementById('confirm-wipe-confirm').addEventListener('click', () => {
    confirmDialog.close();
    wipeAllData();
  });
}

function handleImportFile(e) {
  const file = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!file) return;

  const reader = new FileReader();
  reader.onload = () => {
    try {
      const data = decodeNtrs(String(reader.result).trim());
      const now = new Date().toISOString();
      const note = {
        id: generateId(),
        title: data.title || 'Geïmporteerde notitie',
        content: data.content || '',
        createdAt: data.createdAt || now,
        updatedAt: now,
      };
      if (Array.isArray(data.drawingStrokes) && data.drawingStrokes.length > 0) {
        note.drawingStrokes = data.drawingStrokes;
      }
      notes.push(note);
      saveNotes(notes);
      renderNotes(currentSearchQuery());
    } catch (err) {
      console.error('Kon .ntrs-bestand niet importeren.', err);
      window.alert('Dit .ntrs-bestand kon niet worden gelezen. Controleer of het bestand niet beschadigd is.');
    }
  };
  reader.readAsText(file);
}

function wipeAllData() {
  localStorage.removeItem(STORAGE_KEYS.notes);
  localStorage.removeItem(STORAGE_KEYS.trash);
  localStorage.removeItem(STORAGE_KEYS.settings);

  notes = [];
  trash = [];
  settings = Object.assign({}, DEFAULT_SETTINGS);

  applySettingsToDocument();
  renderNotes();
  renderTrash();
  syncSettingsUI();
}
