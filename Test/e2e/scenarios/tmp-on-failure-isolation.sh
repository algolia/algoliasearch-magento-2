#!/usr/bin/env bash
# shellcheck disable=SC1091,SC2153
#
# Scenario 1: with USE_TMP_INDEX enabled, one store's failed job must not suppress another
# store's moveIndex when both are drained as spawned workers under the orchestrator.
#
# Store A gets a job that fails inside Job::execute() (unknown handler, so no network access).
# Store B gets a moveIndex job for a marker that was saved to its products tmp index. The
# orchestrator runs both stores in parallel workers; A must fail loudly while B promotes the
# marker into its production index.
#
# See ../README.md for the environment contract and invariants.

set -euo pipefail

SCENARIO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/common.sh
source "${SCENARIO_DIR}/../lib/common.sh"

e2e_init "tmp-on-failure-isolation"

A_JOB_ID=''
B_JOB_ID=''
B_TMP_INDEX=''
B_PROD_INDEX=''
B_MARKER=''
B_INDICES_CREATED=''

scenario_cleanup() {
    e2e_cleanup_jobs

    if [ -n "${B_INDICES_CREATED}" ]; then
        e2e_cleanup_store_indices "${STORE_B_ID}" products
    fi
}

e2e_config_require "${E2E_QUEUE_ACTIVE_PATH}" 1
e2e_config_require "${E2E_USE_TMP_INDEX_PATH}" 1

e2e_step "create a marker in store B's products tmp index"
B_CREATE_OUTPUT=$(e2e_marker create --store="${STORE_B_ID}" --entity=products --tmp=1 --reset)
B_INDICES_CREATED=1
e2e_print_indented "${B_CREATE_OUTPUT}"
B_TMP_INDEX=$(e2e_kv INDEX "${B_CREATE_OUTPUT}")
B_MARKER=$(e2e_kv MARKER "${B_CREATE_OUTPUT}")
B_PROD_INDEX=$(e2e_marker index-name --store="${STORE_B_ID}" --entity=products --tmp=0)
e2e_info "store B tmp index: ${B_TMP_INDEX}"
e2e_info "store B production index: ${B_PROD_INDEX}"
e2e_info "marker: ${B_MARKER}"

e2e_step "seed store A's failing job (lower job id) and store B's moveIndex job"
A_SEED_OUTPUT=$(e2e_fixtures seed-failing-job --store="${STORE_A_ID}")
A_JOB_ID=$(e2e_kv JOB_ID "${A_SEED_OUTPUT}")
e2e_register_job "${A_JOB_ID}"

B_SEED_OUTPUT=$(e2e_fixtures seed-move-index \
    --store="${STORE_B_ID}" \
    --tmp-index="${B_TMP_INDEX}" \
    --index="${B_PROD_INDEX}")
B_JOB_ID=$(e2e_kv JOB_ID "${B_SEED_OUTPUT}")
e2e_register_job "${B_JOB_ID}"

e2e_info "store A job: ${A_JOB_ID}"
e2e_info "store B job: ${B_JOB_ID}"

E2E_BEFORE_LOG_ID=$(e2e_fixtures max-log-id)

e2e_step "run the orchestrator with one worker per store"
e2e_run_magento algolia:queue:process --max-processes=2
ORCHESTRATOR_CODE=${E2E_LAST_CODE}
ORCHESTRATOR_OUTPUT=${E2E_LAST_OUTPUT}

e2e_step "orchestrator verdict"
e2e_check equals "${ORCHESTRATOR_CODE}" 1 "orchestrator exits non-zero when a store fails"
e2e_check matches "${ORCHESTRATOR_OUTPUT}" \
    "Processing the indexing queue in parallel" \
    "orchestrator spawned parallel worker processes"
e2e_check matches "${ORCHESTRATOR_OUTPUT}" \
    "Store ${STORE_A_ID}( \\([^)]*\\))?: failed \\(exit code 1\\)" \
    "summary reports store A failed"
e2e_check matches "${ORCHESTRATOR_OUTPUT}" \
    "Store ${STORE_B_ID}( \\([^)]*\\))?: completed" \
    "summary reports store B completed"

e2e_step "store A failure bookkeeping"
e2e_run e2e_fixtures get --job-id="${A_JOB_ID}" --field=retries
e2e_check equals "${E2E_LAST_OUTPUT}" 1 "store A job recorded exactly one retry"
e2e_run e2e_fixtures get --job-id="${A_JOB_ID}" --field=pid
e2e_check null "${E2E_LAST_OUTPUT}" "store A job is still pending (pid NULL)"
e2e_run e2e_fixtures get --job-id="${A_JOB_ID}" --field=error_log
e2e_check contains "${E2E_LAST_OUTPUT}" "Unauthorized job handler" \
    "store A error_log records the failure"

e2e_step "store B job drained"
e2e_run e2e_fixtures count --store="${STORE_B_ID}"
e2e_check equals "${E2E_LAST_OUTPUT}" 0 "store B queue is empty"

e2e_step "store B marker promoted into the production index"
e2e_run e2e_marker verify --store="${STORE_B_ID}" --marker="${B_MARKER}" --timeout=30
e2e_check equals "${E2E_LAST_CODE}" 0 "store B production index contains the marker"

e2e_step "store A's production index was not touched"
e2e_run e2e_marker verify-absent --store="${STORE_A_ID}" --entity=products --tmp=0 \
    --marker="${B_MARKER}"
e2e_check equals "${E2E_LAST_CODE}" 0 "store A production index does not contain the marker"

e2e_step "run id correlation across worker log rows"
e2e_run e2e_fixtures logs --after-id="${E2E_BEFORE_LOG_ID}" \
    --store="${STORE_A_ID},${STORE_B_ID}" --field=run_id
LOG_RUN_IDS=${E2E_LAST_OUTPUT}
LOG_ROW_COUNT=$(printf '%s\n' "${LOG_RUN_IDS}" | grep -c . || true)
UNIQUE_RUN_ID_COUNT=$(printf '%s\n' "${LOG_RUN_IDS}" | sort -u | grep -c . || true)
RUN_ID=$(printf '%s\n' "${LOG_RUN_IDS}" | sort -u | head -n 1)

e2e_check ge "${LOG_ROW_COUNT}" 2 "both stores wrote a queue log row"
e2e_check equals "${UNIQUE_RUN_ID_COUNT}" 1 "queue log rows share a single run id"
e2e_check not-equals "${RUN_ID}" "NULL" "run id is populated for the orchestrated run"
