import { TerminalStreamRegistry } from './terminal-stream-registry';

describe('terminal stream registry', () => {
  it('closes every stream for one terminal and leaves another terminal open', () => {
    const registry = new TerminalStreamRegistry();
    const closed: string[] = [];
    registry.track('terminal-a', () => closed.push('a1'));
    registry.track('terminal-a', () => closed.push('a2'));
    const releaseB = registry.track('terminal-b', () => closed.push('b'));

    registry.closeTerminal('terminal-a');

    expect(closed).toEqual(['a1', 'a2']);
    expect(registry.activeCount('terminal-a')).toBe(0);
    expect(registry.activeCount('terminal-b')).toBe(1);
    releaseB();
    expect(registry.activeCount('terminal-b')).toBe(0);
    registry.closeTerminal('terminal-b');
    expect(closed).toEqual(['a1', 'a2']);
  });

  it('does not close a stream that already stopped', () => {
    const registry = new TerminalStreamRegistry();
    const closed: string[] = [];
    const release = registry.track('terminal-a', () => closed.push('a'));
    release();
    registry.closeTerminal('terminal-a');
    expect(closed).toEqual([]);
  });
});
