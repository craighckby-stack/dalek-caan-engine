/**
 * V1 Network Outage Detector
 * Encapsulates network status tracking (offline/online) using a controlled, non-global state pattern.
 * Siphoned from craighckby-stack/V1 loop-55 net-status.ts, hardened with structured state management.
 */

const NETWORK_ERROR_RE = /could not resolve host|enotfound|eai_again|econnrefused|econnreset|etimedout|ehostunreach|enetunreach|epipe|connection timed out|connection was reset|failed to connect|unable to connect|network request failed|network error|fetch failed|socket hang up|dns lookup|network is unreachable|temporary failure in name resolution|abort/i;

const OFFLINE_THRESHOLD = 3;
const RECOVERY_WINDOW_MS = 30000;

export interface NetStatusSnapshot {
  offline: boolean;
  since: string | null;
  consecutiveFailures: number;
  lastError: string | null;
  lastSource: string | null;
  lastSuccessAt: string | null;
  nextRetryAt: number | null;
}

interface InternalNetState {
  offline: boolean;
  since: string | null;
  consecutiveFailures: number;
  lastError: string | null;
  lastSource: string | null;
  lastSuccessAt: string | null;
  nextRetryAt: number | null;
}

class NetworkStatusManager {
  private static instance: NetworkStatusManager | null = null;
  private state: InternalNetState = {
    offline: false,
    since: null,
    consecutiveFailures: 0,
    lastError: null,
    lastSource: null,
    lastSuccessAt: null,
    nextRetryAt: null,
  };

  private constructor() {}

  public static getInstance(): NetworkStatusManager {
    if (!NetworkStatusManager.instance) {
      NetworkStatusManager.instance = new NetworkStatusManager();
    }
    return NetworkStatusManager.instance;
  }

  public getSnapshot(): NetStatusSnapshot {
    return { ...this.state } as NetStatusSnapshot;
  }

  public isOffline(): boolean {
    if (!this.state.offline) return false;
    return this.state.nextRetryAt !== null && Date.now() < this.state.nextRetryAt;
  }

  public noteFailure(source: string, err: string | null = null): { wentOffline: boolean } {
    this.state.consecutiveFailures += 1;
    this.state.lastSource = source;
    this.state.lastError = (err || 'network error').replace(/\s+/g, ' ').slice(0, 200);

    if (!this.state.offline && this.state.consecutiveFailures >= OFFLINE_THRESHOLD) {
      this.state.offline = true;
      this.state.since = new Date().toISOString();
      this.state.nextRetryAt = Date.now() + RECOVERY_WINDOW_MS;
      return { wentOffline: true };
    }
    if (this.state.offline) {
      this.state.nextRetryAt = Date.now() + RECOVERY_WINDOW_MS;
    }
    return { wentOffline: false };
  }

  public noteSuccess(source: string): { recovered: boolean } {
    const wasOffline = this.state.offline;
    this.state.offline = false;
    this.state.since = null;
    this.state.consecutiveFailures = 0;
    this.state.lastError = null;
    this.state.lastSource = source;
    this.state.lastSuccessAt = new Date().toISOString();
    this.state.nextRetryAt = null;
    return { recovered: wasOffline };
  }
}

export function isNetworkErrorText(err: string | null | undefined): boolean {
  if (!err) return false;
  return NETWORK_ERROR_RE.test(err);
}

export const getNetStatus = () => NetworkStatusManager.getInstance().getSnapshot();
export const netStatusSnapshot = getNetStatus;
export const checkOffline = () => NetworkStatusManager.getInstance().isOffline();
export const isNetOffline = checkOffline;
export const recordFailure = (source: string, err?: string | null) => NetworkStatusManager.getInstance().noteFailure(source, err);
export const recordSuccess = (source: string) => NetworkStatusManager.getInstance().noteSuccess(source);
export const noteNetworkFailure = recordFailure;
export const noteNetworkSuccess = recordSuccess;

export { NetworkStatusManager };