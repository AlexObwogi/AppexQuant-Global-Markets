#!/usr/bin/env node
/**
 * QUANTIS - Unified Build Runner
 * Generates a shared BUILD_ID, runs environment checks & Prisma generation,
 * builds the Vite SPA + dist/build-info.json, bundles the self-sufficient Vercel
 * serverless entrypoint (api/_bundle.cjs), and verifies bundle integrity.
 */

import { execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const withServer = process.argv.includes('--with-server');
const ts = new Date().toISOString().replace(/[-:.]/g, '').slice(0, 15) + 'Z';
const rand = crypto.randomBytes(3).toString('hex');
const buildId = `${ts}-${rand}`;
const builtAt = new Date().toISOString();

const sharedEnv = {
  ...process.env,
  VITE_DERIV_DEPOSIT_URL: process.env.VERCEL
    ? process.env.VITE_DERIV_DEPOSIT_URL
    : 'https://home.deriv.com',
  VITE_BUILD_ID: buildId,
  QUANTIS_BUILD_ID: buildId,
};

function run(cmd) {
  execSync(cmd, { stdio: 'inherit', env: sharedEnv });
}

console.log(`[QUANTIS Build] Build ID: ${buildId}`);

run('node scripts/check-env.mjs');
run('npx prisma generate --schema=./src/lib/db/schema.prisma');
run('npx vite build');

const distDir = path.resolve(process.cwd(), 'dist');
if (!fs.existsSync(distDir)) {
  fs.mkdirSync(distDir, { recursive: true });
}
fs.writeFileSync(
  path.join(distDir, 'build-info.json'),
  JSON.stringify({ buildId, builtAt }, null, 2) + '\n',
  'utf8'
);

if (withServer) {
  run(
    `npx esbuild server.ts --bundle --platform=node --format=cjs --packages=external --tree-shaking=true --minify-syntax --define:process.env.NODE_ENV='"production"' --define:process.env.QUANTIS_BUILD_ID='"${buildId}"' --outfile=server-dist/server.cjs`
  );
}

run(
  `npx esbuild api/_handler.ts --bundle --platform=node --format=cjs --external:@prisma/client --external:.prisma/client --external:prisma --external:vite --tree-shaking=true --minify-syntax --minify-whitespace --define:process.env.NODE_ENV='"production"' --define:process.env.QUANTIS_BUILD_ID='"${buildId}"' --outfile=api/_bundle.cjs`
);

run('node scripts/verify-api-bundle.mjs');
