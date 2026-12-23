const { app, shell, BrowserWindow, ipcMain, screen, nativeTheme, dialog, protocol } = require('electron');
const projectorWindows = new Map();
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const USER_DATA_DIR = app.getPath('userData');
const BUNDLED_RESOURCES_DIR = app.isPackaged ? process.resourcesPath : __dirname;
const USER_DIRS = new Set(['lang', 'json', 'fonts', 'media', 'sessions', 'logs', 'js', 'css', 'templates']);

const CONFIG_FILE = getUserPath('config.json');
const CONFIG_BAK  = getUserPath('config.json.bak');
const THEMES_FILE = getUserPath('themes.json');
const THEMES_BAK  = getUserPath('themes.json.bak');

const { execSync } = require('child_process');

const debugState = { enabled: false };
const packageJson = JSON.parse(
    fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')
);

const TEXT_EXTS = new Set(['.html', '.htm', '.css', '.js', '.txt', '.md', '.svg', '.xml']);
const MIME_MAP = {
    '.json': 'application/json',
    '.html': 'text/html',    '.htm': 'text/html',
    '.css':  'text/css',     '.js':  'text/javascript',
    '.mjs':  'text/javascript',
    '.txt':  'text/plain',   '.md':  'text/markdown',
    '.svg':  'image/svg+xml','.xml': 'application/xml',
    '.png':  'image/png',    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',   '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.mp4':  'video/mp4',    '.webm': 'video/webm',
    '.mov':  'video/quicktime', '.mkv': 'video/x-matroska',
    '.avi':  'video/x-msvideo',
    '.mp3':  'audio/mpeg',   '.wav': 'audio/wav',
    '.ogg':  'audio/ogg',
    '.woff': 'font/woff',    '.woff2': 'font/woff2',
    '.ttf':  'font/ttf',     '.otf': 'font/otf'
};

const ALLOWED_REMOTE_PREFIX = 'https://raw.githubusercontent.com/jahcardenas/zionlyrics/';
const UI_MANIFEST_URL = 'https://raw.githubusercontent.com/jahcardenas/zionlyrics/main/ui-manifest.json';
const UI_RAW_BASE = 'https://raw.githubusercontent.com/jahcardenas/zionlyrics/main/';
const UI_UPDATE_DIRS = new Set(['js', 'css', 'templates']);
const UI_UPDATE_IGNORED = new Set([
    'tiptap.editor.bundle.js',
    'tiptap.editor.bundle.js.map'
]);
const UI_DIRS = new Set(['css', 'js', 'templates']);
const IGNORED_UI_FILES = new Set([
    'tiptap.editor.bundle.js',
    'tiptap.editor.bundle.js.map'
]);
const UI_MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const UI_MAX_FILE_BYTES = 20 * 1024 * 1024;
const UI_MAX_TOTAL_BYTES = 100 * 1024 * 1024;
const UI_FETCH_TIMEOUT = 30000;


let logStream = null;
let logFilePath = null;
let mainWindow;
let _allowMainClose = false;



function getUserPath(...segments) {
    return path.join(USER_DATA_DIR, ...segments);
}

function seedUserDirectories() {
    fs.mkdirSync(USER_DATA_DIR, { recursive: true });

    // --- DATA dirs: copia completa si está vacío (comportamiento original) ---
    const DATA_DIRS = ['lang', 'json', 'fonts', 'media', 'sessions', 'logs'];
    for (const dirName of DATA_DIRS) {
        const destDir = getUserPath(dirName);
        const srcDir = path.join(BUNDLED_RESOURCES_DIR, dirName);

        if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });
        if (fs.existsSync(srcDir) && fs.readdirSync(destDir).length === 0) {
            fs.cpSync(srcDir, destDir, { recursive: true });
        }
    }

    // --- UI dirs: archivo por archivo, solo si falta ---
    seedUIAssets();
}

function seedUIAssets() {
    const UI_DIRS = ['css', 'js', 'templates'];
    const forceOverwrite = !app.isPackaged;   // dev: siempre · prod: solo si falta
    let totalCopied = 0;

    for (const dirName of UI_DIRS) {
        const srcDir  = path.join(BUNDLED_RESOURCES_DIR, dirName);
        const destDir = getUserPath(dirName);

        if (!fs.existsSync(srcDir)) {
            console.warn(`[seedUI] skip missing dir: ${dirName}/`);
            continue;
        }
        if (!fs.existsSync(destDir)) fs.mkdirSync(destDir, { recursive: true });

        let entries;
        try {
            entries = fs.readdirSync(srcDir, { withFileTypes: true });
        } catch (e) {
            console.warn(`[seedUI] failed to read ${dirName}/:`, e.message);
            continue;
        }

        for (const entry of entries) {
            if (!entry.isFile()) continue;
            if (entry.name.startsWith('.')) continue;

            const srcPath  = path.join(srcDir,  entry.name);
            const destPath = path.join(destDir, entry.name);

            if (forceOverwrite || !fs.existsSync(destPath)) {
                try {
                    fs.copyFileSync(srcPath, destPath);
                    totalCopied++;
                } catch (e) {
                    console.warn(`[seedUI] failed to copy ${dirName}/${entry.name}:`, e.message);
                }
            }
        }
    }

    if (totalCopied > 0) {
        console.log(`[seedUI] copied ${totalCopied} UI files to userData${forceOverwrite ? ' (dev, overwrite)' : ''}`);
    }
}

function registerFileProtocolHandler() {
    try {
        protocol.interceptBufferProtocol('file', (request, callback) => {
            let filePath;
            try {
                const url = new URL(request.url);
                filePath = decodeURIComponent(url.pathname);
            } catch (e) {
                callback({ error: -6 });   // ERR_FILE_NOT_FOUND
                return;
            }

            // Windows: "/C:/path" → "C:/path"
            if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(filePath)) {
                filePath = filePath.slice(1);
            }

            const bundleRoot = path.resolve(__dirname);
            const resolved   = path.resolve(filePath);
            let   targetPath = resolved;

            // Si el path está dentro del bundle, chequear si es UI asset → redirigir a userData
            if (resolved === bundleRoot || resolved.startsWith(bundleRoot + path.sep)) {
                const rel = path.relative(bundleRoot, resolved).replace(/\\/g, '/');
                const UI_PREFIXES = ['css/', 'js/', 'templates/'];

                if (UI_PREFIXES.some(p => rel.startsWith(p))) {
                    targetPath = path.join(USER_DATA_DIR, rel);
                }
            }

            // Leer el archivo (fs.readFileSync lee del ASAR transparentemente)
            try {
                const buf = fs.readFileSync(targetPath);
                callback({
                    mimeType: getMimeType(targetPath),
                    data: buf
                });
            } catch (e) {
                console.warn(`[PROTO] 404 ${targetPath}: ${e.message}`);
                callback({ error: -6 });
            }
        });

        console.log('[PROTO] file:// handler registered — UI served from userData');
    } catch (e) {
        console.error('[PROTO] failed to register file:// handler:', e.message);
    }
}

