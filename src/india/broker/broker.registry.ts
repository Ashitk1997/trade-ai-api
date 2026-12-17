import { BadRequestException, Injectable } from '@nestjs/common';
import { BrokerAdapter } from './broker.types';
import { DhanAdapter } from './dhan/dhan.adapter';

@Injectable()
export class BrokerRegistry {
  private readonly adapters: Map<string, BrokerAdapter>;

  constructor(dhan: DhanAdapter) {
    this.adapters = new Map([dhan].map((adapter) => [adapter.id, adapter]));
  }

  list() {
    return [...this.adapters.values()].map((adapter) => ({
      id: adapter.id,
      name: adapter.name,
      tokenSteps: adapter.tokenSteps,
      login: adapter.loginMode?.() ?? null,
      needsLogin: adapter.needsLogin?.() ?? true,
    }));
  }

  get(id: string): BrokerAdapter {
    const adapter = this.adapters.get(id);
    if (!adapter) throw new BadRequestException(`Broker not supported: ${id}`);
    return adapter;
  }
}
