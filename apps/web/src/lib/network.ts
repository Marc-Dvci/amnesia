import { parseDeployment, type PoolDeployment, type ServiceEndpoints } from '@amnesia/wallet/deployment';

import testnet from '../../../../deploy/deployments/bsc-testnet.json';
import services from '../../../../deploy/deployments/bsc-testnet.services.json';

/** The public deployment this build talks to. */
export const DEPLOYMENT: PoolDeployment = parseDeployment(testnet);
export const SERVICES = services as ServiceEndpoints;
