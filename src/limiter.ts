import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

export class Limiter {
  private queue: Promise<void> = Promise.resolve();
  private nextStart: number;
  private cooldown = 0;
  readonly starts: number[] = [];
  constructor(readonly rate: number, readonly now = () => performance.now(),
    readonly wait: (ms: number) => Promise<unknown> = sleep) {
    if (!Number.isInteger(rate) || rate < 1 || rate > 100) throw new Error('Rate must be an integer from 1 to 100');
    // A restart waits a full second so a previous process's last slots cannot burst with ours.
    this.nextStart = now() + 1001;
  }
  slowDown(ms: number): void { this.cooldown = Math.max(this.cooldown, this.now() + ms); }
  slot(): Promise<void> {
    const task = this.queue.then(async () => {
      for (;;) {
        const remaining = Math.max(this.nextStart, this.cooldown) - this.now();
        if (remaining <= 0) break;
        await this.wait(remaining);
      }
      const actual = this.now();
      this.starts.push(actual);
      // Extra millisecond avoids boundary ambiguity in a rolling second.
      this.nextStart = actual + 1000 / this.rate + 1;
    });
    this.queue = task.catch(() => {});
    return task;
  }
}
