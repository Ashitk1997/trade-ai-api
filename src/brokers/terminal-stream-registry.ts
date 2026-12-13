export class TerminalStreamRegistry {
  private readonly streams = new Map<string, Set<() => void>>();

  track(terminalId: string, close: () => void): () => void {
    const key = terminalId.trim();
    if (!key) return () => undefined;
    const set = this.streams.get(key) ?? new Set<() => void>();
    set.add(close);
    this.streams.set(key, set);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      set.delete(close);
      if (set.size === 0) this.streams.delete(key);
    };
  }

  activeCount(terminalId: string): number {
    return this.streams.get(terminalId.trim())?.size ?? 0;
  }

  closeTerminal(terminalId: string) {
    const key = terminalId.trim();
    const set = this.streams.get(key);
    if (!set) return;
    this.streams.delete(key);
    for (const close of [...set]) close();
  }

  closeAll() {
    for (const key of [...this.streams.keys()]) this.closeTerminal(key);
  }
}