function getUIFileHash(buffer) {
    return 'sha256:' + crypto
        .createHash('sha256')
        .update(buffer)
        .digest('hex');
}

function isValidUIManifest(manifest) {
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
        return false;
    }

    if (!manifest.hashes ||
        typeof manifest.hashes !== 'object' ||
        Array.isArray(manifest.hashes)) {
        return false;
    }

    const entries = Object.entries(manifest.hashes);

    if (entries.length === 0 || entries.length > 500) return false;

    for (const [relativePath, hash] of entries) {
        const parts = relativePath.split('/');

        if (parts.length !== 2) return false;
        if (!UI_UPDATE_DIRS.has(parts[0])) return false;
        if (!parts[1] || parts[1].startsWith('.')) return false;
        if (path.basename(parts[1]) !== parts[1]) return false;
        if (UI_UPDATE_IGNORED.has(parts[1])) return false;

        if (typeof hash !== 'string' ||
            !/^sha256:[a-f0-9]{64}$/i.test(hash)) {
            return false;
        }
    }

    return true;
}

async function fetchUIManifest() {
    const response = await fetch(UI_MANIFEST_URL, {
        cache: 'no-store'
    });

    if (!response.ok) {
        throw new Error(`Manifest HTTP ${response.status}`);
    }

    const manifest = await response.json();

    if (!isValidUIManifest(manifest)) {
        throw new Error('El manifiesto de interfaz no es válido.');
    }

    return manifest;
}

function compareUIFiles(manifest) {
    const modifiedFiles = [];
    const missingFiles = [];

    for (const [relativePath, expectedHash] of Object.entries(manifest.hashes)) {
        const localPath = getUserPath(...relativePath.split('/'));

        if (!fs.existsSync(localPath)) {
            missingFiles.push(relativePath);
            continue;
        }

        try {
            const localBuffer = fs.readFileSync(localPath);
            const localHash = getUIFileHash(localBuffer);

            if (localHash !== expectedHash.toLowerCase()) {
                modifiedFiles.push(relativePath);
            }
        } catch (error) {
            modifiedFiles.push(relativePath);
        }
    }

    return {
        modifiedFiles,
        missingFiles,
        filesToUpdate: [...modifiedFiles, ...missingFiles]
    };
}

function validateUIRelativePath(relPath) {
    if (typeof relPath !== 'string') return false;

    // Only one file level inside css/, js/ or templates/.
    const match = /^(css|js|templates)\/([^/\\]+)$/.exec(relPath);
    if (!match) return false;

    const fileName = match[2];

    if (
        !fileName ||
        fileName.startsWith('.') ||
        fileName === '..' ||
        fileName.includes('..') ||
        /[<>:"|?*\x00-\x1F]/.test(fileName) ||
        IGNORED_UI_FILES.has(fileName)
    ) {
        return false;
    }

    return true;
}

function validateUIManifest(manifest) {
    if (
        !manifest ||
        typeof manifest !== 'object' ||
        Array.isArray(manifest) ||
        !manifest.hashes ||
        typeof manifest.hashes !== 'object' ||
        Array.isArray(manifest.hashes)
    ) {
        throw new Error('Invalid UI manifest structure.');
    }

    const entries = Object.entries(manifest.hashes);

    if (entries.length > 5000) {
        throw new Error('UI manifest contains too many files.');
    }

    for (const [relPath, hash] of entries) {
        if (!validateUIRelativePath(relPath)) {
            throw new Error(`Invalid UI manifest path: ${relPath}`);
        }

        if (
            typeof hash !== 'string' ||
            !/^sha256:[a-f0-9]{64}$/i.test(hash)
        ) {
            throw new Error(`Invalid SHA-256 hash: ${relPath}`);
        }
    }

    if (
        manifest.fileCount !== undefined &&
        manifest.fileCount !== entries.length
    ) {
        throw new Error('UI manifest file count mismatch.');
    }

    return manifest.hashes;
}

async function fetchUIResource(url, maxBytes) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), UI_FETCH_TIMEOUT);

    try {
        const response = await fetch(url, {
            cache: 'no-store',
            signal: controller.signal
        });

        if (!response.ok) {
            throw new Error(`HTTP ${response.status}`);
        }

        // Prevent redirects outside the trusted raw GitHub repository.
        if (
            typeof response.url !== 'string' ||
            !response.url.startsWith(
                'https://raw.githubusercontent.com/jahcardenas/zionlyrics/'
            )
        ) {
            throw new Error('Unexpected download destination.');
        }

        const contentLength = Number(response.headers.get('content-length'));

        if (contentLength > maxBytes) {
            throw new Error('Downloaded resource exceeds size limit.');
        }

        const buffer = Buffer.from(await response.arrayBuffer());

        if (buffer.length > maxBytes) {
            throw new Error('Downloaded resource exceeds size limit.');
        }

        return buffer;
    } finally {
        clearTimeout(timeout);
    }
}

async function fetchUIManifest() {
    const buffer = await fetchUIResource(
        UI_MANIFEST_URL,
        UI_MAX_MANIFEST_BYTES
    );

    let manifest;

    try {
        manifest = JSON.parse(buffer.toString('utf8'));
    } catch {
        throw new Error('Invalid UI manifest JSON.');
    }

    validateUIManifest(manifest);

    return manifest;
}

function getUIFileHash(buffer) {
    return 'sha256:' +
        crypto.createHash('sha256').update(buffer).digest('hex');
}

