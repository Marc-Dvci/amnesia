import { EndClient } from './lib/end';

// Local build only: drives the worker from the console while the interface is written.
(globalThis as unknown as { EndClient: typeof EndClient }).EndClient = EndClient;
