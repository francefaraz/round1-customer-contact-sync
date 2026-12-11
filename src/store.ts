import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

// One owning process. Clone + durable replacement is a small-demo transaction,
// not a replacement for Postgres WAL, row locks, leases or power-loss guarantees.
export class Store<T> {
  private state: T;
  constructor(readonly path: string, initial: () => T) {
    mkdirSync(dirname(path), { recursive: true });
    this.state = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) as T : initial();
  }
  read(): T { return structuredClone(this.state); }
  transaction<R>(change: (draft: T) => R): R {
    const draft = structuredClone(this.state);
    const result = change(draft);
    const temporary = `${this.path}.tmp`;
    const fd = openSync(temporary, 'w');
    try { writeFileSync(fd, JSON.stringify(draft)); fsyncSync(fd); }
    finally { closeSync(fd); }
    renameSync(temporary, this.path);
    this.state = draft;
    return result;
  }
}
