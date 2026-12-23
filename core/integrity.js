(function () {
    'use strict';

    const MANIFEST_URL = 'https://raw.githubusercontent.com/jahcardenas/zionlyrics/main/ui-manifest.json';
    const UI_DIRS = ['js', 'css', 'templates'];

    // Build artifacts que no se verifican contra el manifest (no son source)
    const IGNORED_NAMES = new Set([
        'tiptap.editor.bundle.js',
        'tiptap.editor.bundle.js.map',
    ]);

    let _state = {
        status: 'unknown',        // unknown | verified | modified | updated | offline
        lastCheck: null,
        localVersion: null,
        remoteVersion: null,
        modifiedFiles: [],
        missingFiles: [],
        extraFiles: [],
        error: null
    };
    const _listeners = new Set();

    function emit() {
        _listeners.forEach(cb => {
            try { cb({ ..._state }); } catch (e) { console.error('HashVerify listener error:', e); }
        });
    }
    function setState(patch) { _state = { ..._state, ...patch }; emit(); }

    async function sha256Hex(buf) {
        const d = await crypto.subtle.digest('SHA-256', buf);
        return Array.from(new Uint8Array(d)).map(b => b.toString(16).padStart(2, '0')).join('');
    }

    async function hashFile(path) {
        const r = await window.electronAPI.loadFile(path);
        if (!r.success || r.isDirectory) return null;
        let buf;
        if (r.mimeType === 'application/json') {
            buf = new TextEncoder().encode(JSON.stringify(r.data));
        } else if (typeof r.data === 'string') {
            buf = new TextEncoder().encode(r.data);
        } else if (r.data instanceof Uint8Array) {
            buf = r.data;
        } else if (r.data && r.data.buffer) {
            buf = new Uint8Array(r.data.buffer);
        } else {
            return null;
        }
        return 'sha256:' + await sha256Hex(buf);
    }

    async function computeLocalHashes() {
        const out = {};
        for (const dir of UI_DIRS) {
            const r = await window.electronAPI.loadFile(dir);
            if (!r.success || !r.isDirectory) continue;
            for (const entry of r.contents) {
                if (entry.data === null) continue;   // binarios no leídos por loadFile
                const fileName = entry.fileName || entry.path.split('/').pop();
                if (IGNORED_NAMES.has(fileName)) continue;   // build artifacts fuera del manifest
                const h = await hashFile(entry.path);
                if (h) out[entry.path] = h;
            }
        }
        return out;
    }

    async function fetchRemoteManifest() {
        try {
            const res = await fetch(MANIFEST_URL, { cache: 'no-store' });
            if (!res.ok) return { error: `HTTP ${res.status}` };
            const data = await res.json();
            if (!data.hashes || typeof data.hashes !== 'object') {
                return { error: 'manifest sin "hashes"' };
            }
            return { data };
        } catch (e) {
            return { error: e.message };
        }
    }

    function compare(local, remote) {
        const modified = [], missing = [], extra = [];
        for (const [p, h] of Object.entries(remote)) {
            if (!local[p]) missing.push(p);
            else if (local[p] !== h) modified.push(p);
        }
        for (const p of Object.keys(local)) {
            if (!remote[p]) extra.push(p);
        }
        return { modified, missing, extra };
    }

    async function check() {
        const now = new Date().toISOString();
        setState({ lastCheck: now, error: null });

        try {
            const [localHashes, remoteResult] = await Promise.all([
                computeLocalHashes(),
                fetchRemoteManifest()
            ]);

            if (remoteResult.error) {
                setState({ status: 'offline', error: remoteResult.error });
                return { ..._state };
            }

            const remote = remoteResult.data;
            const diff = compare(localHashes, remote.hashes || {});

            let status = 'verified';
            if (diff.modified.length || diff.missing.length) {
                status = 'modified';
            }
            if (status === 'verified' && remote.uiVersion && _state.localVersion && remote.uiVersion !== _state.localVersion) {
                status = 'updated';
            }

            setState({
                status,
                modifiedFiles: diff.modified,
                missingFiles: diff.missing,
                extraFiles: diff.extra,
                remoteVersion: remote.uiVersion || null
            });
            return { ..._state };
        } catch (e) {
            setState({ status: 'unknown', error: e.message });
            return { ..._state };
        }
    }

    function state() { return { ..._state }; }
    function onStateChange(cb) { _listeners.add(cb); return () => _listeners.delete(cb); }

    // Al volver a estar online, reintentar si estaba pending/offline
    window.addEventListener('online', () => {
        if (_state.status === 'offline' || _state.status === 'unknown') check();
    });

    window.HashVerify = { check, state, onStateChange };
})();