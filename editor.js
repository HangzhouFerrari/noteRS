// =====================================================================
// NoteRS — editor.js
// Deze fase bouwt: afbeeldingen (invoegen/uitlijnen/schalen/bijsnijden),
// pen-modus (vrij tekenen met drukgevoeligheid), split-screen met een
// mini-browser, en de Kern: opslaan (handmatig + autosave elke 5 min),
// exporteren (.pdf via afdrukken / .ntrs), fullscreen en snelkoppelingen.
// De volledige tekstopmaak-balk (lettertype, kleuren, stijlen) volgt
// in een latere fase.
// =====================================================================

const STORAGE_KEYS = { notes: 'noters_notes', settings: 'noters_settings' };
const AUTOSAVE_INTERVAL_MS = 5 * 60 * 1000;

function loadNotesFromStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.notes);
    return raw ? JSON.parse(raw) : [];
  } catch (err) {
    console.error('Kon notities niet lezen uit localStorage.', err);
    return [];
  }
}

function saveNotesToStorage(value) {
  try {
    localStorage.setItem(STORAGE_KEYS.notes, JSON.stringify(value));
  } catch (err) {
    console.error('Kon notities niet opslaan in localStorage.', err);
  }
}

// ---------------------------------------------------------------------
// Notitie laden op basis van ?id= in de URL
// ---------------------------------------------------------------------

const params = new URLSearchParams(window.location.search);
const noteId = params.get('id');

let notes = loadNotesFromStorage();
let currentNote = notes.find((n) => n.id === noteId) || null;

if (!currentNote) {
  document.addEventListener('DOMContentLoaded', () => {
    document.body.innerHTML =
      '<div class="editor-missing-note">' +
      '<p class="md-typescale-body-large">Deze notitie kon niet worden gevonden.</p>' +
      '<a href="index.html">Terug naar NoteRS</a>' +
      '</div>';
  });
} else {
  document.addEventListener('DOMContentLoaded', init);
}

// ---------------------------------------------------------------------
// Opslaan — handmatig (Opslaan-icoon / Ctrl+S) + autosave elke 5 minuten.
// Tussentijdse bewerkingen (tekst, afbeeldingen, pentekeningen) markeren
// de notitie alleen als "gewijzigd"; daadwerkelijk wegschrijven gebeurt
// pas op een van bovenstaande momenten, of bij "Opslaan en sluiten".
// ---------------------------------------------------------------------

let hasUnsavedChanges = false;

function markDirty() {
  hasUnsavedChanges = true;
  updateSaveIndicator();
}

function updateSaveIndicator() {
  const dot = document.getElementById('save-dirty-dot');
  if (dot) dot.classList.toggle('hidden', !hasUnsavedChanges);
}

function saveNote({ silent = false } = {}) {
  if (!currentNote) return;
  currentNote.content = document.getElementById('editor-content').innerHTML;
  currentNote.drawingStrokes = drawingStrokes;
  currentNote.updatedAt = new Date().toISOString();
  notes = notes.map((n) => (n.id === currentNote.id ? currentNote : n));
  saveNotesToStorage(notes);
  hasUnsavedChanges = false;
  updateSaveIndicator();
  if (!silent) showSaveToast();
}

let saveToastTimer = null;
function showSaveToast() {
  const toast = document.getElementById('save-toast');
  toast.classList.remove('hidden');
  // forceer reflow zodat de transitie altijd opnieuw start
  void toast.offsetWidth;
  toast.classList.add('visible');
  clearTimeout(saveToastTimer);
  saveToastTimer = setTimeout(() => {
    toast.classList.remove('visible');
    setTimeout(() => toast.classList.add('hidden'), 200);
  }, 1600);
}

// =====================================================================
// Historie (ongedaan maken / opnieuw)
// Eén gezamenlijke geschiedenis voor tekst, afbeeldingen én tekeningen:
// elke checkpoint is een volledige momentopname van zowel de HTML-inhoud
// van het werkveld als de pentekening. Dit vervangt de losse, beperkte
// browser-eigen undo (document.execCommand('undo'), die geen weet heeft
// van afbeeldingen of het teken-canvas) door één consistent systeem.
// =====================================================================

const MAX_HISTORY = 60;
let historyStack = [];
let historyPointer = -1;
let historyDebounceTimer = null;
let isRestoringHistory = false;

function snapshotState() {
  return {
    html: document.getElementById('editor-content').innerHTML,
    strokes: JSON.parse(JSON.stringify(drawingStrokes)),
  };
}

function statesAreEqual(a, b) {
  return a.html === b.html && JSON.stringify(a.strokes) === JSON.stringify(b.strokes);
}

function updateHistoryButtons() {
  const undoBtn = document.getElementById('undo-btn');
  const redoBtn = document.getElementById('redo-btn');
  if (undoBtn) undoBtn.disabled = historyPointer <= 0;
  if (redoBtn) redoBtn.disabled = historyPointer >= historyStack.length - 1;
}

function initHistory() {
  historyStack = [snapshotState()];
  historyPointer = 0;
  updateHistoryButtons();
}

function recordHistoryCheckpoint() {
  if (isRestoringHistory) return;
  clearTimeout(historyDebounceTimer);

  const snap = snapshotState();
  const last = historyStack[historyPointer];
  if (last && statesAreEqual(last, snap)) return; // niets veranderd sinds de vorige checkpoint

  historyStack = historyStack.slice(0, historyPointer + 1);
  historyStack.push(snap);
  if (historyStack.length > MAX_HISTORY) historyStack.shift();
  historyPointer = historyStack.length - 1;
  updateHistoryButtons();
}

// Tekstinvoer wordt gedebounced tot één checkpoint per "typ-pauze", net als
// de meeste teksteditors — anders zou elke aanslag zijn eigen undo-stap
// worden. Discrete acties (knoppen, afbeeldingen, streken) roepen
// recordHistoryCheckpoint() direct aan via commitChange().
function scheduleHistoryCheckpoint(delay = 600) {
  clearTimeout(historyDebounceTimer);
  historyDebounceTimer = setTimeout(recordHistoryCheckpoint, delay);
}

function commitChange() {
  markDirty();
  recordHistoryCheckpoint();
}

function restoreHistorySnapshot(snap) {
  isRestoringHistory = true;
  document.getElementById('editor-content').innerHTML = snap.html;
  drawingStrokes = JSON.parse(JSON.stringify(snap.strokes));
  selectedImageWrapper = null;
  redrawStrokes();
  markDirty();
  syncToolbarState();
  isRestoringHistory = false;
}

function undo() {
  clearTimeout(historyDebounceTimer);
  if (historyPointer <= 0) return;
  historyPointer--;
  restoreHistorySnapshot(historyStack[historyPointer]);
  updateHistoryButtons();
}

function redo() {
  clearTimeout(historyDebounceTimer);
  if (historyPointer >= historyStack.length - 1) return;
  historyPointer++;
  restoreHistorySnapshot(historyStack[historyPointer]);
  updateHistoryButtons();
}

// =====================================================================
// Afbeeldingen
// =====================================================================

let selectedImageWrapper = null;

function generateImageId() {
  return 'img_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
}

