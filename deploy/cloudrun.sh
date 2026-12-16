#!/usr/bin/env bash
# Builds the gateway image and deploys it to Cloud Run: one instance at most, none when idle.
#
#   PROJECT=<gcp project> bash deploy/cloudrun.sh
#
# Reads the hot keys from the files named in .env (OPERATOR_KEY_FILE, RELAYER_KEY_FILE) the first time and
# keeps them in Secret Manager. The deployer key, which holds the admin roles, is never read here.
set -euo pipefail
cd "$(dirname "$0")/.."
: "${PROJECT:?set PROJECT to the Google Cloud project}"
REGION="${REGION:-europe-west1}"
SERVICE=amnesia-gateway
IMAGE="$REGION-docker.pkg.dev/$PROJECT/gateway/$SERVICE:$(git rev-parse --short HEAD)"
UPSTREAM_RPC="${UPSTREAM_RPC:-https://bsc-testnet-rpc.publicnode.com}"

gcloud services enable run.googleapis.com artifactregistry.googleapis.com secretmanager.googleapis.com --project="$PROJECT" --quiet
gcloud artifacts repositories describe gateway --location="$REGION" --project="$PROJECT" >/dev/null 2>&1 ||
  gcloud artifacts repositories create gateway --repository-format=docker --location="$REGION" --project="$PROJECT" --quiet

# secret <name> <command that prints the value>: creates it once, never prints it.
secret() {
  local name="$1"; shift
  gcloud secrets describe "$name" --project="$PROJECT" >/dev/null 2>&1 && return
  "$@" | gcloud secrets create "$name" --data-file=- --replication-policy=automatic --project="$PROJECT" --quiet
}
key_of() { node --env-file=.env -e 'const j=JSON.parse(require("fs").readFileSync(process.env[process.argv[1]],"utf8"));process.stdout.write((Array.isArray(j)?j[0]:j).private_key)' "$1"; }
random_key() { node -e 'process.stdout.write("0x"+require("crypto").randomBytes(32).toString("hex"))'; }
secret operator-key key_of OPERATOR_KEY_FILE
secret relayer-key key_of RELAYER_KEY_FILE
secret asp-key random_key
secret log-secret random_key

# The gateway runs as its own account, which can read these four secrets and nothing else.
SA="$SERVICE@$PROJECT.iam.gserviceaccount.com"
gcloud iam service-accounts describe "$SA" --project="$PROJECT" >/dev/null 2>&1 ||
  gcloud iam service-accounts create "$SERVICE" --project="$PROJECT" --display-name="Amnesia gateway" --quiet
for name in operator-key relayer-key asp-key log-secret; do
  gcloud secrets add-iam-policy-binding "$name" --project="$PROJECT" --member="serviceAccount:$SA" \
    --role=roles/secretmanager.secretAccessor --quiet >/dev/null
done

gcloud auth configure-docker "$REGION-docker.pkg.dev" --quiet
docker build -f deploy/Dockerfile -t "$IMAGE" .
docker push "$IMAGE"

ENV_FILE="$(mktemp)"
trap 'rm -f "$ENV_FILE"' EXIT
node -e '
const d = require("./deploy/deployments/bsc-testnet.json");
const env = { UPSTREAM_RPC: process.argv[1], DEPLOYMENT_JSON: JSON.stringify(d), FAUCET_DRIP_WEI: "100000000000000", FAUCET_DAILY_LIMIT: "40", APPROVAL_DELAY_SEC: "30" };
process.stdout.write(Object.entries(env).map(([k, v]) => `${k}: ${JSON.stringify(v)}`).join("\n") + "\n");
' "$UPSTREAM_RPC" > "$ENV_FILE"

gcloud run deploy "$SERVICE" --project="$PROJECT" --region="$REGION" --image="$IMAGE" \
  --service-account="$SA" --allow-unauthenticated \
  --min-instances=0 --max-instances=1 --concurrency=80 --cpu=1 --memory=1Gi --timeout=300 --cpu-boost --no-cpu-throttling \
  --env-vars-file="$ENV_FILE" \
  --set-secrets=POSTMAN_KEY=operator-key:latest,FAUCET_KEY=operator-key:latest,RELAYER_KEY=relayer-key:latest,ASP_PRIVATE_KEY=asp-key:latest,LOG_SECRET=log-secret:latest \
  --quiet
gcloud run services describe "$SERVICE" --project="$PROJECT" --region="$REGION" --format='value(status.url)'