function getLocalUIHashes() {
    const hashes = {};

    for (const dirName of UI_DIRS) {
        const dirPath = path.join(USER_DATA_DIR, dirName);

        if (!fs.existsSync(dirPath)) continue;

        const dirStat = fs.lstatSync(dirPath);

        if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) {
            throw new Error(`Invalid UI directory: ${dirName}`);
        }

        for (const entry of fs.readdirSync(dirPath, {
            withFileTypes: true
        })) {
            if (!entry.isFile()) continue;
            if (entry.name.startsWith('.')) continue;
            if (IGNORED_UI_FILES.has(entry.name)) continue;

            const relPath = `${dirName}/${entry.name}`;
            const fullPath = path.join(dirPath, entry.name);
            const buffer = fs.readFileSync(fullPath);

            hashes[relPath] = getUIFileHash(buffer);
        }
    }

    return hashes;
}

function compareUIHashes(localHashes, remoteHashes) {
    const modified = [];
    const missing = [];
    const extra = [];

    for (const [relPath, remoteHash] of Object.entries(remoteHashes)) {
        if (!localHashes[relPath]) {
            missing.push(relPath);
        } else if (localHashes[relPath] !== remoteHash) {
            modified.push(relPath);
        }
    }

    for (const relPath of Object.keys(localHashes)) {
        if (!Object.prototype.hasOwnProperty.call(remoteHashes, relPath)) {
            extra.push(relPath);
        }
    }

    return { modified, missing, extra };
}

async function checkUIUpdatesInternal() {
    const [manifest, localHashes] = await Promise.all([
        fetchUIManifest(),
        Promise.resolve().then(getLocalUIHashes)
    ]);

    const diff = compareUIHashes(localHashes, manifest.hashes);

    return {
        success: true,
        status: diff.modified.length || diff.missing.length
            ? 'modified'
            : 'verified',
        uiVersion: manifest.uiVersion || null,
        fileCount: Object.keys(manifest.hashes).length,
        modifiedFiles: diff.modified,
        missingFiles: diff.missing,
        extraFiles: diff.extra
    };
}

async function installUIUpdatesInternal() {
    const manifest = await fetchUIManifest();
    const localHashes = getLocalUIHashes();

    const diff = compareUIHashes(localHashes, manifest.hashes);
    const filesToInstall = [...diff.modified, ...diff.missing];

    if (filesToInstall.length === 0) {
        return {
            success: true,
            status: 'verified',
            uiVersion: manifest.uiVersion || null,
            installedFiles: []
        };
    }

    const tempRoot = fs.mkdtempSync(
        path.join(USER_DATA_DIR, '.ui-update-')
    );

    const downloadRoot = path.join(tempRoot, 'download');
    const backupRoot = path.join(tempRoot, 'backup');

    fs.mkdirSync(downloadRoot, { recursive: true });
    fs.mkdirSync(backupRoot, { recursive: true });

    const downloaded = [];
    const installed = [];

    try {
        // ---------- 1. Download and verify EVERYTHING ----------
        let totalBytes = 0;

        for (const relPath of filesToInstall) {
            if (!validateUIRelativePath(relPath)) {
                throw new Error(`Invalid UI path: ${relPath}`);
            }

            const encodedPath = relPath
                .split('/')
                .map(encodeURIComponent)
                .join('/');

            const url =
                `https://raw.githubusercontent.com/jahcardenas/zionlyrics/main/${encodedPath}`;

            const buffer = await fetchUIResource(url, UI_MAX_FILE_BYTES);

            totalBytes += buffer.length;

            if (totalBytes > UI_MAX_TOTAL_BYTES) {
                throw new Error('Total UI update exceeds size limit.');
            }

            const expectedHash = manifest.hashes[relPath];
            const actualHash = getUIFileHash(buffer);

            if (actualHash !== expectedHash) {
                throw new Error(`SHA-256 verification failed: ${relPath}`);
            }

            const tempPath = path.join(downloadRoot, ...relPath.split('/'));

            fs.mkdirSync(path.dirname(tempPath), { recursive: true });
            fs.writeFileSync(tempPath, buffer, { flag: 'wx' });

            downloaded.push({
                relPath,
                tempPath
            });
        }

        // ---------- 2. Install with backups ----------
        for (const item of downloaded) {
            const relParts = item.relPath.split('/');
            const targetPath = path.join(USER_DATA_DIR, ...relParts);
            const backupPath = path.join(backupRoot, ...relParts);

            const targetDir = path.dirname(targetPath);

            fs.mkdirSync(targetDir, { recursive: true });

            let hadOriginal = false;

            if (fs.existsSync(targetPath)) {
                const stat = fs.lstatSync(targetPath);

                if (!stat.isFile() || stat.isSymbolicLink()) {
                    throw new Error(`Invalid existing UI file: ${item.relPath}`);
                }

                fs.mkdirSync(path.dirname(backupPath), {
                    recursive: true
                });

                fs.renameSync(targetPath, backupPath);
                hadOriginal = true;
            }

            const record = {
                targetPath,
                backupPath,
                hadOriginal,
                newFileInstalled: false
            };

            installed.push(record);

            fs.renameSync(item.tempPath, targetPath);
            record.newFileInstalled = true;
        }

        // All files installed successfully.
        fs.rmSync(tempRoot, { recursive: true, force: true });

        return {
            success: true,
            status: 'restart-required',
            uiVersion: manifest.uiVersion || null,
            installedFiles: filesToInstall
        };

    } catch (error) {
        // ---------- 3. Rollback in reverse order ----------
        const rollbackErrors = [];

        for (const record of installed.reverse()) {
            try {
                if (record.newFileInstalled && fs.existsSync(record.targetPath)) {
                    fs.rmSync(record.targetPath, { force: true });
                }

                if (record.hadOriginal && fs.existsSync(record.backupPath)) {
                    fs.renameSync(record.backupPath, record.targetPath);
                }
            } catch (rollbackError) {
                rollbackErrors.push(rollbackError.message);
            }
        }

        // Keep backups if rollback itself failed.
        if (rollbackErrors.length === 0) {
            fs.rmSync(tempRoot, { recursive: true, force: true });
        }

        if (rollbackErrors.length) {
            throw new Error(
                `${error.message}. Rollback errors: ${rollbackErrors.join('; ')}. ` +
                `Recovery files preserved at: ${tempRoot}`
            );
        }

        throw error;
    }
}