// Afbeeldingen worden als losse HTML-string opgebouwd (i.p.v. losse DOM-
// nodes met per-node addEventListener) omdat de inhoud regelmatig via
// innerHTML wordt herschreven — bij het laden van een notitie, bij .ntrs-
// import, en bij ongedaan maken/opnieuw (zie de Historie hieronder). Losse
// listeners zouden daarbij telkens verloren gaan. In plaats daarvan wordt
// alle interactie (selecteren, uitlijnen, bijsnijden, verwijderen,
// verplaatsen, schalen) via één keer gedelegeerde event listeners op
// #editor-content afgehandeld — zie wireImageInteractions().
function buildImageHtml(src, opts = {}) {
  const id = generateImageId();
  const align = opts.align || 'left';
  const width = opts.width || 320;
  return (
    '<span class="nrs-image" id="' + id + '" contenteditable="false" data-align="' + align + '" style="width:' + width + 'px">' +
    '<img src="' + src + '" alt="" crossorigin="anonymous">' +
    '<span class="nrs-image-toolbar" contenteditable="false">' +
    '<button type="button" class="nrs-image-btn" data-action="align-left" title="Links uitlijnen" aria-label="Links uitlijnen"><md-icon>format_align_left</md-icon></button>' +
    '<button type="button" class="nrs-image-btn" data-action="align-center" title="Centreren" aria-label="Centreren"><md-icon>format_align_center</md-icon></button>' +
    '<button type="button" class="nrs-image-btn" data-action="align-right" title="Rechts uitlijnen" aria-label="Rechts uitlijnen"><md-icon>format_align_right</md-icon></button>' +
    '<span class="nrs-image-toolbar-divider"></span>' +
    '<button type="button" class="nrs-image-btn" data-action="move" title="Verplaatsen" aria-label="Verplaatsen"><md-icon>open_with</md-icon></button>' +
    '<button type="button" class="nrs-image-btn" data-action="crop" title="Bijsnijden" aria-label="Bijsnijden"><md-icon>crop</md-icon></button>' +
    '<button type="button" class="nrs-image-btn" data-action="delete" title="Verwijderen" aria-label="Verwijderen"><md-icon>delete</md-icon></button>' +
    '</span>' +
    '<span class="nrs-image-handle" aria-hidden="true"></span>' +
    '</span>'
  );
}

function updateImageToolbarActiveState(wrapper) {
  const align = wrapper.dataset.align;
  wrapper.querySelectorAll('.nrs-image-btn[data-action^="align-"]').forEach((btn) => {
    btn.dataset.active = String(btn.dataset.action === 'align-' + align);
  });
}

function selectImage(wrapper) {
  if (selectedImageWrapper && selectedImageWrapper !== wrapper) {
    selectedImageWrapper.classList.remove('selected');
  }
  selectedImageWrapper = wrapper;
  wrapper.classList.add('selected');
  updateImageToolbarActiveState(wrapper);
}

function deselectImage() {
  if (selectedImageWrapper) selectedImageWrapper.classList.remove('selected');
  selectedImageWrapper = null;
}

document.addEventListener('click', (e) => {
  if (selectedImageWrapper && !selectedImageWrapper.contains(e.target)) {
    deselectImage();
  }
});

function setImageAlign(wrapper, align) {
  wrapper.dataset.align = align;
  updateImageToolbarActiveState(wrapper);
  commitChange();
}

function exitImageMoveMode(wrapper) {
  wrapper.dataset.moving = 'false';
  wrapper.classList.remove('moving');
  const btn = wrapper.querySelector('[data-action="move"]');
  if (btn) btn.classList.remove('active');
}

function toggleImageMoveMode(wrapper) {
  const isMoving = wrapper.dataset.moving === 'true';
  document.querySelectorAll('.nrs-image[data-moving="true"]').forEach((w) => {
    if (w !== wrapper) exitImageMoveMode(w);
  });
  if (isMoving) {
    exitImageMoveMode(wrapper);
  } else {
    wrapper.dataset.moving = 'true';
    wrapper.classList.add('moving');
    const btn = wrapper.querySelector('[data-action="move"]');
    if (btn) btn.classList.add('active');
  }
}

function startImageResize(e, wrapper) {
  e.preventDefault();
  e.stopPropagation();
  selectImage(wrapper);

  const startX = e.clientX;
  const startWidth = wrapper.getBoundingClientRect().width / getZoomLevel();
  const maxWidth = document.getElementById('editor-content').clientWidth;
  const pointerId = e.pointerId;
  wrapper.setPointerCapture(pointerId);

  function onMove(ev) {
    const delta = (ev.clientX - startX) / getZoomLevel();
    const newWidth = Math.max(60, Math.min(maxWidth, startWidth + delta));
    wrapper.style.width = newWidth + 'px';
  }
  function onUp() {
    wrapper.releasePointerCapture(pointerId);
    wrapper.removeEventListener('pointermove', onMove);
    wrapper.removeEventListener('pointerup', onUp);
    commitChange();
  }
  wrapper.addEventListener('pointermove', onMove);
  wrapper.addEventListener('pointerup', onUp);
}

function startImageMoveDrag(e, wrapper) {
  e.preventDefault();
  wrapper.setPointerCapture(e.pointerId);
  let lastX = e.clientX;
  let lastY = e.clientY;
  let rafPending = false;

  function tick() {
    rafPending = false;
    const range = caretRangeFromPoint(lastX, lastY);
    if (range && !wrapper.contains(range.startContainer)) {
      wrapper.remove();
      range.insertNode(wrapper);
    }
  }
  function onMove(ev) {
    lastX = ev.clientX;
    lastY = ev.clientY;
    if (!rafPending) {
      rafPending = true;
      requestAnimationFrame(tick);
    }
  }
  function onUp() {
    wrapper.releasePointerCapture(e.pointerId);
    wrapper.removeEventListener('pointermove', onMove);
    wrapper.removeEventListener('pointerup', onUp);
    wrapper.removeEventListener('pointercancel', onUp);
    commitChange();
  }
  wrapper.addEventListener('pointermove', onMove);
  wrapper.addEventListener('pointerup', onUp);
  wrapper.addEventListener('pointercancel', onUp);
}

function wireImageInteractions() {
  const editor = document.getElementById('editor-content');

  editor.addEventListener('click', (e) => {
    const actionBtn = e.target.closest('.nrs-image-btn');
    if (actionBtn) {
      e.stopPropagation();
      const wrapper = actionBtn.closest('.nrs-image');
      if (!wrapper) return;
      const action = actionBtn.dataset.action;
      if (action === 'align-left') setImageAlign(wrapper, 'left');
      else if (action === 'align-center') setImageAlign(wrapper, 'center');
      else if (action === 'align-right') setImageAlign(wrapper, 'right');
      else if (action === 'move') toggleImageMoveMode(wrapper);
      else if (action === 'crop') openCropDialogFor(wrapper);
      else if (action === 'delete') {
        if (selectedImageWrapper === wrapper) selectedImageWrapper = null;
        wrapper.remove();
        commitChange();
      }
      return;
    }

    const wrapper = e.target.closest('.nrs-image');
    if (wrapper) {
      e.stopPropagation();
      selectImage(wrapper);
    }
  });

  editor.addEventListener('pointerdown', (e) => {
    const handle = e.target.closest('.nrs-image-handle');
    if (handle) {
      const wrapper = handle.closest('.nrs-image');
      if (wrapper) startImageResize(e, wrapper);
      return;
    }

    const wrapper = e.target.closest('.nrs-image');
    if (wrapper && wrapper.dataset.moving === 'true' && !e.target.closest('.nrs-image-btn')) {
      startImageMoveDrag(e, wrapper);
    }
  });
}

// ---------------------------------------------------------------------
// Invoegen op de cursorpositie
// ---------------------------------------------------------------------

function insertHtmlAtSelection(html) {
  const editor = document.getElementById('editor-content');
  editor.focus();
  const sel = window.getSelection();
  let range;
  if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
    range = sel.getRangeAt(0);
  } else {
    range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
  }
  range.deleteContents();

  const fragment = range.createContextualFragment(html);
  const insertedImage = fragment.querySelector('.nrs-image');
  range.insertNode(fragment);

  if (insertedImage) {
    const after = document.createRange();
    after.setStartAfter(insertedImage);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
  }
  return insertedImage;
}

function caretRangeFromPoint(x, y) {
  if (document.caretRangeFromPoint) return document.caretRangeFromPoint(x, y);
  if (document.caretPositionFromPoint) {
    const pos = document.caretPositionFromPoint(x, y);
    if (!pos) return null;
    const range = document.createRange();
    range.setStart(pos.offsetNode, pos.offset);
    range.collapse(true);
    return range;
  }
  return null;
}

function placeCaretFromPoint(x, y) {
  const range = caretRangeFromPoint(x, y);
  if (!range) return;
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
}

function insertImageFromFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const reader = new FileReader();
  reader.onload = () => {
    const wrapper = insertHtmlAtSelection(buildImageHtml(reader.result, { align: 'left' }));
    if (wrapper) selectImage(wrapper);
    commitChange();
  };
  reader.readAsDataURL(file);
}

function insertImageFromUrl(url) {
  const wrapper = insertHtmlAtSelection(buildImageHtml(url, { align: 'left' }));
  if (wrapper) selectImage(wrapper);
  commitChange();
}

function extractImgSrcFromHtml(html) {
  if (!html) return null;
  const match = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  return match ? match[1] : null;
}

function bindImageInsertion() {
  document.getElementById('insert-image-btn').addEventListener('click', () => {
    document.getElementById('image-file-input').click();
  });
  document.getElementById('image-file-input').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (file) insertImageFromFile(file);
  });

  const editorContent = document.getElementById('editor-content');

  editorContent.addEventListener('dragover', (e) => {
    e.preventDefault();
  });

  editorContent.addEventListener('drop', (e) => {
    e.preventDefault();

    // 1) bestand vanaf het besturingssysteem gesleept
    const file = e.dataTransfer.files && e.dataTransfer.files[0];
    if (file && file.type.startsWith('image/')) {
      placeCaretFromPoint(e.clientX, e.clientY);
      insertImageFromFile(file);
      return;
    }

    // 2) afbeelding gesleept vanuit de mini-browser (cross-origin iframe).
    // Dit is een natieve browser-drag (geen scripttoegang nodig tot de
    // iframe-inhoud), dus dit werkt ook als de website zelf cross-origin is.
    // Al-geplaatste afbeeldingen binnen de notitie verplaatsen gebeurt niet
    // meer via native drag, maar via de expliciete verplaats-modus
    // (zie startImageMoveDrag) — duidelijker te bedienen en werkt ook op
    // touch-apparaten, waar HTML5 drag-and-drop niet betrouwbaar werkt.
    const uri = e.dataTransfer.getData('text/uri-list') || extractImgSrcFromHtml(e.dataTransfer.getData('text/html'));
    if (uri) {
      placeCaretFromPoint(e.clientX, e.clientY);
      insertImageFromUrl(uri);
    }
  });
}

// =====================================================================
// Bijsnijd-dialoog
// =====================================================================

const MIN_CROP_SIZE = 24;
let cropTargetWrapper = null;
let cropRect = { x: 0, y: 0, w: 0, h: 0 };

function renderCropRect() {
  const el = document.getElementById('crop-rect');
  el.style.left = cropRect.x + 'px';
  el.style.top = cropRect.y + 'px';
  el.style.width = cropRect.w + 'px';
  el.style.height = cropRect.h + 'px';
}

function openCropDialogFor(wrapper) {
  const img = wrapper.querySelector('img');
  const cropImageEl = document.getElementById('crop-image');
  cropTargetWrapper = wrapper;
  cropImageEl.src = img.src;
  cropImageEl.onload = () => {
    cropRect = { x: 0, y: 0, w: cropImageEl.clientWidth, h: cropImageEl.clientHeight };
    renderCropRect();
  };
  document.getElementById('crop-dialog').show();
}

function wireCropDialog() {
  const cropImageEl = document.getElementById('crop-image');
  const cropRectEl = document.getElementById('crop-rect');
  const dialog = document.getElementById('crop-dialog');

  cropRectEl.addEventListener('pointerdown', (e) => {
    if (e.target !== cropRectEl) return; // handles hebben hun eigen listener hieronder
    e.preventDefault();
    const startX = e.clientX;
    const startY = e.clientY;
    const start = { ...cropRect };
    const stageW = cropImageEl.clientWidth;
    const stageH = cropImageEl.clientHeight;
    const pointerId = e.pointerId;
    cropRectEl.setPointerCapture(pointerId);

    function onMove(ev) {
      const dx = ev.clientX - startX;
      const dy = ev.clientY - startY;
      cropRect.x = Math.min(Math.max(0, start.x + dx), stageW - start.w);
      cropRect.y = Math.min(Math.max(0, start.y + dy), stageH - start.h);
      renderCropRect();
    }
    function onUp() {
      cropRectEl.releasePointerCapture(pointerId);
      cropRectEl.removeEventListener('pointermove', onMove);
      cropRectEl.removeEventListener('pointerup', onUp);
    }
    cropRectEl.addEventListener('pointermove', onMove);
    cropRectEl.addEventListener('pointerup', onUp);
  });

  cropRectEl.querySelectorAll('.crop-handle').forEach((handle) => {
    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const type = handle.dataset.handle;
      const startX = e.clientX;
      const startY = e.clientY;
      const start = { ...cropRect };
      const stageW = cropImageEl.clientWidth;
      const stageH = cropImageEl.clientHeight;
      const pointerId = e.pointerId;
      handle.setPointerCapture(pointerId);

      function onMove(ev) {
        const dx = ev.clientX - startX;
        const dy = ev.clientY - startY;
        let { x, y, w, h } = start;

        if (type.includes('e')) w = Math.min(stageW - start.x, Math.max(MIN_CROP_SIZE, start.w + dx));
        if (type.includes('s')) h = Math.min(stageH - start.y, Math.max(MIN_CROP_SIZE, start.h + dy));
        if (type.includes('w')) {
          const newW = Math.max(MIN_CROP_SIZE, start.w - dx);
          x = Math.max(0, start.x + start.w - newW);
          w = start.x + start.w - x;
        }
        if (type.includes('n')) {
          const newH = Math.max(MIN_CROP_SIZE, start.h - dy);
          y = Math.max(0, start.y + start.h - newH);
          h = start.y + start.h - y;
        }
        cropRect = { x, y, w, h };
        renderCropRect();
      }
      function onUp() {
        handle.releasePointerCapture(pointerId);
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
      }
      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
    });
  });

  document.getElementById('crop-cancel-btn').addEventListener('click', () => dialog.close());

  document.getElementById('crop-apply-btn').addEventListener('click', () => {
    if (!cropTargetWrapper) {
      dialog.close();
      return;
    }
    const scaleX = cropImageEl.naturalWidth / cropImageEl.clientWidth;
    const scaleY = cropImageEl.naturalHeight / cropImageEl.clientHeight;

    const sx = cropRect.x * scaleX;
    const sy = cropRect.y * scaleY;
    const sw = cropRect.w * scaleX;
    const sh = cropRect.h * scaleY;

    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');

    try {
      ctx.drawImage(cropImageEl, sx, sy, sw, sh, 0, 0, sw, sh);
      const dataUrl = canvas.toDataURL('image/png');
      cropTargetWrapper.querySelector('img').src = dataUrl;
      commitChange();
    } catch (err) {
      console.error('Bijsnijden mislukt, waarschijnlijk door een cross-origin afbeelding.', err);
      window.alert('Deze afbeelding kan niet worden bijgesneden omdat ze van een externe website komt die geen beeldverwerking toestaat.');
    }

    dialog.close();
  });
}

// =====================================================================
// Pen-modus
// =====================================================================

let penActive = false;
let penColor = '#1A2A38';
let penWidth = 4;
let penErasing = false;
let drawingStrokes = [];
let currentStroke = null;

function getPenCanvas() {
  return document.getElementById('pen-canvas');
}
function getPenCtx() {
  return getPenCanvas().getContext('2d');
}

// Het canvas wordt getekend in "logische" (zoom-onafhankelijke) eenheden:
// 1 eenheid komt overeen met 1 CSS-pixel bij 100% zoom. Zo blijft een
// tekening exact uitgelijnd met de tekst/afbeeldingen eronder, ongeacht
// het huidige zoomniveau — zie ook getCanvasPoint() hieronder.
function resizePenCanvas() {
  const canvas = getPenCanvas();
  const wrapper = document.getElementById('editor-page-wrapper');
  const rect = wrapper.getBoundingClientRect(); // al geschaald door CSS zoom
  const dpr = window.devicePixelRatio || 1;
  const zoom = getZoomLevel();

  canvas.style.width = rect.width / zoom + 'px';
  canvas.style.height = rect.height / zoom + 'px';
  canvas.width = Math.max(1, Math.round(rect.width * dpr));
  canvas.height = Math.max(1, Math.round(rect.height * dpr));

  const ctx = getPenCtx();
  ctx.setTransform(dpr * zoom, 0, 0, dpr * zoom, 0, 0);
  redrawStrokes();
}

