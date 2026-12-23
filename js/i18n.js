const RTL_LOCALES = new Set(['ar', 'he', 'fa', 'ur', 'yi']);

function resolveDir(localeId) {
    const loc = state.availableLocales.find(l => l.id === localeId);
    if (loc?.dir === 'rtl' || loc?.dir === 'ltr') return loc.dir;
    return RTL_LOCALES.has(localeId) ? 'rtl' : 'ltr';
}

function applyDocumentDir() {
    const dir  = resolveDir(zionLyricsObj.currentLocale);
    const lang = zionLyricsObj.currentLocale;
    document.documentElement.setAttribute('dir', dir);
    document.documentElement.setAttribute('lang', lang);
}

function initI18n() {
    // 1) Cargar catálogo de locales (sync, ya validados en main.js)
    state.availableLocales = window.electronAPI.loadLocalesSync() || [];

    // 2) Resolver target. Prioridad: LS > default de state.js > detección de SO.
    //    LoadSettings() corre DESPUÉS y puede sobreescribir con config.json.
    let target = zionLyricsObj.currentLocale;

    // Migración legacy: { id: 'es' } → 'es'
    if (target && typeof target === 'object') {
        target = target.id;
    }

    // 3) Leer desde LS si existe (independiente de config.json que carga después)
    let fromLS = null;
    try {
        const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            const lsLoc = parsed.currentLocale;
            fromLS = (lsLoc && typeof lsLoc === 'object') ? lsLoc.id : lsLoc;
        }
    } catch (_) {}

    if (fromLS) target = fromLS;

    // 4) Primera ejecución (sin LS): detectar idioma del SO
    if (!fromLS) {
        const detected = detectOSLocale();
        if (detected) target = detected;
    }

    // 5) Validar contra availableLocales. Fallback: 'es', después primer locale.
    if (!state.availableLocales.some(l => l.id === target)) {
        target = state.availableLocales.some(l => l.id === 'en')
            ? 'en'
            : (state.availableLocales[0]?.id || 'en');
    }

    zionLyricsObj.currentLocale = target;
    applyDocumentDir();
}

function detectOSLocale() {
    const nav = (navigator.language || '').toLowerCase();   // "es-mx", "en-us"
    if (!nav) return null;

    const lang = nav.split('-')[0];   // "es", "en", "pt"

    // Match exacto (es-MX)
    const exact = state.availableLocales.find(l => l.id.toLowerCase() === nav);
    if (exact) return exact.id;

    // Match por idioma base (es)
    const base = state.availableLocales.find(l => l.id.toLowerCase() === lang);
    if (base) return base.id;

    // Match por prefijo (es-AR → es-MX)
    const prefix = state.availableLocales.find(l => l.id.toLowerCase().startsWith(lang + '-'));
    if (prefix) return prefix.id;

    // Fallback: inglés si existe, si no null (initI18n hará fallback a 'es')
    const en = state.availableLocales.find(l => l.id.toLowerCase() === 'en');
    return en ? en.id : null;
}

function setLang(id) {
    const active   = state.availableLocales.find(l => l.id === zionLyricsObj.currentLocale);
    const fallback = state.availableLocales.find(l => l.id === 'en');
    return active?.strings?.[id] ?? fallback?.strings?.[id] ?? id;
}

function applyTranslations(root = document) {
    root.querySelectorAll('[data-i18n]').forEach(el => {
        el.textContent = setLang(el.dataset.i18n);
    });
    root.querySelectorAll('[data-i18n-placeholder]').forEach(el => {
        el.placeholder = setLang(el.dataset.i18nPlaceholder);
    });
    root.querySelectorAll('[data-i18n-tooltip]').forEach(el => {
        el.dataset.tooltip = setLang(el.dataset.i18nTooltip);
    });

    // Re-crear tooltips: los data-tooltip cambiaron
    if (window.Tooltip?.init) Tooltip.init();
}

function setLocale(id) {
    if (!state.availableLocales.some(l => l.id === id)) return;
    zionLyricsObj.currentLocale = id;

    applyDocumentDir();
    applyTranslations();
    Fonts.applyFontVariables();
    return saveZionLyricsObj();
}

function populateLocaleDropdown(selectEl) {
    if (!selectEl) return;
    selectEl.innerHTML = '';

    state.availableLocales.forEach(loc => {
        const opt = document.createElement('option');
        opt.value = loc.id;
        opt.textContent = loc.label;
        selectEl.appendChild(opt);
    });

    selectEl.value = zionLyricsObj.currentLocale;
}

function onLocaleChange(sel, ev) {
    setLocale(sel.value);
}

async function selectDefaultLanguage(localeId) {
    const loc = (state.availableLocales || []).find(l => l.id === localeId);
    if (!loc) return;

    if (loc.isRemote) {
        await downloadRemoteLanguage(loc);
        if (loc.isRemote) return;
    }

    await setLocale(loc.id);
    renderAdminLanguages();
    DataBinding.read('#opciones-modal', zionLyricsObj);
}

async function downloadRemoteLanguage(loc) {
    if (!loc || !loc.isRemote || !loc.downloadUrl) return;

    const fileName = loc.fileName || `${loc.id}.json`;
    try {
        await RemoteCatalog.downloadAndSave({
            url: loc.downloadUrl,
            destDir: 'lang',
            fileName,
            displayLabel: loc.label || loc.id
        });

        const fileRes = await window.electronAPI.loadFile(`lang/${fileName}`);
        const data = fileRes?.data;
        if (!fileRes?.success || !data || typeof data !== 'object' || !data.strings) {
            throw new Error(fileRes?.error || 'Invalid locale file');
        }

        loc.fileName = fileName;
        loc.label = data.label || loc.label;
        loc.dir = data.dir || loc.dir || 'ltr';
        loc.strings = data.strings;
        loc.isRemote = false;
        delete loc.downloadUrl;

        if (zionLyricsObj.currentLocale === loc.id && typeof applyTranslations === 'function') {
            applyTranslations();
        }
        if (typeof renderAdminLanguages === 'function') {
            renderAdminLanguages();
        }
    } catch (err) {
        customAlert(`${setLang('str391')} ${err.message}`);
    }
}

window.initI18n               = initI18n;
window.setLang                = setLang;
window.applyTranslations      = applyTranslations;
window.setLocale              = setLocale;
window.populateLocaleDropdown = populateLocaleDropdown;
window.resolveDir             = resolveDir;
window.applyDocumentDir       = applyDocumentDir;
window.detectOSLocale         = detectOSLocale;
window.selectDefaultLanguage  = selectDefaultLanguage;
window.downloadRemoteLanguage = downloadRemoteLanguage