function getMimeType(fileName) {
    const ext = path.extname(fileName).toLowerCase();
    return MIME_MAP[ext] || 'application/octet-stream';
}

function getMonitorSerial(displayId, label) {
    try {
        if (process.platform === 'win32') {
            // Windows: Usamos WMI para obtener los seriales de todos los monitores
            const raw = execSync('wmic path Win32_SerialPort get DeviceID /value').toString();
            // Nota: WMI para seriales de monitor es complejo. Una alternativa más fiable es:
            const monitorRaw = execSync('wmic /NameSpace:\\\\Root\\WMI Path WmiMonitorID Get SerialNumberID /value').toString();
            const matches = monitorRaw.match(/SerialNumberID=(\d+)/g);
            if (matches && matches.length > 0) {
                // Devolvemos el primer serial encontrado como fallback. 
                // En un sistema con múltiples monitores idénticos, esto puede ser ambiguo, 
                // pero combinado con el label suele funcionar.
                return matches[0].split('=')[1];
            }
        } else if (process.platform === 'darwin') {
            // macOS: system_profiler devuelve el serial en un JSON complejo
            const raw = execSync('system_profiler SPDisplaysDataType -json').toString();
            const data = JSON.parse(raw);
            if (data.SPDisplaysDataType && data.SPDisplaysDataType.length > 0) {
                // Buscamos el monitor que coincida con el label (o el primero como fallback)
                const monitor = data.SPDisplaysDataType.find(m => m._name === label) || data.SPDisplaysDataType[0];
                return monitor._spdisplays_display-serial-number || null;
            }
        } else if (process.platform === 'linux') {
            // Linux: Leemos el EDID desde /sys/class/drm
            // Esta ruta puede variar (HDMI-A-1, DP-1, etc.). Usamos una búsqueda simple.
            const raw = execSync('ls /sys/class/drm/*/edid').toString().split('\n');
            // Devolvemos un hash del primer EDID encontrado (simplificación)
            return raw[0] ? require('crypto').createHash('md5').update(raw[0]).digest('hex') : null;
        }
    } catch (e) {
        console.warn(`[DISPLAY] No se pudo leer el serial para ${label}:`, e.message);
    }
    return null;
}

function readByMimeType(fullPath, mimeType) {
    if (mimeType === 'application/json') {
        const text = fs.readFileSync(fullPath, 'utf8');
        try { return JSON.parse(text); } catch { return text; }
    }
    if (mimeType.startsWith('text/') ||
        mimeType === 'application/xml' ||
        mimeType === 'image/svg+xml') {
        return fs.readFileSync(fullPath, 'utf8');
    }
    return fs.readFileSync(fullPath);   // Buffer
}

function resolveSafePath(relPath) {
    if (typeof relPath !== 'string' || !relPath.trim()) return null;
    const safe = path.normalize(relPath);
    if (safe.startsWith('..') || path.isAbsolute(safe)) return null;

    const topSegment = safe.split(path.sep)[0];
    const baseDir = USER_DIRS.has(topSegment) ? USER_DATA_DIR : __dirname;
    return path.join(baseDir, safe);
}

function isConfigStructurallyValid(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    if (!obj.displays || typeof obj.displays !== 'object' || Array.isArray(obj.displays)) return false;
    if (!Array.isArray(obj.columnWidths)) return false;
    if (!Array.isArray(obj.mediaLibrary)) return false;
    return true;
}

function readJsonFile(filePath, bakPath, validator) {
    const fileName = path.basename(filePath);
    const bakName  = path.basename(bakPath);

    if (fs.existsSync(filePath)) {
        try {
            const raw = fs.readFileSync(filePath, 'utf8');
            const parsed = JSON.parse(raw);
            if (validator(parsed)) {
                try { fs.copyFileSync(filePath, bakPath); } catch (_) {}
                return { data: parsed, source: 'main', error: null };
            }
            console.warn(`Failed validating ${fileName} structure.`);
        } catch (e) {
            console.warn(`Failed reading ${fileName}:`, e.message);
        }
    }

    if (fs.existsSync(bakPath)) {
        try {
            const raw = fs.readFileSync(bakPath, 'utf8');
            const parsed = JSON.parse(raw);
            if (validator(parsed)) {
                return { data: parsed, source: 'bak', error: `${fileName} is invalid. Restoring from backup.` };
            }
        } catch (e) {
            console.warn(`Failed reading ${bakName}:`, e.message);
        }
    }

    return { data: null, source: 'defaults', error: null };
}

function writeJsonFile(filePath, bakPath, data, validator, options = {}) {
    const { mirrorToBackup = false } = options;

    if (!validator(data)) {
        return { success: false, error: 'Failed validating JSON structure. It won\'t be saved to disk.' };
    }
    try {
        if (mirrorToBackup) {
            fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
            fs.copyFileSync(filePath, bakPath);
        } else {
            if (fs.existsSync(filePath)) {
                try {
                    const currentRaw = fs.readFileSync(filePath, 'utf8');
                    const currentParsed = JSON.parse(currentRaw);
                    if (validator(currentParsed)) {
                        fs.copyFileSync(filePath, bakPath);
                    }
                } catch (_) {}
            }
            fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
        }
        return { success: true, error: null };
    } catch (e) {
        return { success: false, error: e.message };
    }
}

function isValidLocale(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return false;
    if (typeof obj.id !== 'string' || !obj.id.trim()) return false;
    if (typeof obj.label !== 'string' || !obj.label.trim()) return false;
    if (!obj.strings || typeof obj.strings !== 'object' || Array.isArray(obj.strings)) return false;
    return true;
}

function readLocalesSync() {
    const langDir = getUserPath('lang');
    if (!fs.existsSync(langDir)) return [];

    const files = fs.readdirSync(langDir)
        .filter(f => path.extname(f).toLowerCase() === '.json');

    const locales = [];
    for (const file of files) {
        try {
            const raw = fs.readFileSync(path.join(langDir, file), 'utf8');
            const data = JSON.parse(raw);
            if (!isValidLocale(data)) {
                console.warn(`[i18n] Locale file has an invalid structure: ${file}`);
                continue;
            }
            locales.push(data);
        } catch (e) {
            console.warn(`[i18n] Failed reading ${file}:`, e.message);
        }
    }
    return locales;
}