function redrawStrokes() {
  const canvas = getPenCanvas();
  const dpr = window.devicePixelRatio || 1;
  const zoom = getZoomLevel();
  const ctx = getPenCtx();
  const w = canvas.width / (dpr * zoom);
  const h = canvas.height / (dpr * zoom);
  ctx.clearRect(0, 0, w, h);
  for (const stroke of drawingStrokes) drawStroke(stroke);
  if (currentStroke) drawStroke(currentStroke);
}

function drawStroke(stroke) {
  const ctx = getPenCtx();
  if (!stroke.points || stroke.points.length === 0) return;

  ctx.globalCompositeOperation = stroke.mode === 'erase' ? 'destination-out' : 'source-over';
  ctx.strokeStyle = stroke.color;
  ctx.fillStyle = stroke.color;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (stroke.points.length === 1) {
    const p = stroke.points[0];
    ctx.beginPath();
    ctx.arc(p.x, p.y, (stroke.width * (0.5 + p.p)) / 2, 0, Math.PI * 2);
    ctx.fill();
    return;
  }

  for (let i = 1; i < stroke.points.length; i++) {
    const a = stroke.points[i - 1];
    const b = stroke.points[i];
    ctx.lineWidth = stroke.width * (0.5 + (a.p + b.p) / 2);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }

  ctx.globalCompositeOperation = 'source-over';
}

function getCanvasPoint(e) {
  const rect = getPenCanvas().getBoundingClientRect();
  const zoom = getZoomLevel();
  return {
    x: (e.clientX - rect.left) / zoom,
    y: (e.clientY - rect.top) / zoom,
    p: e.pressure > 0 ? e.pressure : 0.5,
  };
}

function setPenActive(active) {
  penActive = active;
  if (!active && currentStroke) {
    // Een niet-afgemaakte streek (bijv. via Escape onderbroken) wordt niet
    // opgeslagen; het canvas wordt herschilderd zonder die laatste streek.
    currentStroke = null;
    redrawStrokes();
  }
  getPenCanvas().classList.toggle('active', active);
  document.getElementById('pen-toolbar').classList.toggle('hidden', !active);
  document.getElementById('pen-toggle-btn').selected = active;
}

function endCurrentStroke() {
  if (!currentStroke) return;
  drawingStrokes.push(currentStroke);
  currentStroke = null;
  commitChange();
}

function wirePenMode() {
  const toggleBtn = document.getElementById('pen-toggle-btn');
  const eraserBtn = document.getElementById('pen-eraser-btn');
  const widthSlider = document.getElementById('pen-width-slider');
  const widthValue = document.getElementById('pen-width-value');
  const customColor = document.getElementById('pen-custom-color');

  toggleBtn.addEventListener('click', () => setPenActive(!penActive));

  document.querySelectorAll('.pen-swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.pen-swatch').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      penColor = btn.dataset.color;
      customColor.value = penColor;
      penErasing = false;
      eraserBtn.selected = false;
    });
  });

  customColor.addEventListener('input', (e) => {
    document.querySelectorAll('.pen-swatch').forEach((b) => b.classList.remove('active'));
    penColor = e.target.value;
    penErasing = false;
    eraserBtn.selected = false;
  });

  widthSlider.addEventListener('input', (e) => {
    penWidth = Number(e.target.value);
    widthValue.textContent = penWidth + 'px';
  });

  eraserBtn.addEventListener('click', () => {
    penErasing = eraserBtn.selected;
  });

  // De eigen undo-knop van het pen-paneel is een alias voor de algemene
  // Historie-undo: met de gezamenlijke geschiedenis (zie hieronder) is
  // "de laatste wijziging" vrijwel altijd toch de laatste streek terwijl
  // je aan het tekenen bent.
  document.getElementById('pen-undo-btn').addEventListener('click', undo);

  document.getElementById('pen-clear-btn').addEventListener('click', () => {
    if (drawingStrokes.length === 0) return;
    if (!window.confirm('Weet je zeker dat je de hele tekening wilt wissen? Dit kan niet ongedaan worden gemaakt.')) return;
    drawingStrokes = [];
    redrawStrokes();
    commitChange();
  });
}

// ---------------------------------------------------------------------
// Multi-touch: tekenen, knijp-zoom en genegeerde extra aanrakingen
// Alle aanraking-/muis-/pen-input binnen het werkveld loopt via één
// gedeelde pointer-tracker, zodat teken- en zoomgebaren elkaar nooit in
// de weg zitten:
//  - Precies 1 aanraking tegelijk (en pen-modus staat aan) → tekenen.
//  - Een 2e aanraking komt erbij → dat wordt altijd als knijp-zoom
//    geïnterpreteerd; een eventuele lopende streek wordt geannuleerd.
//  - Een 3e (of verdere) aanraking, bijv. een hand die op het scherm
//    rust, wordt genegeerd — het gebaar dat al bezig was loopt door.
// ---------------------------------------------------------------------

let activePointers = new Map();
let pinchState = null;
let strokePointerId = null;

function pointerDistance(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

function wireDocumentPointerGestures() {
  const wrapper = document.getElementById('editor-page-wrapper');
  const canvas = getPenCanvas();

  wrapper.addEventListener('pointerdown', (e) => {
    // Interacties met de afbeeldingstoolbar, het formaat-handvat, of een
    // afbeelding in verplaats-modus worden elders afgehandeld (zie
    // wireImageInteractions) en mogen dit gebaar niet verstoren.
    if (e.target.closest('.nrs-image-btn') || e.target.closest('.nrs-image-handle')) return;
    if (e.target.closest('.nrs-image[data-moving="true"]')) return;

    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointers.size === 2) {
      if (currentStroke) {
        currentStroke = null;
        redrawStrokes();
      }
      strokePointerId = null;
      const pts = [...activePointers.values()];
      pinchState = { startDist: pointerDistance(pts[0], pts[1]), startZoom: getZoomLevel() };
      return;
    }

    if (activePointers.size > 2) return; // extra aanraking: negeren

    if (penActive && e.target.closest('#pen-canvas')) {
      strokePointerId = e.pointerId;
      canvas.setPointerCapture(e.pointerId);
      currentStroke = {
        color: penColor,
        width: penWidth,
        mode: penErasing ? 'erase' : 'draw',
        points: [getCanvasPoint(e)],
      };
    }
  });

  wrapper.addEventListener('pointermove', (e) => {
    if (!activePointers.has(e.pointerId)) return;
    activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (pinchState && activePointers.size === 2) {
      e.preventDefault();
      const pts = [...activePointers.values()];
      const dist = pointerDistance(pts[0], pts[1]);
      if (dist > 0) setZoom(pinchState.startZoom * (dist / pinchState.startDist));
      return;
    }

    if (activePointers.size > 2) return;

    if (penActive && strokePointerId === e.pointerId && currentStroke) {
      currentStroke.points.push(getCanvasPoint(e));
      const pts = currentStroke.points;
      drawStroke({ ...currentStroke, points: pts.slice(-2) });
    }
  });

  function releasePointer(e) {
    activePointers.delete(e.pointerId);
    if (pinchState && activePointers.size < 2) pinchState = null;
    if (strokePointerId === e.pointerId) {
      strokePointerId = null;
      endCurrentStroke();
    }
  }
  wrapper.addEventListener('pointerup', releasePointer);
  wrapper.addEventListener('pointercancel', releasePointer);

  new ResizeObserver(resizePenCanvas).observe(wrapper);
}

// =====================================================================
// Zoom
// Laat toe om in het document zelf in en uit te zoomen: knoppen, Ctrl/Cmd
// + scrollwiel, Ctrl/Cmd +/-/0, en het knijpgebaar hierboven. Gebruikt de
// CSS `zoom`-eigenschap (i.p.v. transform: scale) omdat die de layout
// natuurlijk laat meeschalen zonder overlap met omliggende elementen.
// =====================================================================

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.5;
const ZOOM_STEP = 0.1;
const ZOOM_STORAGE_KEY = 'noters_zoom';
let zoomLevel = 1;

