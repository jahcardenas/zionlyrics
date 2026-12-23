(function () {
    'use strict';

    const _cache = new Map();

    async function fetchTemplate(name) {
        if (_cache.has(name)) return _cache.get(name);
        const result = await window.electronAPI.loadFile(`templates/${name}.html`);
        if (!result.success) {
            throw new Error(`ui.js: failed to load ${name}: ${result.error || 'unknown'}`);
        }
        const html = typeof result.data === 'string' ? result.data : String(result.data);
        _cache.set(name, html);
        return html;
    }

    async function load() {
        // Idempotencia: si ya se inyectó, no re-inyectar
        if (document.querySelector('#app') || document.querySelector('#app-menu')) {
            console.warn('ui.js: templates already injected — skipping');
            return { ok: true, skipped: true };
        }

        // 1. Cargar ambos templates en paralelo
        let columnsHtml, menuHtml;
        try {
            [columnsHtml, menuHtml] = await Promise.all([
                fetchTemplate('ui-columns'),
                fetchTemplate('ui-menu')
            ]);
        } catch (err) {
            console.error('ui.js:', err);
            return { ok: false, error: err.message };
        }

        // 2. Encontrar el anchor (#layout-edit-bar)
        const anchor = document.querySelector('#layout-edit-bar');
        if (!anchor) {
            console.error('ui.js: #layout-edit-bar anchor not found — cannot inject templates');
            return { ok: false, error: 'anchor not found' };
        }

        // 3. Insertar ambos templates DESPUÉS del anchor.
        //    Concatenar en un solo string mantiene el orden (columnas, luego menú)
        //    dentro del mismo insertAdjacentHTML.
        anchor.insertAdjacentHTML('afterend', columnsHtml + '\n' + menuHtml);

        // 4. Sanity check: confirmar que los roots aparecieron
        if (!document.querySelector('#app')) {
            console.warn('ui.js: #app not found after injection — check templates/ui-columns.html root id');
        }
        if (!document.querySelector('#app-menu')) {
            console.warn('ui.js: #app-menu not found after injection — check templates/ui-menu.html root id');
        }

        // 5. Post-procesar el DOM recién insertado
        //    Orden importante: createIcons → applyTranslations → Tooltip.init
        if (typeof createIcons === 'function') {
            try { createIcons(); } catch (e) { console.warn('ui.js: createIcons failed:', e); }
        }
        if (typeof applyTranslations === 'function') {
            try { applyTranslations(document.body); } catch (e) { console.warn('ui.js: applyTranslations failed:', e); }
        }
        if (window.Tooltip && typeof Tooltip.init === 'function') {
            try { Tooltip.init(); } catch (e) { console.warn('ui.js: Tooltip.init failed:', e); }
        }

        // 6. Re-inicializar submenús (por si submenu.js expone un init)
        if (window.Submenu && typeof window.Submenu.init === 'function') {
            try { window.Submenu.init(); } catch (e) { console.warn('ui.js: Submenu.init failed:', e); }
        }

        return { ok: true };
    }

    window.ZionLyricsUI = { load, fetchTemplate };
})();