function localStamp({ forFile = false } = {}) {
    const d = new Date();
    const pad = (n, len = 2) => String(n).padStart(len, '0');
    const Y  = d.getFullYear();
    const M  = pad(d.getMonth() + 1);
    const D  = pad(d.getDate());
    const h  = pad(d.getHours());
    const m  = pad(d.getMinutes());
    const s  = pad(d.getSeconds());
    const ms = pad(d.getMilliseconds(), 3);

    if (forFile) return `${Y}-${M}-${D}T${h}-${m}-${s}`;   // 2026-10-06T22-41-54
    return `${h}:${m}:${s}.${ms}`;                          // 22:41:54.026
}

function ensureLogStream() {
    if (logStream) return logStream;
    const logsDir = getUserPath('logs');
    if (!fs.existsSync(logsDir)) fs.mkdirSync(logsDir, { recursive: true });
    logFilePath = path.join(logsDir, `app-${localStamp({ forFile: true })}.log`);
    logStream = fs.createWriteStream(logFilePath, { flags: 'a' });
    return logStream;
}

function writeLog(tag, message) {
    if (!debugState.enabled) return;
    try {
        ensureLogStream().write(`[${localStamp()}] [${tag}] ${message}\n`);
    } catch (e) {
        console.error('writeLog failed: ', e);
    }
}

function mlog(tag, ...args) {
    if (!debugState.enabled) return;
    const msg = args.map(a => typeof a === 'object' ? JSON.stringify(a) : String(a)).join(' ');
    writeLog(tag, msg);
}

function createWindow() {
    const appIcon = process.platform === 'darwin'
        ? path.join(__dirname, 'icon.png')
        : path.join(__dirname, 'icon-win.png');

    mainWindow = new BrowserWindow({
        width: 1200,
        height: 800,
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#121212' : '#f0f0f0',
        frame: false,
        titleBarStyle: 'hiddenInset',
        icon: appIcon,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            backgroundThrottling: false
        }
    });

    mainWindow.loadFile(path.join(__dirname, 'index.html'));

    // macOS: el semáforo rojo, Cmd+Q y Cmd+W disparan este evento antes de cerrar. Si no permitimos, el renderer decide (vía requestQuit).
    mainWindow.on('close', (e) => {
        if (_allowMainClose) return;
        e.preventDefault();
        mainWindow.webContents.send('before-close-request');
    });
}

ipcMain.handle('download-remote-asset', async (event, { url, destDir, fileName }) => {
    try {
        if (typeof url !== 'string' || !url.startsWith(ALLOWED_REMOTE_PREFIX)) {
            return { success: false, error: 'URL not allowed' };
        }
        const safeDir = path.basename(destDir);
        if (!USER_DIRS.has(safeDir)) {
            return { success: false, error: 'Invalid directory' };
        }

        const safeFileName = path.basename(fileName);
        const targetFolder = getUserPath(safeDir);
        if (!fs.existsSync(targetFolder)) {
            fs.mkdirSync(targetFolder, { recursive: true });
        }

        const response = await fetch(url);
        if (!response.ok) {
            return { success: false, error: `HTTP ${response.status}` };
        }

        const totalBytes = Number(response.headers.get('content-length')) || 0;
        let receivedBytes = 0;
        const chunks = [];
        const reader = response.body.getReader();

        while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            chunks.push(Buffer.from(value));
            receivedBytes += value.byteLength;

            const percent = totalBytes > 0
                ? Math.min(100, Math.round((receivedBytes / totalBytes) * 100))
                : null;

            event.sender.send('remote-download-progress', {
                fileName: safeFileName,
                receivedBytes,
                totalBytes,
                percent
            });
        }

        const fullBuffer = Buffer.concat(chunks);
        const targetPath = path.join(targetFolder, safeFileName);
        fs.writeFileSync(targetPath, fullBuffer);

        return { success: true, path: `${safeDir}/${safeFileName}` };
    } catch (err) {
        return { success: false, error: err.message };
    }
});

ipcMain.handle('load-file', async (event, { path: relPath }) => {
    try {
        const fullPath = resolveSafePath(relPath);
        if (!fullPath) return { success: false, error: 'Invalid path', path: relPath };
        if (!fs.existsSync(fullPath)) return { success: false, error: 'Not found', path: relPath };

        const stat = fs.statSync(fullPath);

        // Directorio → carga todos los archivos sueltos dentro
        if (stat.isDirectory()) {
            const names = fs.readdirSync(fullPath);
            const contents = [];
            for (const name of names) {
                const fileFullPath = path.join(fullPath, name);
                const fileStat = fs.statSync(fileFullPath);
                if (!fileStat.isFile()) continue;

                const mimeType = getMimeType(name);
                const relFilePath = path.join(relPath, name).replace(/\\/g, '/');

                // Binarios (imagen, video, audio, etc.): solo metadata, sin leer el archivo
                const isBinary = !mimeType.startsWith('text/') &&
                                 mimeType !== 'application/json' &&
                                 mimeType !== 'application/xml' &&
                                 mimeType !== 'image/svg+xml';

                const entry = {
                    path: relFilePath,
                    fileName: name,
                    mimeType,
                    size: fileStat.size,
                    lastModified: fileStat.mtimeMs,
                    data: null
                };

                if (!isBinary) {
                    try {
                        entry.data = readByMimeType(fileFullPath, mimeType);
                    } catch (e) {
                        entry.error = e.message;
                    }
                }

                contents.push(entry);
            }
            return { success: true, isDirectory: true, path: relPath, contents };
        }

        // Archivo único
        const mimeType = getMimeType(relPath);
        const data = readByMimeType(fullPath, mimeType);
        return { success: true, isDirectory: false, path: relPath, mimeType, data };

    } catch (error) {
        return { success: false, error: error.message, path: relPath };
    }
});

ipcMain.handle('save-file', async (event, { path: relPath, data }) => {
    try {
        const fullPath = resolveSafePath(relPath);
        if (!fullPath) return { success: false, error: 'Invalid path', path: relPath };

        const dir = path.dirname(fullPath);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });

        const ext = path.extname(relPath).toLowerCase();
        if (ext === '.json') {
            fs.writeFileSync(fullPath, JSON.stringify(data, null, 2), 'utf8');
        } else if (TEXT_EXTS.has(ext)) {
            fs.writeFileSync(fullPath, String(data), 'utf8');
        } else {
            fs.writeFileSync(fullPath, Buffer.from(data));
        }

        return { success: true, path: relPath };
    } catch (error) {
        return { success: false, error: error.message, path: relPath };
    }
});