function getZoomLevel() {
  return zoomLevel;
}

function setZoom(next) {
  zoomLevel = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
  document.getElementById('editor-page-wrapper').style.zoom = String(zoomLevel);
  document.getElementById('zoom-level-label').textContent = Math.round(zoomLevel * 100) + '%';
  // rAF vangt een eigenaardigheid in sommige browsers op waarbij
  // getBoundingClientRect() vlak na een zoom-wijziging nog even de oude
  // maat teruggeeft; na een frame wachten is de layout altijd bijgewerkt.
  requestAnimationFrame(resizePenCanvas);
  try {
    localStorage.setItem(ZOOM_STORAGE_KEY, String(zoomLevel));
  } catch {
    /* localStorage kan uitgeschakeld zijn (bijv. privénavigatie); zoom werkt dan alleen voor deze sessie */
  }
}

function wireZoomControls() {
  document.getElementById('zoom-in-btn').addEventListener('click', () => setZoom(zoomLevel + ZOOM_STEP));
  document.getElementById('zoom-out-btn').addEventListener('click', () => setZoom(zoomLevel - ZOOM_STEP));
  document.getElementById('zoom-level-label').addEventListener('click', () => setZoom(1));

  document.getElementById('note-pane').addEventListener(
    'wheel',
    (e) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      setZoom(zoomLevel + (e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP));
    },
    { passive: false }
  );

  let saved = null;
  try {
    saved = parseFloat(localStorage.getItem(ZOOM_STORAGE_KEY));
  } catch {
    /* negeer stil */
  }
  setZoom(saved && !Number.isNaN(saved) ? saved : 1);
}

// =====================================================================
// Split-screen / mini-browser
// =====================================================================

let splitActive = false;
let currentMinibrowserUrl = null;
let lastSearchResults = [];
let lastSearchQuery = '';

function looksLikeUrl(value) {
  if (/^https?:\/\//i.test(value)) return true;
  return /^[\w-]+(\.[\w-]+)+(\/.*)?$/i.test(value) && !value.includes(' ');
}

function normalizeToUrl(value) {
  return /^https?:\/\//i.test(value) ? value : 'https://' + value;
}

// ---------------------------------------------------------------------
// Mini-browser UI-status
// Geen iframe meer: dit paneel toont ofwel een placeholder, een
// laad-indicator, een foutmelding, een lijst zoekresultaten, of de
// leesweergave van één pagina — precies één daarvan tegelijk.
// ---------------------------------------------------------------------

function setMinibrowserView(view) {
  const ids = ['minibrowser-placeholder', 'minibrowser-loading', 'minibrowser-error', 'minibrowser-results', 'minibrowser-reader'];
  ids.forEach((id) => document.getElementById(id).classList.toggle('hidden', id !== view));
}

function showMinibrowserError(message, externalUrl) {
  document.getElementById('minibrowser-error-text').textContent = message;
  const externalBtn = document.getElementById('minibrowser-error-external-btn');
  if (externalUrl) {
    externalBtn.classList.remove('hidden');
    externalBtn.onclick = () => window.open(externalUrl, '_blank', 'noopener');
  } else {
    externalBtn.classList.add('hidden');
  }
  setMinibrowserView('minibrowser-error');
}

// ---------------------------------------------------------------------
// Jina Reader: haalt een leesbare tekstversie van een URL op, of
// doorzoekt het web en geeft de top-resultaten terug als tekst. Er wordt
// niets ingebed — de tekst wordt na omzetting naar HTML (en ontsmetting
// via DOMPurify) gewoon in dit paneel gezet, dus X-Frame-Options/CSP van
// de bronwebsite speelt hier geen rol.
// Standaard (platte-tekst) respons-formaat, zonder extra headers nodig:
//   Title: ...
//   URL Source: ...
//   Markdown Content:
//   <inhoud>
// ---------------------------------------------------------------------

function parseJinaBlock(text, fallbackUrl) {
  const titleMatch = text.match(/^Title:\s*(.*)$/m);
  const sourceMatch = text.match(/^URL Source:\s*(.*)$/m);
  const markerIdx = text.indexOf('Markdown Content:');
  const content = markerIdx !== -1 ? text.slice(markerIdx + 'Markdown Content:'.length).trim() : text.trim();
  return {
    title: titleMatch ? titleMatch[1].trim() : (fallbackUrl || 'Zonder titel'),
    url: sourceMatch ? sourceMatch[1].trim() : (fallbackUrl || ''),
    content,
  };
}

function parseJinaSearchResults(text) {
  const blocks = text.split(/(?=^Title:\s*)/m).map((b) => b.trim()).filter(Boolean);
  if (blocks.length === 0) return [];
  return blocks.map((block) => parseJinaBlock(block, '')).filter((r) => r.title || r.content);
}

function renderMarkdownSafely(markdown) {
  if (!window.marked || !window.DOMPurify) {
    // Bibliotheken nog niet geladen (bijv. trage verbinding): toon de
    // ruwe tekst zodat er in elk geval iets leesbaars staat.
    const pre = document.createElement('pre');
    pre.textContent = markdown;
    return pre.outerHTML;
  }
  return window.DOMPurify.sanitize(window.marked.parse(markdown));
}

async function performMinibrowserSearch(query) {
  lastSearchQuery = query;
  setMinibrowserView('minibrowser-loading');
  try {
    const res = await fetch('https://s.jina.ai/' + encodeURIComponent(query));
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    lastSearchResults = parseJinaSearchResults(text);
    renderMinibrowserResults();
  } catch (err) {
    console.error('Zoeken via de Reader-dienst is mislukt.', err);
    showMinibrowserError('Zoeken is niet gelukt. Controleer je internetverbinding en probeer het opnieuw.');
  }
}

async function openMinibrowserReader(url) {
  setMinibrowserView('minibrowser-loading');
  currentMinibrowserUrl = url;
  try {
    const res = await fetch('https://r.jina.ai/' + url);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    const parsed = parseJinaBlock(text, url);
    renderMinibrowserReader(parsed);
  } catch (err) {
    console.error('Pagina laden via de Reader-dienst is mislukt.', err);
    showMinibrowserError('Deze pagina kon niet worden geladen.', url);
  }
}

function renderMinibrowserResults() {
  const container = document.getElementById('minibrowser-results');
  container.innerHTML = '';

  if (lastSearchResults.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'minibrowser-empty';
    empty.textContent = 'Geen resultaten gevonden voor "' + lastSearchQuery + '".';
    container.appendChild(empty);
  } else {
    lastSearchResults.slice(0, 8).forEach((r) => {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'minibrowser-result-card';

      const title = document.createElement('p');
      title.className = 'minibrowser-result-title';
      title.textContent = r.title;

      const url = document.createElement('p');
      url.className = 'minibrowser-result-url';
      url.textContent = r.url;

      const snippet = document.createElement('p');
      snippet.className = 'minibrowser-result-snippet';
      snippet.textContent = r.content.replace(/\s+/g, ' ').trim().slice(0, 160);

      card.append(title, url, snippet);
      card.addEventListener('click', () => openMinibrowserReader(r.url));
      container.appendChild(card);
    });
  }

  setMinibrowserView('minibrowser-results');
}

function renderMinibrowserReader(parsed) {
  document.getElementById('minibrowser-reader-title').textContent = parsed.title;
  const sourceLink = document.getElementById('minibrowser-reader-source');
  sourceLink.textContent = parsed.url;
  sourceLink.href = parsed.url;
  document.getElementById('minibrowser-reader-content').innerHTML = renderMarkdownSafely(parsed.content);
  document.getElementById('minibrowser-back-btn').classList.toggle('hidden', lastSearchResults.length === 0);
  setMinibrowserView('minibrowser-reader');
}

function handleMinibrowserSubmit(rawInput) {
  const value = (rawInput || '').trim();
  if (!value) return;

  if (looksLikeUrl(value)) {
    lastSearchResults = [];
    openMinibrowserReader(normalizeToUrl(value));
  } else {
    performMinibrowserSearch(value);
  }
}

function initSplitter() {
  const splitter = document.getElementById('splitter');
  const splitContainer = document.getElementById('split-container');
  const minibrowserPane = document.getElementById('minibrowser-pane');
  const notePane = document.getElementById('note-pane');
  let dragging = false;

  splitter.addEventListener('pointerdown', (e) => {
    dragging = true;
    splitter.setPointerCapture(e.pointerId);
  });

  splitter.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const rect = splitContainer.getBoundingClientRect();
    const isStacked = window.matchMedia('(max-width: 768px)').matches;

    if (isStacked) {
      let percent = ((e.clientY - rect.top) / rect.height) * 100;
      percent = Math.min(80, Math.max(20, percent));
      notePane.style.flexBasis = percent + '%';
      minibrowserPane.style.flexBasis = (100 - percent) + '%';
    } else {
      let percent = ((e.clientX - rect.left) / rect.width) * 100;
      percent = Math.min(80, Math.max(20, percent));
      minibrowserPane.style.flexBasis = percent + '%';
      notePane.style.flexBasis = (100 - percent) + '%';
    }
    resizePenCanvas();
  });

  splitter.addEventListener('pointerup', (e) => {
    dragging = false;
    splitter.releasePointerCapture(e.pointerId);
  });
}

