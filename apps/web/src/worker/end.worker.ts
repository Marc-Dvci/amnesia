/// <reference lib="webworker" />
/** Worker entry: the SDK's proving libraries read a global Buffer as they load, so it is set first. */
import { Buffer } from 'buffer';

import type { EndReply, EndRequest } from '../lib/protocol';

const scope = self as unknown as DedicatedWorkerGlobalScope;
Object.assign(scope, { Buffer, global: scope });

const carry = import('./carry');

scope.onmessage = (event: MessageEvent<EndRequest>) => {
  carry.then(
    (module) => module.handle(event.data),
    (error: unknown) => scope.postMessage({ type: 'error', id: event.data.id, message: String(error) } satisfies EndReply),
  );
};
