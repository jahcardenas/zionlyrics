// ==========================================================
// WORDY — modal, CRUD y preview
// - rows: 1-3 filas × 2-3 columnas de texto
// - styles[row][col]: override por celda { font?, bold?, italic?, underline?, strike?, color? }
// - Si no hay override, hereda de contentStyles.wordyNFont del monitor
// ==========================================================

let _activeCell = { row: 0, col: 0 };

function defaultWordyDraft() {
    return {
        rows: [['', '', '']],
        styles: [[{}, {}, {}]]
    };
}

function openWordyModal(el, ev) {
    if (ModalManager.isOpen('wordy-add-modal')) {
        ModalManager.close(null, null, 'wordy-add-modal');
    }
    openModal(el, ev, 'wordy-add-modal');
}

function _ensureStylesShape() {
    if (!state.wordyDraft) return;
    const rows = state.wordyDraft.rows || [];
    if (!state.wordyDraft.styles) state.wordyDraft.styles = [];
    while (state.wordyDraft.styles.length < rows.length) state.wordyDraft.styles.push([{}, {}, {}]);
    state.wordyDraft.styles.forEach(r => { for (let c = 0; c < 3; c++) if (!r[c]) r[c] = {}; });
}

function renderWordyModalRows() {
    const container = $('wordy-rows-container');
    if (!container || !state.wordyDraft) return;

    _ensureStylesShape();
    const rows = state.wordyDraft.rows;
    const placeholders = [setLang('str370'), setLang('str371'), setLang('str372')];
    let html = '';

    rows.forEach((row, r) => {
        html += `<div class="wordy-row">`;
        [0, 1, 2].forEach(c => {
            const val = String(row[c] || '').replace(/"/g, '&quot;');
            const active = (_activeCell.row === r && _activeCell.col === c) ? ' wordy-cell-active' : '';
            html += `<input type="text"
                class="wordy-input opciones-select${active}"
                data-row="${r}" data-col="${c}"
                value="${val}"
                placeholder="${placeholders[c]}"
                dir="auto">`;
        });
        if (rows.length > 1) {
            html += `<div class="code-btn code-btn-danger wordy-row-remove" data-function="removeWordyRow" data-function-arg1="${r}">
                <i data-lucide="x"></i>
            </div>`;
        }
        html += `</div>`;
    });

    container.innerHTML = html;
    if (typeof createIcons === 'function') createIcons();

    // Listener focus para activar la celda
    container.querySelectorAll('.wordy-input').forEach(inp => {
        inp.addEventListener('focus', () => {
            _activeCell = {
                row: parseInt(inp.dataset.row, 10),
                col: parseInt(inp.dataset.col, 10)
            };
            container.querySelectorAll('.wordy-input').forEach(i => i.classList.remove('wordy-cell-active'));
            inp.classList.add('wordy-cell-active');
            syncToolbarForActiveCell();
        });
    });

    syncToolbarForActiveCell();
}

function _getActiveCellStyle() {
    if (!state.wordyDraft || !state.wordyDraft.styles) return {};
    const { row, col } = _activeCell;
    return (state.wordyDraft.styles[row] && state.wordyDraft.styles[row][col]) || {};
}

function _getInheritedColumnFont(col) {
    // Hereda del display activo (primer extendido) si existe
    const display = state.settings.connectedDisplays.find(d => !d.isPrimary);
    if (!display) return '';
    const key = 'wordy' + (col + 1) + 'Font';
    const entry = (zionLyricsObj.displays && zionLyricsObj.displays[display.label]) || null;
    return (entry && entry.contentStyles && entry.contentStyles[key]) || '';
}

function syncToolbarForActiveCell() {
    const cellStyle = _getActiveCellStyle();
    const { col } = _activeCell;

    // Font label
    const fontLabel = $('wordy-toolbar-font')?.querySelector('.cc-multi-btn-label');
    if (fontLabel) {
        if (cellStyle.font) {
            fontLabel.textContent = cellStyle.font;
        } else {
            const inherited = _getInheritedColumnFont(col);
            fontLabel.textContent = inherited ? `${inherited} (${setLang('str265')})` : setLang('str265');
        }
    }

    // Toggles B/I/U/S
    ['bold', 'italic', 'underline', 'strike'].forEach(fmt => {
        const btn = document.querySelector(`[data-function="toggleWordyFormat"][data-function-arg1="${fmt}"]`);
        if (btn) btn.classList.toggle('is-active', !!cellStyle[fmt]);
    });

    // Color
    const colorEl = $('wordy-toolbar-color');
    if (colorEl) colorEl.style.background = cellStyle.color || '#ffffff';
}

function _applyToActiveCell(prop, value) {
    if (!state.wordyDraft) return;
    _ensureStylesShape();
    const { row, col } = _activeCell;
    const cell = state.wordyDraft.styles[row][col] || (state.wordyDraft.styles[row][col] = {});

    if (value === false || value === '' || value === null || value === undefined) {
        delete cell[prop];
    } else {
        cell[prop] = value;
    }

    syncToolbarForActiveCell();
    previewWordy();
}

function toggleWordyFormat(el, ev, fmt) {
    const cellStyle = _getActiveCellStyle();
    _applyToActiveCell(fmt, !cellStyle[fmt]);
}

function openWordyFontPicker(el, ev) {
    const cellStyle = _getActiveCellStyle();
    el.dataset.value = cellStyle.font || '';
    MultiPicker.openSingle(el, 'fonts', (val) => {
        _applyToActiveCell('font', val || '');
    });
}

function openWordyColorPicker(el, ev) {
    const cellStyle = _getActiveCellStyle();
    const initial = cellStyle.color || '#ffffff';
    ColorPicker.open(el, (hex) => {
        _applyToActiveCell('color', hex);
    }, initial);
}

function addWordyRow() {
    if (!state.wordyDraft) return;
    if (state.wordyDraft.rows.length >= 3) return;
    state.wordyDraft.rows.push(['', '', '']);
    _ensureStylesShape();
    renderWordyModalRows();
    previewWordy();
}

function removeWordyRow(el, ev, index) {
    if (!state.wordyDraft) return;
    if (state.wordyDraft.rows.length <= 1) return;
    const r = parseInt(index, 10);
    state.wordyDraft.rows.splice(r, 1);
    state.wordyDraft.styles.splice(r, 1);
    if (_activeCell.row >= state.wordyDraft.rows.length) _activeCell.row = 0;
    renderWordyModalRows();
    previewWordy();
}

function resetWordyDraft() {
    state.wordyDraft = defaultWordyDraft();
    state.wordySourceId = null;
    _activeCell = { row: 0, col: 0 };
    renderWordyModalRows();
    previewWordy();
    document.querySelectorAll('#wordy-queue-list .mrc-queue-item').forEach(it => it.classList.remove('active'));
}

function previewWordy() {
    const previewEl = $('wordy-preview');
    if (!previewEl || !window.PROY_TEMPLATE_HTML) return;

    // Ya no bloqueamos si no hay display. Pasamos null y controller.js usa fallback.
    const display = state.settings.connectedDisplays.find(d => !d.isPrimary);
    const displayId = display ? display.id : null;

    let stage = previewEl._wordyStage;
    if (!stage || stage.root !== previewEl) {
        previewEl.innerHTML = '';
        stage = ProyVisor.create(previewEl, window.PROY_TEMPLATE_HTML);
        previewEl._wordyStage = stage;
    }

    const payload = ProyController.previewWordyPayload(displayId, state.wordyDraft);
    if (!payload) {
        stage.applyState({ pendingContent: null });
        return;
    }
    stage.applyState(payload);
}

function renderWordyQueue() {
    const list = $('wordy-queue-list');
    if (!list) return;

    // Si hay un ID de origen, significa que estamos editando una Wordy existente.
    // Ocultamos toda la sección de la cola.
    const section = list.closest('.cc-section');
    if (state.wordySourceId) {
        if (section) section.style.display = 'none';
        return;
    } else {
        if (section) section.style.display = 'flex'; // Restaurar si abrimos una nueva
    }

    const wordies = (state.session && Array.isArray(state.session.wordies)) ? state.session.wordies : [];
    if (wordies.length === 0) {
        list.innerHTML = `<div class="mrc-queue-empty">${setLang('str393')}</div>`;
        return;
    }

    list.innerHTML = wordies.slice().reverse().map(w => {
        const firstWord = (w.rows?.[0]?.[0] || '').trim() || '—';
        const nRows = w.rows?.length || 0;
        const nCols = w.rows?.[0]?.length || 2;
        const meta = setLang('str397').replace('{n}', nRows).replace('{m}', nCols);
        const active = w.id === state.wordySourceId ? ' active' : '';
        return `
            <div class="mrc-queue-item app-card${active}" data-wordy-id="${w.id}" data-function="loadWordyIntoDraft" data-function-arg1="${w.id}">
                <div class="mrc-queue-item-text">${escapeHtml(firstWord)}</div>
                <div class="mrc-queue-item-meta"><span>${meta}</span></div>
                <div class="mrc-queue-item-actions">
                    <div class="code-btn code-btn-danger" data-function="deleteWordyFromQueue" data-function-arg1="${w.id}"><span data-i18n="str4">Quitar</span></div>
                </div>
            </div>
        `;
    }).join('');
    applyTranslations();
}

function loadWordyIntoDraft(el, ev, id) {
    const wordy = (state.session?.wordies || []).find(w => String(w.id) === String(id));
    if (!wordy) return;

    state.wordyDraft = {
        rows: wordy.rows.map(r => [...r]),
        styles: (wordy.styles || []).map(r => r.map(c => ({ ...c })))
    };
    // Asegurar shape
    _ensureStylesShape();
    state.wordySourceId = wordy.id;
    _activeCell = { row: 0, col: 0 };

    renderWordyModalRows();
    renderWordyQueue();
    previewWordy();
}

async function deleteWordyFromQueue(el, ev, id) {
    if (!state.session || !Array.isArray(state.session.wordies)) return;
    const confirmed = await customConfirm(setLang('str394'));
    if (!confirmed) return;

    if (ProyController.isOnAir('wordy', id)) {
        const displays = state.settings.connectedDisplays.filter(d =>
            d.currentlyProjectingItem?.type === 'wordy' &&
            String(d.currentlyProjectingItem.queueId) === String(id)
        );
        if (displays.length) ProyController.clear(displays.map(d => d.id));
    }

    state.session.wordies = state.session.wordies.filter(w => String(w.id) !== String(id));
    if (String(state.wordySourceId) === String(id)) resetWordyDraft();
    persistSession();
    renderMedia();
    renderWordyQueue();
}

function saveWordyFromModal() {
    if (!state.wordyDraft) return;

    const content = ProyController.makeWordyContent(state.wordyDraft);
    if (!content) {
        customAlert(setLang('str395'));
        return;
    }

    createSessionIfNeeded();
    if (!Array.isArray(state.session.wordies)) state.session.wordies = [];

    const rows = content.rows.map(r => [...r]);
    const nCols = content.columns;

    // Normalizar styles al tamaño final: solo conservar no-vacíos
    const cleanStyles = [];
    for (let r = 0; r < rows.length; r++) {
        const rowStyles = [];
        for (let c = 0; c < nCols; c++) {
            const cell = (state.wordyDraft.styles[r] && state.wordyDraft.styles[r][c]) || {};
            const clean = {};
            if (cell.font) clean.font = cell.font;
            if (cell.bold) clean.bold = true;
            if (cell.italic) clean.italic = true;
            if (cell.underline) clean.underline = true;
            if (cell.strike) clean.strike = true;
            if (cell.color) clean.color = cell.color;
            rowStyles.push(clean);
        }
        cleanStyles.push(rowStyles);
    }

    let wordy;
    if (state.wordySourceId) {
        wordy = state.session.wordies.find(w => String(w.id) === String(state.wordySourceId));
        if (wordy) {
            wordy.rows = rows;
            wordy.styles = cleanStyles;
        }
    }

    if (!wordy) {
        wordy = {
            id: 'wordy-' + Date.now() + '-' + Math.floor(Math.random() * 1000),
            rows,
            styles: cleanStyles
        };
        state.session.wordies.push(wordy);
    }

    state.wordySourceId = wordy.id;
    persistSession();
    renderMedia();
    renderWordyQueue();

    if (ProyController.isOnAir('wordy', wordy.id)) {
        const displays = state.settings.connectedDisplays.filter(d =>
            d.currentlyProjectingItem?.type === 'wordy' &&
            String(d.currentlyProjectingItem.queueId) === String(wordy.id)
        );
        const ids = displays.map(d => d.id);
        if (ids.length) {
            ProyController.projectWordy(ids, wordy, { fade: true }, { type: 'wordy', queueId: wordy.id });
        }
    }

    closeModal(null, null, 'wordy-add-modal');
}

function initWordyModalEvents() {
    const modal = $('wordy-add-modal');
    if (!modal || modal._wordyEventsBound) return;
    modal._wordyEventsBound = true;

    modal.addEventListener('input', e => {
        const t = e.target;
        if (!t.classList || !t.classList.contains('wordy-input')) return;
        const r = parseInt(t.dataset.row, 10);
        const c = parseInt(t.dataset.col, 10);
        if (state.wordyDraft && state.wordyDraft.rows[r]) {
            state.wordyDraft.rows[r][c] = t.value;
            previewWordy();
        }
    });
}

window.openWordyModal        = openWordyModal;
window.addWordyRow           = addWordyRow;
window.removeWordyRow        = removeWordyRow;
window.resetWordyDraft       = resetWordyDraft;
window.openWordyFontPicker   = openWordyFontPicker;
window.openWordyColorPicker  = openWordyColorPicker;
window.toggleWordyFormat     = toggleWordyFormat;
window.saveWordyFromModal    = saveWordyFromModal;
window.loadWordyIntoDraft    = loadWordyIntoDraft;
window.deleteWordyFromQueue  = deleteWordyFromQueue;