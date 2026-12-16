# The gateway and the 0xbow relayer behind it, in one image.
#
# Build from the repository root:  docker build -f deploy/Dockerfile -t amnesia-gateway .
#
# The relayer is built from 0xbow's public monorepo at a pinned commit, the way their own
# Dockerfile.staging does it, with one patch: a fixed BNB price for chain 97 (deploy/relayer-chain97.patch).

FROM node:22-slim AS relayer
ARG PP_COMMIT=61fac03acd1fc306164ddc234f7fac4147d04493
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@10.27.0
WORKDIR /pp
RUN git init -q . \
 && git remote add origin https://github.com/0xbow-io/privacy-pools-v2-monorepo.git \
 && git config core.sparseCheckout true \
 && printf '%s\n' '/*' '!/packages/' '!/apps/' '!/audits/' '!/docs/' \
      '/packages/relayer/relayer/' '/packages/relayer/dust-rescue-prover/' \
      '/packages/core-sdk/' '/packages/evm-sdk/' '/packages/stellar-sdk/' \
      '/packages/circuits/package.json' '/packages/contracts/package.json' > .git/info/sparse-checkout \
 && git fetch -q --depth 1 --filter=blob:none origin "$PP_COMMIT" \
 && git checkout -q FETCH_HEAD
COPY deploy/relayer-chain97.patch /tmp/chain97.patch
RUN git apply /tmp/chain97.patch
RUN pnpm install --frozen-lockfile --filter @privacy-pools-v2/relayer... --ignore-scripts
RUN pnpm --filter @privacy-pools-v2/core-sdk build \
 && pnpm --filter @privacy-pools-v2/evm-sdk build \
 && pnpm --filter @privacy-pools-v2/stellar-sdk build \
 && pnpm --filter @privacy-pools-v2/dust-rescue-prover build \
 && pnpm --filter @privacy-pools-v2/relayer build
# Runtime files only: built output, package manifests and the pnpm store links that resolve them.
RUN mkdir -p /out/packages/relayer \
 && cp -a package.json pnpm-workspace.yaml node_modules /out/ \
 && for p in core-sdk evm-sdk stellar-sdk relayer/dust-rescue-prover relayer/relayer; do \
      mkdir -p /out/packages/$p && cp -a packages/$p/package.json packages/$p/dist packages/$p/node_modules /out/packages/$p/; \
    done

FROM node:22-slim AS gateway
RUN npm install -g pnpm@10.27.0
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/linker packages/linker
COPY services/gateway services/gateway
RUN pnpm install --frozen-lockfile --filter @amnesia/gateway... --ignore-scripts \
 && pnpm --filter @amnesia/linker build \
 && pnpm --filter @amnesia/gateway build \
 && pnpm --filter @amnesia/gateway deploy --prod --legacy /gateway

FROM node:22-slim
ENV NODE_ENV=production LOG_LEVEL=error \
    RELAYER_COMMAND="node /relayer/packages/relayer/relayer/dist/main.js"
COPY --from=relayer /out /relayer
COPY --from=gateway /gateway /gateway
USER node
WORKDIR /gateway
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "dist/main.js"]
