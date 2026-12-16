import type { FlowRecord } from '@amnesia/mixnet';

import type { EndApi, EndReply } from './protocol';

/** What an end reports while it works. */
export interface EndListeners {
  onFlow?: (record: FlowRecord) => void;
  onStep?: (text: string) => void;
}

/**
 * One end of a payment, carried by its own worker.
 *
 * A worker is a JavaScript realm of its own, so it owns one mixnet tunnel with its own identity. Closing
 * the end terminates the worker and its tunnel; the next end starts from nothing.
 */
export class EndClient {
  private readonly worker: Worker;
  private readonly waiting = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  private nextId = 1;

  constructor(listeners: EndListeners = {}) {
    this.worker = new Worker(new URL('../worker/end.worker.ts', import.meta.url), { type: 'module', name: 'end' });
    this.worker.onmessage = (event: MessageEvent<EndReply>) => {
      const reply = event.data;
      if (reply.type === 'flow') listeners.onFlow?.(reply.record);
      else if (reply.type === 'step') listeners.onStep?.(reply.text);
      else {
        const waiter = this.waiting.get(reply.id);
        this.waiting.delete(reply.id);
        if (reply.type === 'result') waiter?.resolve(reply.value as never);
        else waiter?.reject(new Error(reply.message));
      }
    };
    this.worker.onerror = (event) => this.fail(new Error(event.message || 'the worker stopped'));
  }

  /** Calls the worker. */
  call<K extends keyof EndApi>(call: K, ...args: Parameters<EndApi[K]>): Promise<ReturnType<EndApi[K]>> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.waiting.set(id, { resolve: resolve as (value: never) => void, reject });
      this.worker.postMessage({ id, call, params: args[0] });
    });
  }

  /** Ends the worker, and its tunnel with it. */
  close(): void {
    this.worker.terminate();
    this.fail(new Error('closed'));
  }

  private fail(error: Error): void {
    for (const waiter of this.waiting.values()) waiter.reject(error);
    this.waiting.clear();
  }
}
