import type { BrokerPlatform } from './broker-account.schema';

export type TerminalConnectedEvent = {
  accountId: string;
  ownerId: string;
  terminalId: string;
  platform: BrokerPlatform;
  brokerName: string;
  serverName: string;
  accountLogin: string;
};

/**
 * Notifications from BrokerAccountService to the terminal registry.
 * Implementations must be fire-and-forget and never throw into the caller:
 * the broker flow must not fail because bookkeeping failed.
 */
export interface TerminalLifecyclePort {
  /** A terminal is live for this account (fresh connect or confirmed existing session). */
  onConnected(event: TerminalConnectedEvent): void;
  /** The account no longer holds this terminal id (lost, replaced, or disconnected). */
  onReleased(event: { accountId: string; terminalId: string }): void;
  /** The customer asked to disconnect: stop keeping this account online. */
  onUserDisconnected(event: { accountId: string }): void;
  /** The broker account was deleted. */
  onRemoved(event: { accountId: string }): void;
}

let activePort: TerminalLifecyclePort | undefined;

export function registerTerminalLifecycle(port: TerminalLifecyclePort) {
  activePort = port;
}

export function unregisterTerminalLifecycle(port: TerminalLifecyclePort) {
  if (activePort === port) activePort = undefined;
}

export function getTerminalLifecycle(): TerminalLifecyclePort | undefined {
  return activePort;
}
