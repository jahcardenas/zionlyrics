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

// Detecta el idioma del sistema operativo a partir de navigator.language.
// Retorna el id del locale (string) o null si no hay match.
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

/*function setLocale(id) {
    if (!state.availableLocales.some(l => l.id === id)) return;
    zionLyricsObj.currentLocale = id;
    applyDocumentDir();
    applyTranslations();

    // Persistir la elección
    if (typeof saveZionLyricsObj === 'function') saveZionLyricsObj();
}*/
function setLocale(id) {
    if (!state.availableLocales.some(l => l.id === id)) return;
    zionLyricsObj.currentLocale = id;

    applyDocumentDir();
    applyTranslations();
    Fonts.applyFontVariables();
    saveZionLyricsObj();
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
        try {
            await RemoteCatalog.downloadAndSave({
                url: loc.downloadUrl,
                destDir: 'lang',
                fileName: loc.fileName || `${loc.id}.json`,
                displayLabel: loc.label || loc.id
            });

            const fileRes = await window.electronAPI.loadFile(`lang/${loc.fileName || `${loc.id}.json`}`);
            if (fileRes.success && fileRes.data && typeof fileRes.data === 'object') {
                loc.label = fileRes.data.label || loc.label;
                loc.dir = fileRes.data.dir || loc.dir || 'ltr';
                loc.strings = fileRes.data.strings || {};
                loc.isRemote = false;
                delete loc.downloadUrl;
            }
        } catch (err) {
            customAlert(`${setLang('str391')} ${err.message}`);
            return;
        }
    }

    setLocale(loc.id);
    if (typeof renderAdminLanguages === 'function') {
        renderAdminLanguages();
    }
    if (typeof DataBinding !== 'undefined' && typeof DataBinding.read === 'function') {
        DataBinding.read('#opciones-modal', zionLyricsObj);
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