import type { Hex } from 'viem';

/** A raw JSON-RPC log as the upstream returns it. */
export interface RawLog {
  address: Hex;
  topics: Hex[];
  data: Hex;
  blockNumber: Hex;
  transactionHash: Hex;
  logIndex: Hex;
}

/** An error a node answered with, in its own words. */
export class RpcRefusal extends Error {
  /** @param code - The JSON-RPC error code. */
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
    this.name = 'RpcRefusal';
  }
}

/** JSON-RPC client for the upstream node the gateway forwards to and indexes from. */
export class UpstreamRpc {
  private id = 1;

  /** @param url - Upstream endpoint. */
  constructor(
    readonly url: string,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  /**
   * Sends one call.
   *
   * @throws {RpcRefusal} When the upstream answers with an error.
   * @throws {Error} When it answers with something other than JSON.
   */
  async call<T>(method: string, params: unknown[]): Promise<T> {
    const response = await this.fetchFn(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: this.id++, method, params }),
    });
    const body = (await response.json()) as { result?: T; error?: { message: string; code?: number } };
    if (body.error) throw new RpcRefusal(body.error.message, body.error.code ?? -32000);
    return body.result as T;
  }

  /**
   * Forwards a client's JSON-RPC body as is.
   *
   * @returns The upstream's status and body text.
   */
  async forward(body: string): Promise<{ status: number; text: string }> {
    const response = await this.fetchFn(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    return { status: response.status, text: await response.text() };
  }

  async blockNumber(): Promise<bigint> {
    return BigInt(await this.call<Hex>('eth_blockNumber', []));
  }

  async blockTime(block: bigint): Promise<number> {
    const header = await this.call<{ timestamp: Hex } | null>('eth_getBlockByNumber', [`0x${block.toString(16)}`, false]);
    if (!header) throw new Error(`block ${block} not found`);
    return Number(BigInt(header.timestamp)) * 1000;
  }

  async logs(addresses: readonly Hex[], fromBlock: bigint, toBlock: bigint): Promise<RawLog[]> {
    return this.call<RawLog[]>('eth_getLogs', [{ address: addresses, fromBlock: `0x${fromBlock.toString(16)}`, toBlock: `0x${toBlock.toString(16)}` }]);
  }
}