ipcMain.handle('delete-file', async (event, { path: relPath }) => {
    try {
        const fullPath = resolveSafePath(relPath);
        if (!fullPath) return { success: false, error: 'Invalid path' };
        if (fs.existsSync(fullPath)) {
            const stat = fs.statSync(fullPath);
            if (stat.isDirectory()) {
                fs.rmSync(fullPath, { recursive: true, force: true });
            } else {
                fs.unlinkSync(fullPath);
            }
        }
        return { success: true };
    } catch (error) {
        return { success: false, error: error.message };
    }
});

ipcMain.handle('get-package-info', () => {
    return {
        version: packageJson.version || '3.0.0',
        description: packageJson.description || '',
        author: packageJson.author || {},
        license: packageJson.license || '',
        repository: packageJson.repository || {},
        bugs: packageJson.bugs || {},
        homepage: packageJson.homepage || '',
        funding: packageJson.funding || {}
    };
});

ipcMain.handle('open-external', (event, url) => {
    if (/^https?:\/\//.test(url)) {
        shell.openExternal(url);
    }
    return { success: true };
});

// IPC para consultar actualizaciones de la interfaz
ipcMain.handle('check-ui-updates', async () => {
    try {
        return await checkUIUpdatesInternal();
    } catch (error) {
        console.error('[UI Update] Check failed:', error);

        return {
            success: false,
            status: 'offline',
            error: error.message
        };
    }
});

// IPC para descargar, verificar e instalar actualizaciones de interfaz
ipcMain.handle('install-ui-updates', async () => {
    try {
        return await installUIUpdatesInternal();
    } catch (error) {
        console.error('[UI Update] Installation failed:', error);

        return {
            success: false,
            status: 'modified',
            error: error.message
        };
    }
});

// IPC para leer los archivos de la carpeta json/
ipcMain.handle('load-bibles', () => {
    const jsonDir = getUserPath('json');

    if (!fs.existsSync(jsonDir)) {
        return [];
    }

    const files = fs.readdirSync(jsonDir)
        .filter(fileName => path.extname(fileName).toLowerCase() === '.json');

    return files.map(fileName => {
        try {
            const filePath = path.join(jsonDir, fileName);
            const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));

            return {
                fileName,
                data
            };
        } catch (error) {
            return {
                fileName,
                data: null
            };
        }
    });
});

// IPC para leer solo las cabeceras (metadata) de las biblias, sin cargar los libros
ipcMain.handle('load-json-headers', () => {
    const jsonDir = getUserPath('json');
    if (!fs.existsSync(jsonDir)) return [];

    const files = fs.readdirSync(jsonDir).filter(f => path.extname(f).toLowerCase() === '.json');
    const headers = [];

    for (const file of files) {
        try {
            const filePath = path.join(jsonDir, file);
            const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
            // Algunos JSON vienen como array de 1 elemento
            const bible = Array.isArray(data) ? data[0] : data;

            const name = bible.bible || bible.biblia || "";
            
            // FILTRO: Si no tiene nombre o no tiene el array de libros (estructura vieja), lo saltamos
            if (!name || !Array.isArray(bible.books)) {
                continue; 
            }

            headers.push({
                filename: file,
                bible: bible.bible || bible.biblia || "",
                abbrev: bible.abbrev || bible.abreviacion || "",
                lang: bible.lang || bible.idioma || "",
                copyright: bible.copyright || "",
                canon: bible.canon || ""
            });
        } catch (_) {
            // Si el JSON está roto, lo ignoramos
        }
    }

    return headers;
});

// IPC para guardar archivos JSON generales (coros, biblias, config)
ipcMain.handle('save-json-file', async (event, { fileName, dir, data }) => {
    try {
        const safeFilename = path.basename(fileName);
        let targetDir = USER_DATA_DIR;
        
        if (dir) {
            const safeDir = path.basename(dir);
            targetDir = getUserPath(safeDir);
            if (!fs.existsSync(targetDir)) {
                fs.mkdirSync(targetDir, { recursive: true });
            }
        }
        
        const filePath = path.join(targetDir, safeFilename);
        fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
        
        return { success: true, file: dir ? `${dir}/${safeFilename}` : safeFilename };
    } catch (error) {
        console.error('Failed saving JSON file: ' + `${dir}/${safeFilename}`, error);
        return { success: false, error: error.message };
    }
});

// IPC para guardar archivos binarios o multimedia (imágenes/videos)
ipcMain.handle('save-media-file', async (event, { fileName, dir, bufferData }) => {
    try {
        const safeFilename = path.basename(fileName);
        const safeDir = path.basename(dir);
        const targetDir = getUserPath(safeDir);
        
        if (!fs.existsSync(targetDir)) {
            fs.mkdirSync(targetDir, { recursive: true });
        }
        
        const filePath = path.join(targetDir, safeFilename);
        fs.writeFileSync(filePath, Buffer.from(bufferData));
        
        return { success: true, file: `${safeDir}/${safeFilename}` };
    } catch (error) {
        console.error('Failed saving media fle: ' + `${safeDir}/${safeFilename}`, error);
        return { success: false, error: error.message };
    }
});

// IPC para borrar archivos multimedia (reemplaza a delete.php)
ipcMain.handle('delete-media-file', async (event, { fileName, dir }) => {
    try {
        const safeFilename = path.basename(fileName);
        const safeDir = path.basename(dir);
        const filePath = getUserPath(safeDir, safeFilename);
        
        if (fs.existsSync(filePath)) {
            fs.unlinkSync(filePath);
        }
        return { success: true };
    } catch (error) {
        console.error('Faile deleting media file: ' + `${safeDir}/${safeFilename}`, error);
        return { success: false, error: error.message };
    }
});

// Abrir diálogo de archivos nativo (devuelve paths absolutos)
ipcMain.handle('open-file-dialog', async (event, opts) => {
    try {
        const result = await dialog.showOpenDialog(mainWindow, {
            properties: ['openFile', 'multiSelections'],
            filters: opts?.filters || [
                { name: 'Multimedia', extensions: ['png','jpg','jpeg','gif','webp','svg','mp4','webm','mov','mkv','avi'] }
            ]
        });
        if (result.canceled) return { success: true, paths: [] };
        return { success: true, paths: result.filePaths };
    } catch (e) {
        return { success: false, error: e.message, paths: [] };
    }
});

