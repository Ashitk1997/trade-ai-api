export interface PositionMonitorPort {
  onAccountConnected(accountId: string): void;
  onAccountDisconnected(accountId: string): void;
  /** After place/close/cancel — push positions + pending over owner WebSocket. */
  onTradeActivity(ownerId: string, accountId: string, reason?: string): void;
}

let activeMonitor: PositionMonitorPort | undefined;

export function registerPositionMonitor(port: PositionMonitorPort) {
  activeMonitor = port;
}

export function unregisterPositionMonitor(port: PositionMonitorPort) {
  if (activeMonitor === port) activeMonitor = undefined;
}

export function getPositionMonitor(): PositionMonitorPort | undefined {
  return activeMonitor;
}