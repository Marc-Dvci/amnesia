import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';

import type { ChainIndexer, IndexerState } from './indexer.js';

/** Where the indexer keeps its saved state between instances. */
export interface CheckpointStore {
  /** @returns The saved state, or undefined when nothing was saved yet. */
  load(): Promise<IndexerState | undefined>;
  save(state: IndexerState): Promise<void>;
}

/** A checkpoint in a local file, written atomically. */
export function fileCheckpoint(path: string): CheckpointStore {
  return {
    load: () => Promise.resolve(existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as IndexerState) : undefined),
    save: (state) => {
      writeFileSync(`${path}.tmp`, JSON.stringify(state));
      renameSync(`${path}.tmp`, path);
      return Promise.resolve();
    },
  };
}

const METADATA_TOKEN = 'http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token';

/**
 * A checkpoint in a Cloud Storage object, read and written with the service account the gateway runs as.
 *
 * @param url - `gs://bucket/object`.
 */
export function gcsCheckpoint(url: string, fetchFn: typeof fetch = fetch): CheckpointStore {
  const match = /^gs:\/\/([^/]+)\/(.+)$/.exec(url);
  if (!match) throw new Error(`not a gs:// object URL: ${url}`);
  const [, bucket, object] = match as unknown as [string, string, string];
  const token = async (): Promise<string> => {
    const response = await fetchFn(METADATA_TOKEN, { headers: { 'Metadata-Flavor': 'Google' } });
    if (!response.ok) throw new Error(`metadata token: HTTP ${response.status}`);
    return ((await response.json()) as { access_token: string }).access_token;
  };
  const name = encodeURIComponent(object);
  return {
    async load() {
      const response = await fetchFn(`https://storage.googleapis.com/storage/v1/b/${bucket}/o/${name}?alt=media`, {
        headers: { authorization: `Bearer ${await token()}` },
      });
      if (response.status === 404) return undefined;
      if (!response.ok) throw new Error(`checkpoint read: HTTP ${response.status}`);
      return (await response.json()) as IndexerState;
    },
    async save(state) {
      const response = await fetchFn(`https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media&name=${name}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${await token()}`, 'content-type': 'application/json' },
        body: JSON.stringify(state),
      });
      if (!response.ok) throw new Error(`checkpoint write: HTTP ${response.status}`);
    },
  };
}

/** The store a `INDEX_CHECKPOINT` value names: `gs://bucket/object` or a file path. */
export function checkpointStore(location: string): CheckpointStore {
  return location.startsWith('gs://') ? gcsCheckpoint(location) : fileCheckpoint(location);
}

/** Options for {@link Checkpointer}. */
export interface CheckpointerOptions {
  /** Save when the index has moved this many blocks since the last save, even with no new logs. */
  everyBlocks: bigint;
}

/**
 * Saves the indexer's state when it has new logs or has moved far enough, so the next instance resumes
 * where this one stopped instead of reading the chain from the deployment block.
 */
export class Checkpointer {
  private savedThrough = -1n;
  private savedLogs = -1;
  private saving: Promise<void> | undefined;

  constructor(
    private readonly indexer: ChainIndexer,
    private readonly store: CheckpointStore,
    private readonly options: CheckpointerOptions = { everyBlocks: 400n },
  ) {}

  /**
   * Loads the saved state into the indexer.
   *
   * @returns True when a state was found and replayed.
   */
  async restore(): Promise<boolean> {
    const state = await this.store.load();
    if (!state) return false;
    await this.indexer.importState(state);
    this.savedThrough = this.indexer.indexedThrough;
    this.savedLogs = this.indexer.logCount;
    return true;
  }

  /** True when a save would hold something the last one did not. */
  due(): boolean {
    return this.indexer.logCount !== this.savedLogs || this.indexer.indexedThrough - this.savedThrough >= this.options.everyBlocks;
  }

  /**
   * Saves when {@link due}, or always with `force`. Concurrent callers share one write.
   *
   * @returns True when a write happened.
   */
  async save(force = false): Promise<boolean> {
    if (this.saving) {
      await this.saving;
      return false;
    }
    if (!force && !this.due()) return false;
    const state = this.indexer.exportState();
    this.saving = this.store.save(state).finally(() => {
      this.saving = undefined;
    });
    await this.saving;
    this.savedThrough = BigInt(state.indexedThrough);
    this.savedLogs = state.logs.length;
    return true;
  }
}