// Verificar si un path absoluto existe en disco
ipcMain.handle('file-exists', async (event, absPath) => {
    try {
        if (typeof absPath !== 'string' || !absPath) return false;
        return fs.existsSync(absPath);
    } catch (_) {
        return false;
    }
});

// IPC para leer archivos JSON generales (reemplaza la lectura por HTTP de config.json)
ipcMain.handle('load-json-file', async (event, { fileName, dir }) => {
    try {
        const safeFilename = path.basename(fileName);
        let targetDir = USER_DATA_DIR;
        
        if (dir) {
            targetDir = path.join(__dirname, path.basename(dir));
        }
        
        const filePath = path.join(targetDir, safeFilename);
        if (!fs.existsSync(filePath)) {
            return null;
        }
        
        const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        return data;
    } catch (error) {
        console.error('Failed reading JSON file: ' + `${targetDir}/${safeFilename}`, error);
        return null;
    }
});

// IPC para obtener la lista de pantallas conectadas
ipcMain.handle('get-displays', () => {
    return {
        displays: screen.getAllDisplays(),
        primaryDisplay: screen.getPrimaryDisplay()
    };
});

// IPC para escuchar errores del proyector y los reenvía a la ventana principal
ipcMain.on('projector-error', (event, data) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('projector-error', data);
    }
});

// IPC para abrir una ventana de proyección en un monitor específico
ipcMain.handle('open-projector-window', (event, { electronInternalId, displayId, label, bounds: reqBounds }) => {
    mlog('WIN', `open-projector-window called | displayId=${displayId} | electronInternalId=${electronInternalId} | label=${label} | bounds=${JSON.stringify(reqBounds)}`);

    if (projectorWindows.has(displayId)) {
        const existing = projectorWindows.get(displayId);
        if (!existing.isDestroyed()) {
            existing.focus();
            mlog('WIN', `Existing window for ${displayId} — only focus`);
            return { success: true, existed: true };
        }
        projectorWindows.delete(displayId);
    }

    const displays = screen.getAllDisplays();
    mlog('WIN', `Detected displays by screen.getAllDisplays:`);
    displays.forEach(d => {
        mlog('WIN', `  · id=${d.id} | label="${d.label}" | bounds=${JSON.stringify(d.bounds)} | internal=${d.internal} | primary=${d.id === screen.getPrimaryDisplay().id}`);
    });

    let targetDisplay = null;
    let matchType = '';

    // 1) PRIORIDAD: buscar por label + posición (x, y) cuando hay varias pantallas con igual label
    if (label && reqBounds && Number.isFinite(reqBounds.x) && Number.isFinite(reqBounds.y)) {
        targetDisplay = displays.find(
            d => d.label === label && d.bounds.x === reqBounds.x && d.bounds.y === reqBounds.y
        );
        if (targetDisplay) matchType = 'LABEL_AND_POS';
    }

    // 2) Siguiente: buscar por label
    if (!targetDisplay && label) {
        targetDisplay = displays.find(d => d.label === label);
        if (targetDisplay) matchType = 'LABEL';
    }

    // 3) Si no se encuentra por label, usar el ID interno
    if (!targetDisplay && electronInternalId) {
        targetDisplay = displays.find(d => d.id === electronInternalId);
        if (targetDisplay) matchType = 'ID_DIRECTO';
    }

    // 4) Último recurso: solo si de verdad no hay forma de saber cuál es.
    //    Aquí SÍ avisamos — abrir en el monitor equivocado en vivo es peor que un error visible.
    const usedBlindFallback = !targetDisplay;
    if (usedBlindFallback) {
        targetDisplay = displays[1] || displays[0];
        matchType = 'FALLBACK_CIEGO';
        mlog('WIN', `⚠️ WARNING: there is no match by id nor label for "${label}". Using blind fallback — chosen display might be unaccurate.`);
    }

    const finalDisplay = targetDisplay;
    mlog('WIN', `Selected target: ${matchType} | label="${finalDisplay.label}" | id=${finalDisplay.id} | bounds=${JSON.stringify(finalDisplay.bounds)}`);

    if (usedBlindFallback) {
        event.sender.send('projector-fallback-warning', { displayId, label, chosenLabel: finalDisplay.label });
    }

    const { x, y, width, height } = finalDisplay.bounds;
    mlog('WIN', `Creating window at x=${x} y=${y} w=${width} h=${height}`);

    const win = new BrowserWindow({
        x, y, width, height,
        show: false,            // no mostrar aún
        frame: false,
        autoHideMenuBar: true,
        fullscreen: false,      // fullscreen se activa después
        fullscreenable: false,  // nuevo: evita que macOS trate la ventana como candidata a space
        roundedCorners: false,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            backgroundThrottling: false
        }
    });

    win._targetBounds = { x, y, width, height };
    win._displayLabel = finalDisplay.label;

    win.loadFile(path.join(__dirname, 'templates', 'proyector.html'), {
        search: `id=${displayId}`
    });

    win.webContents.on('did-finish-load', () => {
        mlog('WIN', `did-finish-load for ${displayId} | current bounds: ${JSON.stringify(win.getBounds())}`);
    });

    win.webContents.on('did-fail-load', (e, code, desc, url) => {
        mlog('WIN', `did-fail-load for ${displayId} | code=${code} | desc=${desc} | url=${url}`);
    });

    win.once('ready-to-show', () => {
        mlog('WIN', `ready-to-show for ${displayId}`);
        win.showInactive();

        if (process.platform === 'darwin') {
            try {
                win.setWindowButtonVisibility?.(false);
                win.setAlwaysOnTop(true, 'main-menu', 1);
                win.moveTop();

                // macOS recorta la ventana 30px por arriba cuando es frame:false
                // (para no tapar la menu bar). Con alwaysOnTop ya elevada, reaplicamos
                // los bounds completos para cubrir hasta y=0.
                win.setBounds({ x, y, width, height });

                mlog('WIN', `macOS: alwaysOnTop + setBounds | bounds: ${JSON.stringify(win.getBounds())}`);

                // Segunda pasada por si macOS vuelve a ajustar en el siguiente tick
                setTimeout(() => {
                    if (!win.isDestroyed()) {
                        win.setBounds({ x, y, width, height });
                        mlog('WIN', `macOS: setBounds reinforcement | bounds: ${JSON.stringify(win.getBounds())}`);
                    }
                }, 100);
            } catch (e) {
                mlog('WIN', `macOS: error in elevation: ${e.message}`);
            }
        }
    });

    win.on('close', (e) => {
        mlog('WIN', `Window CLOSE event | displayId=${displayId} | defaultPrevented=${e.defaultPrevented}`);
    });

    win.on('closed', () => {
        mlog('WIN', `Window CLOSED | displayId=${displayId} | projectorWindows keys antes de borrar: ${[...projectorWindows.keys()].join(',')}`);
        projectorWindows.delete(displayId);

        const mainWin = BrowserWindow.getAllWindows().find(w =>
            !w.isDestroyed() &&
            w !== win &&
            ![...projectorWindows.values()].includes(w)
        );
        if (mainWin) mainWin.webContents.send('projector-closed', displayId);
    });

    projectorWindows.set(displayId, win);

    return { success: true, existed: false };
});

