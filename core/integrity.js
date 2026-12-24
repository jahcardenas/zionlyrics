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
                localVersion: null,
                remoteVersion: result.uiVersion,
                modifiedFiles: result.modifiedFiles || [],
                missingFiles: result.missingFiles || [],
                filesToUpdate,
                error: null
            });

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

        if (updateBadge) {
            updateBadge.hidden = state.status !== 'available';
        }

        if (restartBadge) {
            restartBadge.hidden = state.status !== 'restart-required';
        }
    });

    window.HashVerify = {
        check,
        install,
        state,
        onStateChange
    };
})();