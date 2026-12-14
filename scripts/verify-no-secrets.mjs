#!/usr/bin/env node
/**
 * Safety check run after `npm run build:public` to guarantee no Google API keys
 * were accidentally bundled into `dist/`.
 */
import fs from 'node:fs';
import path from 'node:path';

const DIST_DIR = path.resolve('dist');
const SECRET_PATTERN = /AIza[0-9A-Za-z\-_]{35}/g;

function scanDir(dir) {
  const leaks = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      leaks.push(...scanDir(full));
    } else if (/\.(js|html|css|json|map)$/.test(entry.name)) {
      const content = fs.readFileSync(full, 'utf8');
      if (SECRET_PATTERN.test(content)) {
        leaks.push(path.relative(DIST_DIR, full));
      }
    }
  }
  return leaks;
}

const leaks = scanDir(DIST_DIR);
if (leaks.length > 0) {
  console.error('[SECURITY] ABORT: Found Google API key in dist/ files:', leaks.join(', '));
  process.exit(1);
}
console.log('[SECURITY] Verified dist/ contains zero Google API keys — safe to upload!');
