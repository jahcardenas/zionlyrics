(function () {
    'use strict';

    const REPO_OWNER = 'jahcardenas';
    const REPO_NAME  = 'zionlyrics';
    const BRANCH     = 'main';
    const TREE_API   = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/git/trees/${BRANCH}?recursive=1`;
    const RAW_BASE   = `https://raw.githubusercontent.com/${REPO_OWNER}/${REPO_NAME}/${BRANCH}`;
    const CATALOG_URL = `${RAW_BASE}/catalog.json`;

    let _remoteTreeCache = null;
    let _remoteTreePromise = null;

    function formatBytes(bytes) {
        if (!bytes) return '0 KB';
        if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
    }

    function openDownloadPopup(label) {
        const overlay = document.createElement('div');
        overlay.className = 'modal-overlay active';
        overlay.style.zIndex = '10050';
        overlay.innerHTML = `
            <div class="modal-content" style="width: 380px; padding: 20px; gap: 14px;">
                <div class="modal-header" style="font-size: 15px;">${setLang('str389')}</div>
                <div style="font-size: 13px; color: var(--text-main);" id="dl-item-name">${escapeHtml(label)}</div>
                <div style="width: 100%; height: 8px; background: var(--border-dark); border-radius: 999px; overflow: hidden;">
                    <div id="dl-progress-bar" style="width: 0%; height: 100%; background: var(--accent, #2563eb); transition: width 0.15s ease;"></div>
                </div>
                <div style="display: flex; justify-content: space-between; font-size: 12px; color: var(--text-muted);">
                    <span id="dl-bytes-text">${setLang('str386')}</span>
                    <span id="dl-percent-text">0%</span>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        const barEl     = overlay.querySelector('#dl-progress-bar');
        const bytesEl   = overlay.querySelector('#dl-bytes-text');
        const percentEl = overlay.querySelector('#dl-percent-text');

        const unsubscribe = window.electronAPI.onRemoteDownloadProgress(({ receivedBytes, totalBytes, percent }) => {
            if (percent !== null) {
                barEl.style.width = `${percent}%`;
                percentEl.textContent = `${percent}%`;
                bytesEl.textContent = `${formatBytes(receivedBytes)} / ${formatBytes(totalBytes)}`;
            } else {
                barEl.style.width = '65%';
                percentEl.textContent = '...';
                bytesEl.textContent = formatBytes(receivedBytes);
            }
        });

        return {
            close() {
                unsubscribe();
                overlay.remove();
            }
        };
    }

    async function downloadAndSave({ url, destDir, fileName, displayLabel }) {
        const popup = openDownloadPopup(displayLabel || fileName);
        try {
            const res = await window.electronAPI.downloadRemoteAsset({ url, destDir, fileName });
            if (!res.success) {
                throw new Error(res.error || setLang('str390'));
            }
            return res;
        } finally {
            popup.close();
        }
    }

    async function fetchRemoteCatalog() {
        try {
            // 1. Intentar catalog.json si existe en el repo (1 sola descarga con metadata completa)
            const catRes = await fetch(CATALOG_URL, { cache: 'no-store' });
            if (catRes.ok) {
                const catalog = await catRes.json();

                const [languages, bibles, fonts] = await Promise.all([
                    filterExistingRemoteEntries(catalog.languages, {
                        dir: 'lang',
                        getFileName: rem => rem.fileName || `${rem.id}.json`
                    }),
                    filterExistingRemoteEntries(catalog.bibles, {
                        dir: 'json',
                        getFileName: rem => rem.fileName || `${rem.abbrev || rem.bible}.json`
                    }),
                    filterExistingRemoteEntries(catalog.fonts, {
                        dir: 'fonts',
                        getFileName: rem => rem.fileName || rem.file
                    })
                ]);

                mergeCatalogEntries({
                    ...catalog,
                    languages,
                    bibles,
                    fonts
                });
                return;
            }

            // 2. Fallback: leer el árbol del repo vía GitHub API
            const treeRes = await fetch(TREE_API, {
                headers: { 'Accept': 'application/vnd.github+json' },
                cache: 'no-store'
            });
            if (!treeRes.ok) return;

            const treeData = await treeRes.json();
            const blobs = (treeData.tree || []).filter(item => item.type === 'blob');

            const langs  = [];
            const fonts  = [];
            const bibles = [];

            for (const item of blobs) {
                const p = item.path;
                const fileName = p.split('/').pop();

                if (p.startsWith('lang/') && fileName.endsWith('.json')) {
                    const id = fileName.replace(/\.json$/i, '');
                    langs.push({
                        id,
                        label: id.toUpperCase(),
                        fileName,
                        url: `${RAW_BASE}/${p}`
                    });
                } else if (p.startsWith('fonts/') && /\.(ttf|otf|woff2?)$/i.test(fileName)) {
                    if (/(?:[-_.]|\b)(?:italic|oblique|slanted)(?:[-_.]|\b)/i.test(fileName)) continue;
                    const family = Fonts.deriveFontFamily(fileName);
                    if (family) {
                        fonts.push({
                            family,
                            fileName,
                            type: Fonts.detectFontType(family),
                            url: `${RAW_BASE}/${p}`
                        });
                    }
                } else if (p.startsWith('json/') && fileName.endsWith('.json') && fileName !== 'chorus.json') {
                    const abbrev = fileName.replace(/\.json$/i, '');
                    bibles.push({
                        bible: abbrev,
                        abbrev,
                        lang: '',
                        canon: '',
                        fileName,
                        url: `${RAW_BASE}/${p}`
                    });
                }
            }

            mergeCatalogEntries({ languages: langs, fonts, bibles });
        } catch (err) {
            debugLog('REMOTE', 'Could not review remote catalog: ', err.message);
        }
    }

    async function fetchRemoteTreeFiles() {
        if (_remoteTreeCache) return _remoteTreeCache;
        if (_remoteTreePromise) return _remoteTreePromise;

        _remoteTreePromise = (async () => {
            try {
                const res = await fetch(TREE_API, {
                    headers: { 'Accept': 'application/vnd.github+json' },
                    cache: 'no-store'
                });
                if (!res.ok) return null;

                const data = await res.json();
                const byDir = new Map();

                for (const item of (data.tree || [])) {
                    if (item.type !== 'blob' || !item.path.includes('/')) continue;
                    const slashIdx = item.path.indexOf('/');
                    const dir = item.path.slice(0, slashIdx);
                    const name = item.path.slice(slashIdx + 1).split('/').pop().toLowerCase();

                    if (!byDir.has(dir)) byDir.set(dir, new Set());
                    byDir.get(dir).add(name);
                }

                _remoteTreeCache = byDir;
                return byDir;
            } catch (_) {
                return null;
            } finally {
                _remoteTreePromise = null;
            }
        })();

        return _remoteTreePromise;
    }

    async function filterExistingRemoteEntries(entries, {
        dir,
        getFileName,
        strictOnError = false
    }) {
        if (!Array.isArray(entries) || entries.length === 0) return [];

        const treeByDir = await fetchRemoteTreeFiles();
        const dirFiles = treeByDir?.get(dir);

        if (!dirFiles) {
            return strictOnError ? [] : entries;
        }

        return entries.filter(entry => {
            const rawName = getFileName(entry);
            if (!rawName) return false;
            const normalized = String(rawName).split('/').pop().toLowerCase();
            return dirFiles.has(normalized);
        });
    }

    function mergeCatalogEntries({ languages = [], fonts = [], bibles = [] }) {
        // --- Idiomas ---
        const localLangIds = new Set((state.availableLocales || []).map(l => l.id.toLowerCase()));
        languages.forEach(rem => {
            if (!localLangIds.has(rem.id.toLowerCase())) {
                state.availableLocales.push({
                    id: rem.id,
                    label: rem.label || rem.id,
                    dir: rem.dir || 'ltr',
                    strings: {},
                    isRemote: true,
                    fileName: rem.fileName || `${rem.id}.json`,
                    downloadUrl: rem.url || `${RAW_BASE}/lang/${rem.id}.json`
                });
            }
        });

        // --- Fuentes ---
        const localFontFamilies = new Set(
            (zionLyricsObj.availableFonts || []).map(f => Fonts.normalizeFamily(f.family))
        );
        const seenRemoteFonts = new Set();
        fonts.forEach(rem => {
            const norm = Fonts.normalizeFamily(rem.family);
            if (!localFontFamilies.has(norm) && !seenRemoteFonts.has(norm)) {
                seenRemoteFonts.add(norm);
                zionLyricsObj.availableFonts.push({
                    family: rem.family,
                    file: rem.fileName,
                    type: rem.type || Fonts.detectFontType(rem.family),
                    isRemote: true,
                    downloadUrl: rem.url || `${RAW_BASE}/fonts/${rem.fileName}`
                });
            }
        });

        // --- Biblias ---
        const localBibleNames = new Set(
            (state.dataSource.bibles || []).map(b => (b.bible || '').trim().toLowerCase())
        );
        const localBibleFiles = new Set(
            (state.dataSource.bibles || []).map(b => (b.filename || '').trim().toLowerCase())
        );
        bibles.forEach(rem => {
            const fName = rem.fileName || `${rem.abbrev || rem.bible}.json`;
            if (
                !localBibleNames.has((rem.bible || '').trim().toLowerCase()) &&
                !localBibleFiles.has(fName.toLowerCase())
            ) {
                state.dataSource.bibles.push({
                    bible: rem.bible,
                    abbrev: rem.abbrev || '',
                    lang: rem.lang || '',
                    copyright: rem.copyright || '',
                    canon: rem.canon || '',
                    filename: fName,
                    books: [],
                    isRemote: true,
                    downloadUrl: rem.url || `${RAW_BASE}/json/${fName}`
                });
            }
        });

        // Refrescar listas si el modal de opciones está abierto
        if (typeof renderAdminBibles === 'function') renderAdminBibles();
        if (typeof renderAdminFonts === 'function') renderAdminFonts();
        if (typeof renderAdminLanguages === 'function') renderAdminLanguages();
    }

    window.RemoteCatalog = {
        fetchRemoteCatalog,
        downloadAndSave
    };
})();