ipcMain.handle('close-projector-window', (event, displayId) => {
    mlog('WIN', `close-projector-window (IPC) | displayId=${displayId} | caller webContents=${event.sender.id}`);

    const win = projectorWindows.get(displayId);
    if (win && !win.isDestroyed()) {
        win.close();
    }
    projectorWindows.delete(displayId);
    return { success: true };
});

ipcMain.handle('focus-projector-window', (event, displayId) => {
    const win = projectorWindows.get(displayId);
    if (win && !win.isDestroyed()) {
        win.focus();
        return { success: true };
    }
    return { success: false };
});

ipcMain.handle('is-projector-open', (event, displayId) => {
    const win = projectorWindows.get(displayId);
    return !!(win && !win.isDestroyed());
});

ipcMain.handle('close-all-projectors', () => {
    projectorWindows.forEach((win) => {
        if (!win.isDestroyed()) win.close();
    });
    projectorWindows.clear();
    return { success: true };
});

ipcMain.handle('app-quit', () => {
    _allowMainClose = true;
    projectorWindows.forEach(win => {
        win.destroy();
    });
    app.quit();
});

ipcMain.handle('close-window-confirmed', () => {
    _allowMainClose = true;
    mainWindow.close();
});

ipcMain.handle('app-reload', () => {
    projectorWindows.forEach((win) => {
        if (!win.isDestroyed()) { win.close(); }
    });
    projectorWindows.clear();
    mainWindow.reload();
});

ipcMain.on('window-minimize', () => mainWindow.minimize());

ipcMain.on('window-maximize', () => {
    if (mainWindow.isMaximized()) {
        mainWindow.unmaximize();
    } else {
        mainWindow.maximize();
    }
});

ipcMain.handle('window-is-maximized', () => {
    return mainWindow && !mainWindow.isDestroyed() ? mainWindow.isMaximized() : false;
});

ipcMain.on('window-close', () => {
    projectorWindows.forEach((win) => {
        if (!win.isDestroyed()) { win.close(); }
    });
    projectorWindows.clear();
});

ipcMain.on('open-devtools', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    win.webContents.openDevTools({ mode: 'detach' });
});

ipcMain.handle('set-debug-logging', (event, enabled) => {
    debugState.enabled = !!enabled;
    if (enabled) {
        ensureLogStream();
        writeLog('SYS', '=== Debug logging enabled ===');
        writeLog('SYS', `File: ${logFilePath}`);
    }
    return { success: true, path: logFilePath };
});

ipcMain.handle('debug-log', (event, tag, message) => {
    writeLog(tag, message);
    return { success: true };
});

ipcMain.on('load-locales-sync', (event) => {
    event.returnValue = readLocalesSync();
});

ipcMain.handle('get-log-path', () => logFilePath);

ipcMain.handle('load-config', () => readJsonFile(CONFIG_FILE, CONFIG_BAK, isConfigStructurallyValid));
ipcMain.handle('save-config', (event, data, options) => writeJsonFile(CONFIG_FILE, CONFIG_BAK, data, isConfigStructurallyValid, options));

ipcMain.handle('load-themes', () => readJsonFile(THEMES_FILE, THEMES_BAK, Array.isArray));
ipcMain.handle('save-themes', (event, data) => writeJsonFile(THEMES_FILE, THEMES_BAK, data, Array.isArray));

app.whenReady().then(() => {
    registerFileProtocolHandler();
    seedUserDirectories();
    createWindow();

    function repositionActiveProjectors(sourceEvent) {
        mlog('WIN', `${sourceEvent} triggered — checking windows against current topology`);

        const displays = screen.getAllDisplays();

        projectorWindows.forEach((win, displayId) => {
            if (!win || win.isDestroyed()) return;

            let disp = null;
            if (win._displayLabel && win._targetBounds) {
                disp = displays.find(
                    d => d.label === win._displayLabel &&
                         d.bounds.x === win._targetBounds.x &&
                         d.bounds.y === win._targetBounds.y
                ) || null;
            }
            if (!disp && win._displayLabel) {
                disp = displays.find(d => d.label === win._displayLabel) || null;
            }

            if (!disp) {
                // El monitor de esta ventana ya no existe. No movemos; su propio flujo
                // (handleRemovedDisplay) cerrará el proyector y quitará la miniatura.
                mlog('WIN', `${sourceEvent}: no monitor for "${win._displayLabel}" (${displayId})`);
                return;
            }

            const target = disp.bounds;
            const current = win.getBounds();
            const off =
                current.x !== target.x ||
                current.y !== target.y ||
                current.width !== target.width ||
                current.height !== target.height;

            if (off) {
                mlog('WIN', `${sourceEvent}: repositioning ${displayId} | actual=${JSON.stringify(current)} | nuevo=${JSON.stringify(target)}`);
                win.setBounds(target);
                win._targetBounds = { x: target.x, y: target.y, width: target.width, height: target.height };
            } else {
                mlog('WIN', `${sourceEvent}: ${displayId} is already within correct bounds`);
            }
        });
    }

    screen.on('display-removed', () => {
        repositionActiveProjectors('display-removed');
    });

    screen.on('display-added', () => {
        repositionActiveProjectors('display-added');
    });
});
