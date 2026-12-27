(function () {
    'use strict';

    let _state = {
        status: 'unknown',
        lastCheck: null,
        localVersion: null,
        remoteVersion: null,
        modifiedFiles: [],
        missingFiles: [],
        filesToUpdate: [],
        error: null
    };

    const _listeners = new Set();

    async function showPendingChangelogIfAny() {
        try {
            const res = await window.electronAPI.getPendingChangelog();
            const pending = res?.pending;
            if (!pending || !Array.isArray(pending.changes) || pending.changes.length === 0) return;

            const escape = (s) => String(s).replace(/[&<>"']/g, c => ({
                '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
            })[c]);

            const html = `
                <div style="text-align: left; font-family: var(--font-ui); max-width: 520px;">
                    <div style="font-size: 18px; font-weight: 600; margin-bottom: 4px;">
                        ${escape(setLang('str416'))}
                    </div>
                    <div style="font-size: 12px; color: var(--text-muted); margin-bottom: 12px;">
                        ZionLyrics ${escape(pending.version)}
                    </div>
                    <ul style="font-size: 13px; line-height: 1.7; margin: 0; padding-left: 20px;">
                        ${pending.changes.map(c => `<li>${escape(c)}</li>`).join('')}
                    </ul>
                </div>
            `;

            await customAlert(html);
            await window.electronAPI.clearPendingChangelog();
        } catch (e) {
            console.warn('[changelog] show failed:', e.message);
        }
    }

    function emit() {
        _listeners.forEach(callback => {
            try {
                callback({ ..._state });
            } catch (error) {
                console.error('[HashVerify] Listener error:', error);
            }
        });
    }

    function setState(patch) {
        _state = { ..._state, ...patch };
        emit();
    }

    async function check() {
        setState({
            status: 'checking',
            lastCheck: new Date().toISOString(),
            error: null
        });

        try {
            const result = await window.electronAPI.checkUIUpdates();

            if (!result.success) {
                setState({
                    status: 'offline',
                    error: result.error
                });

                return { ..._state };
            }

            const filesToUpdate = Array.isArray(result.filesToUpdate)
                ? result.filesToUpdate
                : [...(result.modifiedFiles || []), ...(result.missingFiles || [])];
            const hasUpdates = filesToUpdate.length > 0;

            setState({
                status: hasUpdates ? 'available' : 'verified',
                localVersion: result.localVersion || null,
                remoteVersion: result.uiVersion,
                modifiedFiles: result.modifiedFiles || [],
                missingFiles: result.missingFiles || [],
                filesToUpdate,
                error: null
            });

            showPendingChangelogIfAny();

            return { ..._state };

        } catch (error) {
            setState({
                status: 'offline',
                error: error.message
            });

            return { ..._state };
        }
    }

    async function install() {
        if (_state.status !== 'available' || !_state.filesToUpdate.length) {
            return {
                success: false,
                error: 'No hay actualizaciones pendientes.'
            };
        }

        setState({
            status: 'installing',
            error: null
        });

        try {
            const result = await window.electronAPI.installUIUpdates();

            if (!result.success) {
                setState({
                    status: 'available',
                    error: result.error
                });

                return result;
            }

            setState({
                status: 'restart-required',
                remoteVersion: result.uiVersion,
                modifiedFiles: [],
                missingFiles: [],
                filesToUpdate: [],
                error: null
            });

            return result;

        } catch (error) {
            setState({
                status: 'available',
                error: error.message
            });

            return {
                success: false,
                error: error.message
            };
        }
    }

    function state() {
        return { ..._state };
    }

    function onStateChange(callback) {
        _listeners.add(callback);
        return () => _listeners.delete(callback);
    }

    window.addEventListener('online', () => {
        if (_state.status === 'offline' || _state.status === 'unknown') {
            check();
        }
    });

    onStateChange((state) => {
        const updateBadge = document.getElementById('ui-update-badge');
        const restartBadge = document.getElementById('ui-restart-badge');
        const checkItem = document.getElementById('check-for-updates-menu-item');

        if (updateBadge) {
            updateBadge.hidden = state.status !== 'available';
            updateBadge.title = state.status === 'available' ? setLang('str411') : '';
        }

        if (restartBadge) {
            restartBadge.hidden = state.status !== 'restart-required';
            restartBadge.title = state.status === 'restart-required' ? setLang('str412') : '';
        }

        if (checkItem) {
            checkItem.classList.toggle('is-checking', state.status === 'checking');
            checkItem.classList.toggle('has-update', state.status === 'available');
            checkItem.classList.toggle('needs-restart', state.status === 'restart-required');
            checkItem.setAttribute('aria-disabled', state.status === 'checking' ? 'true' : 'false');
        }
    });

    window.HashVerify = {
        check,
        install,
        state,
        onStateChange
    };
})();