function wireSplitScreen() {
  const splitContainer = document.getElementById('split-container');
  const splitToggleBtn = document.getElementById('split-toggle-btn');
  const input = document.getElementById('minibrowser-search-input');

  splitToggleBtn.addEventListener('click', () => {
    splitActive = !splitActive;
    splitContainer.classList.toggle('split-active', splitActive);
    splitToggleBtn.classList.toggle('active', splitActive);
    splitToggleBtn.setAttribute('aria-pressed', String(splitActive));
    requestAnimationFrame(resizePenCanvas);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') handleMinibrowserSubmit(input.value);
  });
  document.getElementById('minibrowser-go-btn').addEventListener('click', () => {
    handleMinibrowserSubmit(input.value);
  });
  document.getElementById('minibrowser-back-btn').addEventListener('click', renderMinibrowserResults);

  // Links binnen een gelezen artikel navigeren binnen dit paneel verder
  // (weer via de Reader), in plaats van de hele NoteRS-tab weg te
  // navigeren naar een externe site.
  document.getElementById('minibrowser-reader-content').addEventListener('click', (e) => {
    const link = e.target.closest('a[href]');
    if (!link) return;
    e.preventDefault();
    try {
      const absoluteUrl = new URL(link.getAttribute('href'), currentMinibrowserUrl || window.location.href).href;
      openMinibrowserReader(absoluteUrl);
    } catch {
      /* ongeldige of niet-oplosbare link; negeer stil */
    }
  });

  initSplitter();

  window.addEventListener('resize', () => requestAnimationFrame(resizePenCanvas));
}

// =====================================================================
// Kern: exporteren, fullscreen, sluiten-met-waarschuwing, snelkoppelingen
// =====================================================================

