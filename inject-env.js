/**
 * QUANTIS - Environment Loader Utility
 * Reads local .env variables when not already set in process.env without mutating files or logging secrets.
 */

import fs from 'fs';
import path from 'path';

export function injectEnvironment() {
  try {
    const envPath = path.join(process.cwd(), '.env');
    if (fs.existsSync(envPath)) {
      const envContent = fs.readFileSync(envPath, 'utf8');
      envContent.split('\n').forEach((line) => {
        const trimmed = line.trim();
        if (trimmed && !trimmed.startsWith('#')) {
          const eqIdx = trimmed.indexOf('=');
          if (eqIdx > 0) {
            const key = trimmed.substring(0, eqIdx).trim();
            let val = trimmed.substring(eqIdx + 1).trim();
            if (
              (val.startsWith('"') && val.endsWith('"')) ||
              (val.startsWith("'") && val.endsWith("'"))
            ) {
              val = val.substring(1, val.length - 1);
            }
            if (!process.env[key] && val) {
              process.env[key] = val;
            }
          }
        }
      });
    }
  } catch {
    // Non-blocking
  }
}

injectEnvironment();
