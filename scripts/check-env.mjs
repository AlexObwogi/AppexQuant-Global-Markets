/**
 * QUANTIS - Environment Build Guard
 * Exits 1 if any configured VITE_DERIV_*_URL contains query strings, hashes, or token-like segments.
 * Never prints variable values.
 */

const varsToCheck = [
  'VITE_DERIV_DEPOSIT_URL',
  'VITE_DERIV_WITHDRAW_URL',
  'VITE_DERIV_TRANSFER_URL',
  'VITE_DERIV_P2P_URL',
];

let hasError = false;

for (const varName of varsToCheck) {
  const val = process.env[varName];
  if (val && typeof val === 'string') {
    const trimmed = val.trim();
    if (trimmed !== '') {
      if (
        trimmed.includes('?') ||
        trimmed.includes('#') ||
        /token|otp|verif|session/i.test(trimmed)
      ) {
        console.error(`[QUANTIS BuildGuard] ${varName} contains disallowed query parameters or sensitive segments.`);
        hasError = true;
      }
    }
  }
}

if (hasError) {
  process.exit(1);
} else {
  console.log('[QUANTIS BuildGuard] Environment URLs validated.');
}
