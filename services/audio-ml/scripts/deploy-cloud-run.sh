#!/usr/bin/env bash
# Deploy the audio-ml service to Cloud Run with IAM-only access.
#
#   PROJECT_ID=my-project INVOKER_SA=worker@my-project.iam.gserviceaccount.com \
#     services/audio-ml/scripts/deploy-cloud-run.sh
#
# Needs only the gcloud CLI (Cloud Build builds the Dockerfile remotely; no local Docker).
# INVOKER_SA is the service account whose key the Worker holds (AUDIO_ML_SERVICE_ACCOUNT_JSON,
# or the Translation account if you reuse it). It receives roles/run.invoker on this service only.
# BUILD_SA (optional) is a dedicated Cloud Build account holding only roles/run.builder; new
# projects' default build account lacks the permissions a source deploy needs.
set -euo pipefail

: "${PROJECT_ID:?set PROJECT_ID}"
: "${INVOKER_SA:?set INVOKER_SA (service-account email the Worker authenticates as)}"
REGION="${REGION:-us-central1}"
SERVICE="${SERVICE:-withyou-audio-ml}"
SOURCE_DIR="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_ARGS=()
if [[ -n "${BUILD_SA:-}" ]]; then
  BUILD_ARGS=(--build-service-account "projects/${PROJECT_ID}/serviceAccounts/${BUILD_SA}")
fi

gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  --project "$PROJECT_ID"

gcloud run deploy "$SERVICE" \
  --project "$PROJECT_ID" \
  --region "$REGION" \
  --source "$SOURCE_DIR" ${BUILD_ARGS[@]+"${BUILD_ARGS[@]}"} \
  --no-allow-unauthenticated \
  --ingress all \
  --cpu 2 --memory 4Gi --cpu-boost \
  --concurrency 2 --min-instances 0 --max-instances 3 \
  --timeout 120 \
  --set-env-vars "CONSENT_TRANSCRIPT_THRESHOLD=${CONSENT_TRANSCRIPT_THRESHOLD:-0.80},CONSENT_SPEAKER_THRESHOLD=${CONSENT_SPEAKER_THRESHOLD:-0.446}"

gcloud run services add-iam-policy-binding "$SERVICE" \
  --project "$PROJECT_ID" --region "$REGION" \
  --member "serviceAccount:${INVOKER_SA}" --role roles/run.invoker

URL="$(gcloud run services describe "$SERVICE" --project "$PROJECT_ID" --region "$REGION" --format 'value(status.url)')"
echo
echo "Deployed: $URL"
echo "Unauthenticated requests must fail (expect 403):"
curl -s -o /dev/null -w '%{http_code}\n' "$URL/v1/health" || true
echo
echo "Next: set the Worker configuration"
echo "  WITHYOU_AUDIO_ML_URL=$URL  (wrangler var or secret)"
echo "  AUDIO_ML_SERVICE_ACCOUNT_JSON=<key JSON for $INVOKER_SA>  (wrangler secret, optional if reusing the Translation key)"
