/** The test agent the page registers: a supplier, in the words its record carries on the chain. */
export const TEST_AGENT = { name: 'Test print shop', description: 'A test supplier for Amnesia, paid at one-time addresses.' } as const;

/**
 * A test agent registered once, for a visitor who would rather not wait for one of their own, or when the gas sponsor
 * is not paying. `harness/src/agent.ts` registered it.
 */
export const STANDING_AGENT_ID = '3632';
