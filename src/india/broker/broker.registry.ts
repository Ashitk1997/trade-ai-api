import { BadRequestException, Injectable } from '@nestjs/common';
import { AngelOneAdapter } from './angel/angel.adapter';
import { BrokerSettingsService } from './broker-settings';
import { BrokerAdapter } from './broker.types';
import { DhanAdapter } from './dhan/dhan.adapter';
import { ZerodhaAdapter } from './zerodha/zerodha.adapter';

/** Every broker the code knows. Which of them customers see is set by the owner in the owner console. */
@Injectable()
export class BrokerRegistry {
  private readonly adapters: Map<string, BrokerAdapter>;

  constructor(dhan: DhanAdapter, zerodha: ZerodhaAdapter, angel: AngelOneAdapter, private readonly settings: BrokerSettingsService) {
    this.adapters = new Map([dhan, zerodha, angel].map((adapter) => [adapter.id, adapter]));
  }

  enabled(id: string): boolean {
    const adapter = this.adapters.get(id);
    return Boolean(adapter && (this.settings.enabled(id) ?? adapter.enabledByDefault ?? false));
  }

  /** The brokers customers can pick, and `keep` (the one already connected) even when the owner turned it off. */
  list(keep?: string) {
    return [...this.adapters.values()]
      .filter((adapter) => this.enabled(adapter.id) || adapter.id === keep)
      .map((adapter) => ({
        id: adapter.id,
        name: adapter.name,
        tokenSteps: adapter.tokenSteps,
        login: adapter.loginMode?.() ?? null,
        needsLogin: adapter.needsLogin?.() ?? true,
        enabled: this.enabled(adapter.id),
      }));
  }

  /** For the owner console. Saved secrets are never returned, only whether they are set. */
  ownerList() {
    return [...this.adapters.values()].map((adapter) => {
      const saved = new Set(this.settings.savedKeys(adapter.id));
      return {
        id: adapter.id,
        name: adapter.name,
        enabled: this.enabled(adapter.id),
        loginReady: Boolean(adapter.loginMode?.()),
        liveOrders: Boolean(adapter.placeOrder),
        setupSteps: adapter.setupSteps,
        fields: adapter.settingsFields.map((field) => ({
          ...field,
          saved: saved.has(field.key),
          value: field.secret ? '' : this.settings.key(adapter.id, field.key),
        })),
      };
    });
  }

  async saveSettings(id: string, input: { enabled?: boolean; keys?: Record<string, string> }) {
    const adapter = this.get(id);
    const known = new Set(adapter.settingsFields.map((field) => field.key));
    const unknown = Object.keys(input.keys ?? {}).filter((key) => !known.has(key));
    if (unknown.length) throw new BadRequestException(`${adapter.name} has no setting ${unknown.join(', ')}.`);
    if (Object.values(input.keys ?? {}).some((value) => typeof value !== 'string' || value.length > 500)) {
      throw new BadRequestException('Each key is text of at most 500 characters.');
    }
    await this.settings.save(id, input.enabled, input.keys, adapter.enabledByDefault ?? false);
    return this.ownerList();
  }

  get(id: string): BrokerAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new BadRequestException(`Broker not supported: ${id}`);
    return adapter;
  }
}