function sanitizeFileName(name) {
  return (name || 'notitie').replace(/[\\/:*?"<>|]+/g, '_').trim() || 'notitie';
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function exportAsNtrs() {
  const payload = {
    version: 1,
    title: currentNote.title,
    content: document.getElementById('editor-content').innerHTML,
    drawingStrokes,
    createdAt: currentNote.createdAt,
  };
  // Unicode-veilige Base64-codering (zie ook de decoder in app.js op de homepage).
  const base64 = btoa(unescape(encodeURIComponent(JSON.stringify(payload))));
  downloadBlob(new Blob([base64], { type: 'text/plain' }), sanitizeFileName(currentNote.title) + '.ntrs');
}

function exportAsPdf() {
  if (!window.html2canvas || !window.jspdf) {
    window.alert('De PDF-export kon niet laden (controleer je internetverbinding) — probeer het opnieuw, of exporteer ondertussen als .ntrs.');
    return;
  }

  const target = document.getElementById('editor-page-wrapper');

  // html2canvas rasterisert de notitiepagina (inclusief zwevende
  // afbeeldingen en de pen-canvas) naar een afbeelding; jsPDF plakt die
  // afbeelding vervolgens, eventueel over meerdere A4-pagina's verdeeld,
  // in een downloadbaar PDF-bestand. useCORS geeft eigen geüploade
  // afbeeldingen en CORS-vriendelijke externe afbeeldingen de beste kans
  // om mee te renderen; afbeeldingen zonder CORS-toestemming kunnen
  // alsnog leeg blijven in de uiteindelijke PDF.
  window
    .html2canvas(target, { backgroundColor: '#ffffff', scale: 2, useCORS: true })
    .then((canvas) => {
      const { jsPDF } = window.jspdf;
      const pdf = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
      const pageWidth = pdf.internal.pageSize.getWidth();
      const pageHeight = pdf.internal.pageSize.getHeight();
      const imgWidth = pageWidth;
      const imgHeight = (canvas.height * imgWidth) / canvas.width;
      const imgData = canvas.toDataURL('image/png');

      let heightLeft = imgHeight;
      let position = 0;

      pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
      heightLeft -= pageHeight;

      while (heightLeft > 0) {
        position -= pageHeight;
        pdf.addPage();
        pdf.addImage(imgData, 'PNG', 0, position, imgWidth, imgHeight);
        heightLeft -= pageHeight;
      }

      pdf.save(sanitizeFileName(currentNote.title) + '.pdf');
    })
    .catch((err) => {
      console.error('PDF-export mislukt.', err);
      window.alert('Er ging iets mis bij het maken van de PDF. Mogelijk bevat de notitie een afbeelding van een externe website die dit blokkeert.');
    });
}

function wireExportDialog() {
  const dialog = document.getElementById('export-dialog');
  document.getElementById('export-btn').addEventListener('click', () => dialog.show());
  document.getElementById('export-cancel-btn').addEventListener('click', () => dialog.close());
  document.getElementById('export-pdf-option').addEventListener('click', () => {
    dialog.close();
    setTimeout(exportAsPdf, 250); // laat de dialoog-animatie eerst afronden
  });
  document.getElementById('export-ntrs-option').addEventListener('click', () => {
    dialog.close();
    exportAsNtrs();
  });
}

// =====================================================================
// Opmaaklint
// =====================================================================

const FONT_SIZE_PRESETS = [8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];
const RECENT_COLORS_MAX = 5;
let recentTextColors = [];
let recentHighlightColors = [];

// ---------------------------------------------------------------------
// Generieke popover-helpers (DIV-dropdowns, MS Word-stijl)
// ---------------------------------------------------------------------

function closeAllToolbarPopovers(except) {
  document.querySelectorAll('.toolbar-popover').forEach((pop) => {
    if (pop === except) return;
    pop.classList.add('hidden');
    const trigger = pop.previousElementSibling;
    if (trigger) trigger.setAttribute('aria-expanded', 'false');
  });
}

function togglePopover(triggerBtn, popoverEl) {
  const willOpen = popoverEl.classList.contains('hidden');
  closeAllToolbarPopovers(willOpen ? popoverEl : null);
  popoverEl.classList.toggle('hidden', !willOpen);
  triggerBtn.setAttribute('aria-expanded', String(willOpen));
}

document.addEventListener('click', (e) => {
  if (!e.target.closest('.toolbar-popover-wrap')) closeAllToolbarPopovers();
});

// ---------------------------------------------------------------------
// Selectie bewaren/herstellen
// execCommand werkt op de huidige selectie; zodra je in een popover
// klikt verliest het werkveld de focus en dus de selectie, dus we
// slaan 'm op bij het openen van een popover en herstellen 'm vlak
// vóór het toepassen van de opmaak.
// ---------------------------------------------------------------------

let savedRange = null;

function saveCurrentSelection() {
  const editor = document.getElementById('editor-content');
  const sel = window.getSelection();
  if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
    savedRange = sel.getRangeAt(0).cloneRange();
  }
}

function restoreSavedSelection() {
  const editor = document.getElementById('editor-content');
  editor.focus();
  if (!savedRange) return;
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(savedRange);
}

// ---------------------------------------------------------------------
// Historie
// ---------------------------------------------------------------------

function wireHistoryButtons() {
  document.getElementById('undo-btn').addEventListener('click', undo);
  document.getElementById('redo-btn').addEventListener('click', redo);
}

// ---------------------------------------------------------------------
// Lettertype
// ---------------------------------------------------------------------

function applyFontName(fontName) {
  restoreSavedSelection();
  document.execCommand('fontName', false, fontName);
  document.getElementById('font-name-label').textContent = fontName;
  document.getElementById('font-name-label').style.fontFamily = fontName;
  commitChange();
}

function wireFontNamePopover() {
  const btn = document.getElementById('font-name-btn');
  const popover = document.getElementById('font-name-popover');

  btn.addEventListener('click', () => {
    saveCurrentSelection();
    togglePopover(btn, popover);
  });

  popover.querySelectorAll('.toolbar-popover-option').forEach((opt) => {
    opt.addEventListener('click', () => {
      applyFontName(opt.dataset.font);
      popover.classList.add('hidden');
      btn.setAttribute('aria-expanded', 'false');
    });
  });
}

// ---------------------------------------------------------------------
// Lettergrootte
// execCommand('fontSize') ondersteunt alleen de zeven HTML-niveaus 1-7 en
// nestte in de praktijk <font size="7">-tags in elkaar, wat inconsistente
// resultaten gaf (bijv. 18px die kleiner oogde dan 12px omdat stijlen
// van geneste/omliggende elementen bleven meetellen). We wrappen de
// selectie daarom zelf in één schone <span style="font-size:Npx">, en
// verwijderen eerst eventuele font-size-spans die al binnen de selectie
// zaten, zodat groottes nooit stapelen of conflicteren.
// ---------------------------------------------------------------------

function unwrapFontSizeSpansIn(range) {
  const editor = document.getElementById('editor-content');
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_ELEMENT, {
    acceptNode: (node) =>
      node.tagName === 'SPAN' && node.style.fontSize && range.intersectsNode(node)
        ? NodeFilter.FILTER_ACCEPT
        : NodeFilter.FILTER_SKIP,
  });
  const spans = [];
  let n;
  while ((n = walker.nextNode())) spans.push(n);
  spans.forEach((span) => {
    const parent = span.parentNode;
    while (span.firstChild) parent.insertBefore(span.firstChild, span);
    parent.removeChild(span);
  });
}

function applyFontSizePx(px) {
  const size = Math.min(144, Math.max(6, Math.round(Number(px) || 14)));
  restoreSavedSelection();

  const sel = window.getSelection();
  const editor = document.getElementById('editor-content');

  if (sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed && editor.contains(sel.anchorNode)) {
    const range = sel.getRangeAt(0);
    unwrapFontSizeSpansIn(range);

    // De selectie kan na het unwrappen ongeldig zijn geworden; herstel 'm
    // via de bewaarde grenzen zodat we opnieuw een geldige Range hebben.
    const freshRange = sel.rangeCount > 0 ? sel.getRangeAt(0) : range;

    const span = document.createElement('span');
    span.style.fontSize = size + 'px';
    try {
      span.appendChild(freshRange.extractContents());
      freshRange.insertNode(span);
    } catch {
      /* zeldzame Range-edge-case (bijv. selectie over meerdere blokken); negeer stil */
    }

    sel.removeAllRanges();
    const after = document.createRange();
    after.selectNodeContents(span);
    sel.addRange(after);
    editor.normalize();
  } else {
    // Geen selectie: nieuwe tekst vanaf de cursor moet de nieuwe grootte
    // krijgen. We zetten een lege span met de juiste grootte neer en
    // plaatsen de cursor erin, zodat getypte tekens erin belanden.
    editor.focus();
    const range = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    if (range) {
      const span = document.createElement('span');
      span.style.fontSize = size + 'px';
      span.appendChild(document.createTextNode('\u200b'));
      range.insertNode(span);
      const after = document.createRange();
      after.setStart(span.firstChild, 1);
      after.collapse(true);
      sel.removeAllRanges();
      sel.addRange(after);
    }
  }

  document.getElementById('font-size-input').value = size;
  commitChange();
}

function buildFontSizePopoverOptions() {
  const popover = document.getElementById('font-size-popover');
  popover.innerHTML = '';
  FONT_SIZE_PRESETS.forEach((size) => {
    const opt = document.createElement('button');
    opt.type = 'button';
    opt.className = 'toolbar-popover-option';
    opt.textContent = size + 'px';
    opt.addEventListener('click', () => {
      applyFontSizePx(size);
      popover.classList.add('hidden');
      document.getElementById('font-size-menu-btn').setAttribute('aria-expanded', 'false');
    });
    popover.appendChild(opt);
  });
}

function wireFontSizeControl() {
  buildFontSizePopoverOptions();

  const input = document.getElementById('font-size-input');
  const menuBtn = document.getElementById('font-size-menu-btn');
  const popover = document.getElementById('font-size-popover');

  document.getElementById('font-size-decrease-btn').addEventListener('click', () => {
    saveCurrentSelection();
    applyFontSizePx(Number(input.value) - 1);
  });
  document.getElementById('font-size-increase-btn').addEventListener('click', () => {
    saveCurrentSelection();
    applyFontSizePx(Number(input.value) + 1);
  });

  input.addEventListener('focus', saveCurrentSelection);
  input.addEventListener('change', () => applyFontSizePx(input.value));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      applyFontSizePx(input.value);
    }
  });

  menuBtn.addEventListener('click', () => {
    saveCurrentSelection();
    togglePopover(menuBtn, popover);
  });
}

// ---------------------------------------------------------------------
// Stijlen (vet, cursief, onderstreept, doorhalen)
// ---------------------------------------------------------------------

function wireStyleButtons() {
  const map = [
    ['bold-btn', 'bold'],
    ['italic-btn', 'italic'],
    ['underline-btn', 'underline'],
    ['strike-btn', 'strikeThrough'],
  ];
  map.forEach(([id, command]) => {
    document.getElementById(id).addEventListener('click', () => {
      document.getElementById('editor-content').focus();
      document.execCommand(command);
      commitChange();
      syncToolbarState();
    });
  });
}

function getEffectiveStyleAtSelection(propGetter) {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  let node = sel.anchorNode;
  if (!node) return null;
  if (node.nodeType === Node.TEXT_NODE) node = node.parentElement;
  while (node && node.id !== 'editor-content') {
    const value = propGetter(node);
    if (value) return value;
    node = node.parentElement;
  }
  return null;
}

function syncToolbarState() {
  const editor = document.getElementById('editor-content');
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !editor.contains(sel.anchorNode)) return;

  try {
    document.getElementById('bold-btn').selected = document.queryCommandState('bold');
    document.getElementById('italic-btn').selected = document.queryCommandState('italic');
    document.getElementById('underline-btn').selected = document.queryCommandState('underline');
    document.getElementById('strike-btn').selected = document.queryCommandState('strikeThrough');
  } catch {
    /* queryCommandState kan in zeldzame gevallen falen buiten een geldige selectie; negeer dan stil */
  }

  const sizePx = getEffectiveStyleAtSelection((el) => (el.style && el.style.fontSize ? parseInt(el.style.fontSize, 10) : null));
  if (sizePx) document.getElementById('font-size-input').value = sizePx;

  const fontFamily = getEffectiveStyleAtSelection((el) => {
    if (el.tagName === 'FONT' && el.getAttribute('face')) return el.getAttribute('face');
    if (el.style && el.style.fontFamily) return el.style.fontFamily.replace(/['"]/g, '').split(',')[0];
    return null;
  });
  if (fontFamily) {
    const label = document.getElementById('font-name-label');
    label.textContent = fontFamily;
    label.style.fontFamily = fontFamily;
  }
}

// ---------------------------------------------------------------------
// Tekstkleur & Markeringskleur
// Kleurkiezer dropdown-layout per spec: 5 standaardkleuren (1 automatisch
// resp. "geen"), daaronder 5 recent gekozen kleuren, daaronder een
// aangepaste kleurkiezer.
// ---------------------------------------------------------------------

function renderRecentColorRow(rowEl, colors, onPick) {
  rowEl.innerHTML = '';
  colors.forEach((color) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pen-swatch';
    btn.style.setProperty('--swatch-color', color);
    btn.title = color;
    btn.addEventListener('click', () => onPick(color));
    rowEl.appendChild(btn);
  });
}

