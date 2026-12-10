#!/usr/bin/env node
/**
 * QUANTIS - Vercel Serverless Bundle & Prisma Binary Verification Script
 * Fails the build if:
 *  - api/_bundle.cjs is missing or smaller than 10 KB
 *  - Prisma's rhel-openssl-3.0.x query engine is missing from node_modules/.prisma/client
 *  - Unexpected third-party runtime packages remain unbundled via require()
 */

import fs from 'node:fs';
import path from 'node:path';
import { builtinModules } from 'node:module';

const bundlePath = path.resolve(process.cwd(), 'api/_bundle.cjs');
const prismaClientDir = path.resolve(process.cwd(), 'node_modules/.prisma/client');

if (!fs.existsSync(bundlePath)) {
  console.error('[verify-api-bundle] FAIL: api/_bundle.cjs does not exist.');
  process.exit(1);
}

const stat = fs.statSync(bundlePath);
if (stat.size < 10 * 1024) {
  console.error(`[verify-api-bundle] FAIL: api/_bundle.cjs is unexpectedly small (${stat.size} bytes < 10240).`);
  process.exit(1);
}

if (!fs.existsSync(prismaClientDir)) {
  console.error('[verify-api-bundle] FAIL: node_modules/.prisma/client does not exist. Run prisma generate first.');
  process.exit(1);
}

const prismaFiles = fs.readdirSync(prismaClientDir);
const rhelEngine = prismaFiles.find((f) => f.includes('rhel-openssl-3.0.x'));
if (!rhelEngine) {
  console.error(
    `[verify-api-bundle] FAIL: Prisma rhel-openssl-3.0.x engine missing in node_modules/.prisma/client. Found: ${prismaFiles.join(', ')}`
  );
  process.exit(1);
}

const code = fs.readFileSync(bundlePath, 'utf8');

const builtins = new Set([
  ...builtinModules,
  ...builtinModules.map((m) => (m.startsWith('node:') ? m : `node:${m}`)),
]);

const allowedExternals = new Set([
  '@prisma/client',
  '.prisma/client',
  'prisma',
]);

// Known optional try/catch requires inside bundled dependencies (`pg`, `ws`, `debug`)
const optionalTryCatchExternals = new Set([
  'pg-native',
  'bufferutil',
  'utf-8-validate',
  'supports-color',
]);

// Strip known iconv-lite diagnostic warning strings mentioning require('iconv-lite').*
const scanCode = code.replace(/require\(['"]iconv-lite['"]\)\.(?:extendNodeEncodings|undoExtendNodeEncodings)\(\)/g, '');

const foundExternals = new Set();
const unexpectedExternals = new Set();
const optionalExternals = new Set();

for (const match of scanCode.matchAll(/(?:\b__require|\brequire)\((["'])([^"']+)\1\)/g)) {
  const target = match[2];
  if (target.startsWith('./') || target.startsWith('../')) continue;
  if (builtins.has(target)) continue;
  if (allowedExternals.has(target) || target.startsWith('@prisma/client/') || target.startsWith('.prisma/')) {
    foundExternals.add(target);
    continue;
  }
  if (optionalTryCatchExternals.has(target)) {
    optionalExternals.add(target);
    continue;
  }
  unexpectedExternals.add(target);
}

if (unexpectedExternals.size > 0) {
  console.error(
    `[verify-api-bundle] FAIL: Found unexpected external require() calls in api/_bundle.cjs: ${Array.from(unexpectedExternals).join(', ')}`
  );
  process.exit(1);
}

console.log(
  `[verify-api-bundle] PASS: api/_bundle.cjs (${Math.round(stat.size / 1024)} KB), Prisma engine (${rhelEngine}), allowed externals (${Array.from(foundExternals).join(', ') || 'none'}), optional try/catch (${Array.from(optionalExternals).join(', ') || 'none'}).`
);
