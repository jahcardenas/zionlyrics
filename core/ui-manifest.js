#!/usr/bin/env node
/**
 * Genera ui-manifest.json hasheando los archivos que pueden actualizarse por git:
 *   - js/       (excluye integrity.js y ui.js, que son trust anchors del bundle)
 *   - css/
 *   - templates/
 *
 * Ignora dotfiles (.DS_Store, ._*, .gitkeep, …) y archivos de sistema (Thumbs.db, desktop.ini).
 *
 * Uso:  node scripts/generate-ui-manifest.js
 * Salida:  ui-manifest.json  en la raíz del proyecto
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.resolve(__dirname, '..');
const DIRS = ['js', 'css', 'templates', 'lang'];
const OUTPUT = path.join(ROOT, 'ui-manifest.json');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

const IGNORED_NAMES = new Set([
    'Thumbs.db',
    'desktop.ini',
    '.gitkeep',
    '.gitignore',
    '.gitattributes',
]);

const EXCLUDED_FROM_MANIFEST = new Set([
    'js/tiptap.editor.bundle.js',
    'js/tiptap.editor.bundle.js.map',
]);

function walk(dir) {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const name = entry.name;
        if (name.startsWith('.')) continue;             // .DS_Store, ._*, .gitkeep, …
        if (IGNORED_NAMES.has(name)) continue;          // Thumbs.db, desktop.ini, …

        const full = path.join(dir, name);
        if (entry.isDirectory()) {
            out.push(...walk(full));
        } else if (entry.isFile()) {
            out.push(path.relative(ROOT, full).replace(/\\/g, '/'));
        }
    }
    return out;
}

function sha256File(file) {
    const buf = fs.readFileSync(file);
    return 'sha256:' + crypto.createHash('sha256').update(buf).digest('hex');
}

function main() {
    const files = [];
    for (const dir of DIRS) {
        const abs = path.join(ROOT, dir);
        if (!fs.existsSync(abs)) {
            console.warn(`generate-ui-manifest: skipping missing dir "${dir}"`);
            continue;
        }
        for (const f of walk(abs)) {
            if (EXCLUDED_FROM_MANIFEST.has(f)) continue;
            files.push(f);
        }
    }
    files.sort();

    const hashes = {};
    for (const f of files) {
        hashes[f] = sha256File(path.join(ROOT, f));
    }

    const manifest = {
        uiVersion: pkg.version || '0.0.0',
        bundleVersion: pkg.version || '0.0.0',
        generatedAt: new Date().toISOString(),
        fileCount: files.length,
        hashes
    };

    // Changelog opcional (si existe changelog.json en la raíz)
    const changelogPath = path.join(ROOT, 'changelog.json');
    if (fs.existsSync(changelogPath)) {
        try {
            manifest.changelog = JSON.parse(fs.readFileSync(changelogPath, 'utf8'));
        } catch (e) {
            console.warn('changelog.json invalid:', e.message);
        }
    }

    fs.writeFileSync(OUTPUT, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
    console.log(`✔ ui-manifest.json generado: ${files.length} archivos`);
    console.log(`  Versión: ${manifest.uiVersion}`);
    console.log(`  Output:  ${OUTPUT}`);
}

main();