export class AccountExecutionQueue {
  private readonly tails = new Map<string, Promise<void>>();

  enqueue<T>(accountId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(accountId) ?? Promise.resolve();
    const result = previous.then(task, task);
    this.tails.set(accountId, result.then(() => undefined, () => undefined));
    return result;
  }
}
