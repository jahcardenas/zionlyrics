#!/usr/bin/env node
/**
 * Release script — bump version, regenerate ui-manifest.json, commit, tag.
 *
 * Usage:
 *   npm run release           # patch (3.0.5 → 3.0.6)
 *   npm run release:minor     # minor (3.0.5 → 3.1.0)
 *   npm run release:major     # major (3.0.5 → 4.0.0)
 *
 * O directo:
 *   node core/release.js patch|minor|major
 *
 * Al terminar, pushear con:
 *   git push origin main --follow-tags
 *   (o: git push origin main && git push origin <tag>)
 *
 * El push del tag dispara el workflow "Build ZionLyrics" en GitHub Actions.
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PKG_PATH = path.join(ROOT, 'package.json');
const LOCK_PATH = path.join(ROOT, 'package-lock.json');
const MANIFEST_PATH = path.join(ROOT, 'ui-manifest.json');
const MANIFEST_GENERATOR = path.join(ROOT, 'core', 'ui-manifest.js');

// ---------- Leer versión actual (max entre package.json y último tag) ----------
const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'));

function parseVer(v) {
    const m = String(v || '').match(/^(\d+)\.(\d+)\.(\d+)$/);
    return m ? { major: +m[1], minor: +m[2], patch: +m[3] } : null;
}
function cmpVer(a, b) {
    return (a.major - b.major) || (a.minor - b.minor) || (a.patch - b.patch);
}

const pkgVer = parseVer(pkg.version);
if (!pkgVer) {
    console.error(`Versión inválida en package.json: "${pkg.version}" (esperado X.Y.Z)`);
    process.exit(1);
}

let latestTagVer = null;
try {
    const tag = execSync('git describe --tags --abbrev=0 --match "[0-9]*.[0-9]*.[0-9]*"',
        { cwd: ROOT, encoding: 'utf8', stdio: ['pipe','pipe','ignore'] }).trim();
    latestTagVer = parseVer(tag);
} catch (_) {}

const base = (latestTagVer && cmpVer(latestTagVer, pkgVer) > 0) ? latestTagVer : pkgVer;
if (latestTagVer && cmpVer(latestTagVer, pkgVer) > 0) {
    console.log(`⚠️  package.json (${pkg.version}) < último tag (${latestTagVer.major}.${latestTagVer.minor}.${latestTagVer.patch}).`);
    console.log(`   Uso el tag como base: ${latestTagVer.major}.${latestTagVer.minor}.${latestTagVer.patch} → next`);
}
const [major, minor, patch] = [base.major, base.minor, base.patch];

const bumpArg = (process.argv[2] || 'patch').toLowerCase();
const NEXT_VERSION = {
    patch: `${major}.${minor}.${patch + 1}`,
    minor: `${major}.${minor + 1}.0`,
    major: `${major + 1}.0.0`,
}[bumpArg];

if (!NEXT_VERSION) {
    console.error(`Bump type inválido "${bumpArg}". Usá: patch | minor | major`);
    process.exit(1);
}

const TAG = NEXT_VERSION;

// ---------- Helpers ----------
function run(cmd, desc) {
    console.log(`▸ ${desc}`);
    try {
        return execSync(cmd, { stdio: 'inherit', cwd: ROOT });
    } catch (e) {
        console.error(`\n❌ Falló: ${desc}`);
        console.error(`   Comando: ${cmd}`);
        console.error(`\n   Para restaurar: git checkout -- package.json package-lock.json ui-manifest.json`);
        process.exit(1);
    }
}

function runQuiet(cmd) {
    return execSync(cmd, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
}

// ---------- Main ----------
async function main() {
    console.log(`\n🚀 Release: ${pkg.version} → ${NEXT_VERSION} (${bumpArg})\n`);

    // 1. Generador de manifest existe
    if (!fs.existsSync(MANIFEST_GENERATOR)) {
        console.error(`❌ Generador de manifest no encontrado: ${MANIFEST_GENERATOR}`);
        process.exit(1);
    }

    // 2. package-lock.json existe (necesario para stage)
    if (!fs.existsSync(LOCK_PATH)) {
        console.error(`❌ package-lock.json no encontrado: ${LOCK_PATH}`);
        console.error('   Corré "npm install" primero.');
        process.exit(1);
    }

    // 3. Working tree limpio (solo tracked — untracked permitidos)
    const dirty = runQuiet('git status --porcelain --untracked-files=no');
    if (dirty) {
        console.error('❌ Working tree con cambios sin commitear en archivos tracked.');
        console.error('   Commitealos o guardalos en stash antes de correr el release.\n');
        console.error('Archivos sucios:');
        console.error(dirty.split('\n').map(l => '  ' + l).join('\n'));
        process.exit(1);
    }

    // 4. Warn si no estamos en main (5s para Ctrl+C)
    try {
        const branch = runQuiet('git branch --show-current');
        if (branch !== 'main') {
            console.warn(`⚠️  Branch actual: "${branch}" (esperado "main").`);
            console.warn('   Continuando en 5 segundos — Ctrl+C para abortar...');
            await sleep(5000);
        }
    } catch (_) {}

    // 5. Tag no debe existir
    try {
        execSync(`git rev-parse --verify refs/tags/${TAG}`, { stdio: 'pipe', cwd: ROOT });
        console.error(`❌ Tag "${TAG}" ya existe. Abortando.`);
        console.error(`   Borralo primero: git tag -d ${TAG} && git push origin :${TAG}`);
        process.exit(1);
    } catch (_) {
        // OK — tag no existe
    }

    // 6. Bump de versión (package.json + package-lock.json, sin commit/tag)
    run(`npm version ${NEXT_VERSION} --no-git-tag-version`, `Bump versión a ${NEXT_VERSION}`);

    // 7. Regenerar manifest con los hashes actuales
    run(`node core/ui-manifest.js`, 'Regenerar ui-manifest.json (hashes)');

    // 8. Verificar que el manifest tomó la versión nueva
    const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'));
    if (manifest.uiVersion !== NEXT_VERSION) {
        console.error(`❌ ui-manifest.json uiVersion (${manifest.uiVersion}) !== ${NEXT_VERSION}`);
        console.error('   Revisá core/ui-manifest.js — debe leer package.json.version.');
        console.error('   Para restaurar: git checkout -- package.json package-lock.json ui-manifest.json');
        process.exit(1);
    }

    // 9. Stage de los 3 archivos
    run('git add package.json package-lock.json ui-manifest.json',
        'Stage package.json, package-lock.json, ui-manifest.json');

    // 10. Commit
    run(`git commit -m "ZionLyrics Release ${NEXT_VERSION}"`, `Commit release ${NEXT_VERSION}`);

    // 11. Tag anotado (--follow-tags solo pushea anotados)
    run(`git tag -a ${TAG} -m "ZionLyrics Release ${NEXT_VERSION}"`, `Tag ${TAG} (anotado)`);

    // ---------- Éxito ----------
    console.log(`\n✅ Release ${NEXT_VERSION} listo localmente.\n`);
    console.log('Próximos pasos:');
    console.log(`  1. Revisar:  git show ${TAG} --stat`);
    console.log(`  2. Pushear:  git push origin main --follow-tags`);
    console.log(`               (o: git push origin main && git push origin ${TAG})`);
    console.log(`\nEl push del tag dispara "Build ZionLyrics" en GitHub Actions.`);
    console.log(`Cuando termine, los instaladores quedan en GitHub Releases.\n`);
}

main().catch(err => {
    console.error('\n❌ Error inesperado:', err.message);
    process.exit(1);
});