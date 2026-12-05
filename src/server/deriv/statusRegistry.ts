export type RuntimeSubsystemHealth = 'HEALTHY' | 'DEGRADED' | 'DISCONNECTED';

interface GatewayRuntimeTelemetry {
  state: 'CONNECTED' | 'CONNECTING' | 'RECONNECTING' | 'DISCONNECTED' | 'ERROR';
  lastTickAt: number | null;
  lastError: string | null;
  lastExecutionError: string | null;
  lastExecutionErrorAt: number | null;
}

const telemetry: GatewayRuntimeTelemetry = {
  state: 'DISCONNECTED',
  lastTickAt: null,
  lastError: null,
  lastExecutionError: null,
  lastExecutionErrorAt: null,
};

export function updateMarketFeedTelemetry(patch: Partial<Pick<GatewayRuntimeTelemetry, 'state' | 'lastTickAt' | 'lastError'>>): void {
  Object.assign(telemetry, patch);
}

export function recordExecutionSocketResult(ok: boolean, errorMessage?: string | null): void {
  if (ok) {
    telemetry.lastExecutionError = null;
    telemetry.lastExecutionErrorAt = null;
  } else {
    telemetry.lastExecutionError = errorMessage || 'Execution socket failure';
    telemetry.lastExecutionErrorAt = Date.now();
  }
}

export function getRealMarketFeedHealth(): RuntimeSubsystemHealth {
  if (telemetry.state === 'CONNECTED') {
    if (telemetry.lastTickAt && Date.now() - telemetry.lastTickAt > 25_000) {
      return 'DEGRADED';
    }
    return 'HEALTHY';
  }
  if (telemetry.state === 'CONNECTING' || telemetry.state === 'RECONNECTING' || telemetry.state === 'ERROR') {
    return 'DEGRADED';
  }
  return 'DISCONNECTED';
}

export function getRealExecutionSocketHealth(connected: boolean, tokenValid: boolean): RuntimeSubsystemHealth {
  if (!connected || !tokenValid) return 'DISCONNECTED';
  if (
    telemetry.lastExecutionErrorAt &&
    Date.now() - telemetry.lastExecutionErrorAt < 5 * 60 * 1000
  ) {
    return 'DEGRADED';
  }
  return 'HEALTHY';
}