function pushRecentColor(list, color) {
  const next = [color, ...list.filter((c) => c !== color)];
  return next.slice(0, RECENT_COLORS_MAX);
}

function applyTextColor(color) {
  restoreSavedSelection();
  if (color === 'currentColor') {
    document.execCommand('foreColor', false, 'inherit');
    document.getElementById('text-color-indicator').className = 'text-color-indicator is-auto';
  } else {
    document.execCommand('foreColor', false, color);
    document.getElementById('text-color-indicator').className = 'text-color-indicator';
    document.getElementById('text-color-indicator').style.background = color;
    recentTextColors = pushRecentColor(recentTextColors, color);
    renderRecentColorRow(document.getElementById('text-color-recent-row'), recentTextColors, applyTextColor);
  }
  commitChange();
}

function applyHighlightColor(color) {
  restoreSavedSelection();
  if (color === 'transparent') {
    document.execCommand('hiliteColor', false, 'transparent');
    document.getElementById('highlight-color-indicator').className = 'text-color-indicator is-none';
  } else {
    document.execCommand('hiliteColor', false, color);
    document.getElementById('highlight-color-indicator').className = 'text-color-indicator';
    document.getElementById('highlight-color-indicator').style.background = color;
    recentHighlightColors = pushRecentColor(recentHighlightColors, color);
    renderRecentColorRow(document.getElementById('highlight-color-recent-row'), recentHighlightColors, applyHighlightColor);
  }
  commitChange();
}

function wireColorPopover({ btnId, popoverId, customInputId, swatchSelector, applyFn }) {
  const btn = document.getElementById(btnId);
  const popover = document.getElementById(popoverId);
  const customInput = document.getElementById(customInputId);

  btn.addEventListener('click', () => {
    saveCurrentSelection();
    togglePopover(btn, popover);
  });

  popover.querySelectorAll(swatchSelector).forEach((swatch) => {
    swatch.addEventListener('click', () => {
      applyFn(swatch.dataset.color);
      popover.classList.add('hidden');
      btn.setAttribute('aria-expanded', 'false');
    });
  });

  customInput.addEventListener('input', (e) => {
    applyFn(e.target.value);
  });
  customInput.addEventListener('click', () => saveCurrentSelection());
}

function wireColorPopovers() {
  wireColorPopover({
    btnId: 'text-color-btn',
    popoverId: 'text-color-popover',
    customInputId: 'text-color-custom-input',
    swatchSelector: '.color-popover-row:first-child .pen-swatch',
    applyFn: applyTextColor,
  });
  wireColorPopover({
    btnId: 'highlight-color-btn',
    popoverId: 'highlight-color-popover',
    customInputId: 'highlight-color-custom-input',
    swatchSelector: '.color-popover-row:first-child .pen-swatch',
    applyFn: applyHighlightColor,
  });
}

// ---------------------------------------------------------------------
// Alles samenbrengen
// ---------------------------------------------------------------------

function wireFormattingToolbar() {
  wireHistoryButtons();
  wireFontNamePopover();
  wireFontSizeControl();
  wireStyleButtons();
  wireColorPopovers();

  document.addEventListener('selectionchange', () => {
    const editor = document.getElementById('editor-content');
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
      syncToolbarState();
    }
  });
}

function wireFullscreen() {
  const btn = document.getElementById('fullscreen-btn');
  btn.addEventListener('click', () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.().catch(() => {
        /* sommige browsers/iframes staan fullscreen niet toe; negeer stil */
      });
    } else {
      document.exitFullscreen?.();
    }
  });
  document.addEventListener('fullscreenchange', () => {
    btn.querySelector('md-icon').textContent = document.fullscreenElement ? 'fullscreen_exit' : 'fullscreen';
  });
}

function wireCloseAndUnsavedDialog() {
  const dialog = document.getElementById('unsaved-dialog');

  document.getElementById('editor-close-btn').addEventListener('click', () => {
    if (hasUnsavedChanges) {
      dialog.show();
    } else {
      window.location.href = 'index.html';
    }
  });

  document.getElementById('unsaved-cancel-btn').addEventListener('click', () => dialog.close());
  document.getElementById('unsaved-discard-btn').addEventListener('click', () => {
    dialog.close();
    window.location.href = 'index.html';
  });
  document.getElementById('unsaved-save-btn').addEventListener('click', () => {
    saveNote({ silent: true });
    dialog.close();
    window.location.href = 'index.html';
  });

  // Vangnet voor het sluiten van het tabblad/verversen buiten de
  // app-eigen sluitknop om.
  window.addEventListener('beforeunload', (e) => {
    if (!hasUnsavedChanges) return;
    e.preventDefault();
    e.returnValue = '';
  });
}

function wireKeyboardShortcuts() {
  window.addEventListener('keydown', (e) => {
    const ctrlOrCmd = e.ctrlKey || e.metaKey;

    if (ctrlOrCmd) {
      const key = e.key.toLowerCase();

      if (key === 's') {
        e.preventDefault();
        saveNote();
        return;
      }
      if (key === 'z' && e.shiftKey) {
        e.preventDefault();
        redo();
        return;
      }
      if (key === 'z') {
        e.preventDefault();
        undo();
        return;
      }
      if (key === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if (key === 'b') {
        e.preventDefault();
        document.execCommand('bold');
        commitChange();
        syncToolbarState();
        return;
      }
      if (key === 'i') {
        e.preventDefault();
        document.execCommand('italic');
        commitChange();
        syncToolbarState();
        return;
      }
      if (key === '=' || key === '+') {
        e.preventDefault();
        setZoom(zoomLevel + ZOOM_STEP);
        return;
      }
      if (key === '-') {
        e.preventDefault();
        setZoom(zoomLevel - ZOOM_STEP);
        return;
      }
      if (key === '0') {
        e.preventDefault();
        setZoom(1);
        return;
      }
      return;
    }

    // Aanvullende logische snelkoppeling: Escape verlaat pen-modus of
    // haalt de selectie van een afbeelding weg, zodat je snel terug kunt
    // naar gewoon typen zonder de muis te gebruiken.
    if (e.key === 'Escape') {
      if (penActive) {
        setPenActive(false);
      } else if (selectedImageWrapper) {
        deselectImage();
      }
    }
  });
}

function startAutosave() {
  setInterval(() => {
    if (hasUnsavedChanges) saveNote({ silent: true });
  }, AUTOSAVE_INTERVAL_MS);
}

// =====================================================================
// Init
// =====================================================================

async function init() {
  document.getElementById('editor-note-title').textContent = currentNote.title;
  document.getElementById('editor-content').innerHTML = currentNote.content || '';
  drawingStrokes = Array.isArray(currentNote.drawingStrokes) ? currentNote.drawingStrokes : [];
  initHistory();

  document.getElementById('editor-content').addEventListener('input', () => {
    markDirty();
    scheduleHistoryCheckpoint();
  });
  document.getElementById('save-btn').addEventListener('click', () => saveNote());

  bindImageInsertion();
  wireImageInteractions();
  wireFormattingToolbar();
  wirePenMode();
  wireDocumentPointerGestures();
  wireZoomControls();
  wireSplitScreen();
  wireFullscreen();
  wireCloseAndUnsavedDialog();
  wireKeyboardShortcuts();
  startAutosave();

  // md-dialog moet geregistreerd zijn voordat we .show()/.close() aanroepen
  await customElements.whenDefined('md-dialog');
  wireCropDialog();
  wireExportDialog();

  resizePenCanvas();
}
