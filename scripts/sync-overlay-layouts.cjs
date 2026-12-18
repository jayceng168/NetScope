#!/usr/bin/env node
'use strict';

/**
 * Regenerates electron/overlay-layouts.ts from the single source of truth
 * renderer/src/overlayLayouts.ts.
 *
 * tsconfig.electron has rootDir=electron, so main cannot import a renderer file
 * across directories while keeping the existing dist-electron entry layout.
 * This script copies the pure, dependency-free module verbatim into electron/
 * so both processes evaluate exactly the same layout tables and formulas.
 *
 * Usage: node scripts/sync-overlay-layouts.cjs [--check]
 */
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const sourcePath = path.join(root, 'renderer', 'src', 'overlayLayouts.ts');
const targetPath = path.join(root, 'electron', 'overlay-layouts.ts');
const banner = [
  '/* AUTO-GENERATED from renderer/src/overlayLayouts.ts by scripts/sync-overlay-layouts.cjs. */',
  '/* Do not edit by hand: change renderer/src/overlayLayouts.ts and run `npm run sync:overlay-layouts` (also runs before build:electron). */',
  '',
].join('\n');

const source = fs.readFileSync(sourcePath, 'utf8').replace(/\r\n/g, '\n');
const expected = banner + source;
const check = process.argv.includes('--check');

/**
 * Load the TS source just for validation. The sync itself stays text-only so ordering
 * and formatting are byte-identical; this only evaluates the same exported functions
 * the two processes will run, across every layout / font size / item count we accept.
 */
function validateLayoutConstraints() {
  const ts = require('typescript');
  const js = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: sourcePath,
  }).outputText;
  const mod = { exports: {} };
  new Function('exports', 'require', 'module', '__filename', '__dirname', js)(mod.exports, require, mod, sourcePath, path.dirname(sourcePath));
  const layouts = [...mod.exports.OVERLAY_LAYOUT_IDS, 'taskbar'];
  const fontSizes = [8, 10, 11, 12, 13, 14, 16, 18, 20, 24, 30];
  const itemCounts = [0, 1, 2, 3, 4, 5, 6, 7, 8];
  const errors = [];
  for (const layout of layouts) {
    for (const fontSize of fontSizes) {
      for (const itemCount of itemCounts) {
        const min = mod.exports.getOverlayLayoutMinSize(layout, fontSize, itemCount);
        const rec = mod.exports.getOverlayLayoutRecommendedSize(layout, fontSize, itemCount);
        if (min.width > rec.width || min.height > rec.height) {
          errors.push(`${layout} fontSize=${fontSize} itemCount=${itemCount}: min ${min.width}x${min.height} > recommended ${rec.width}x${rec.height}`);
        }
      }
    }
  }
  if (errors.length) {
    console.error('overlay-layouts: invalid constraints — min size must never exceed recommended size:');
    for (const line of errors.slice(0, 24)) console.error('  ' + line);
    if (errors.length > 24) console.error(`  ... and ${errors.length - 24} more`);
    return false;
  }
  console.log(`overlay-layouts: constraint check passed (${layouts.length} layouts x ${fontSizes.length} font sizes x ${itemCounts.length} item counts)`);
  return true;
}

if (check) {
  const actual = fs.existsSync(targetPath) ? fs.readFileSync(targetPath, 'utf8').replace(/\r\n/g, '\n') : '';
  if (actual !== expected) {
    console.error('electron/overlay-layouts.ts is out of sync with renderer/src/overlayLayouts.ts. Run npm run sync:overlay-layouts.');
    process.exitCode = 1;
  } else {
    console.log('overlay-layouts: in sync');
  }
  if (!validateLayoutConstraints()) process.exitCode = 1;
} else if (fs.existsSync(targetPath) && fs.readFileSync(targetPath, 'utf8').replace(/\r\n/g, '\n') === expected) {
  console.log('overlay-layouts: already in sync');
  if (!validateLayoutConstraints()) process.exitCode = 1;
} else {
  fs.writeFileSync(targetPath, expected, 'utf8');
  console.log('overlay-layouts: synced from renderer/src/overlayLayouts.ts');
  if (!validateLayoutConstraints()) process.exitCode = 1;
}
