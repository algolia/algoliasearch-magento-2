#!/usr/bin/env bash
# shellcheck disable=SC1091,SC2153
#
# Scenario 2: with USE_TMP_INDEX disabled there is no moveIndex step to suppress. A failing
# store must still fail loudly and keep its row for retry, the healthy store must drain, and
# no moveIndex job may appear anywhere in the queue.
#
# See ../README.md for the environment contract and invariants.

set -euo pipefail

SCENARIO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/common.sh
source "${SCENARIO_DIR}/../lib/common.sh"

e2e_init "tmp-off-failure-isolation"

A_JOB_ID=''

scenario_cleanup() {
    e2e_cleanup_jobs
}

NO_MOVE_INDEX_CLASS='Algolia\AlgoliaSearch\Model\IndexMover'
NO_MOVE_INDEX_METHOD='moveIndexWithSetSettings'

e2e_config_require "${E2E_QUEUE_ACTIVE_PATH}" 1
e2e_config_require "${E2E_USE_TMP_INDEX_PATH}" 0

e2e_step "confirm no moveIndex job is pending before seeding"
e2e_run e2e_fixtures count --class="${NO_MOVE_INDEX_CLASS}" --method="${NO_MOVE_INDEX_METHOD}"
e2e_check equals "${E2E_LAST_OUTPUT}" 0 "no moveIndex job exists before the run"

e2e_step "seed store A's failing job and store B's configuration job"
A_SEED_OUTPUT=$(e2e_fixtures seed-failing-job --store="${STORE_A_ID}")
A_JOB_ID=$(e2e_kv JOB_ID "${A_SEED_OUTPUT}")
e2e_register_job "${A_JOB_ID}"

B_SEED_OUTPUT=$(e2e_fixtures seed-config-job --store="${STORE_B_ID}")
B_JOB_ID=$(e2e_kv JOB_ID "${B_SEED_OUTPUT}")
e2e_register_job "${B_JOB_ID}"

e2e_info "store A job: ${A_JOB_ID}"
e2e_info "store B job: ${B_JOB_ID}"

e2e_step "run 1: orchestrator with one worker per store"
e2e_run_magento algolia:queue:process --max-processes=2
RUN1_CODE=${E2E_LAST_CODE}
RUN1_OUTPUT=${E2E_LAST_OUTPUT}

e2e_step "run 1 verdict"
e2e_check equals "${RUN1_CODE}" 1 "orchestrator exits non-zero when a store fails"
e2e_check matches "${RUN1_OUTPUT}" \
    "Processing the indexing queue in parallel" \
    "orchestrator spawned parallel worker processes"
e2e_check matches "${RUN1_OUTPUT}" \
    "Store ${STORE_A_ID}( \\([^)]*\\))?: failed \\(exit code 1\\)" \
    "summary reports store A failed"
e2e_check matches "${RUN1_OUTPUT}" \
    "Store ${STORE_B_ID}( \\([^)]*\\))?: completed" \
    "summary reports store B completed"

e2e_step "run 1 state"
e2e_run e2e_fixtures get --job-id="${A_JOB_ID}" --field=retries
e2e_check equals "${E2E_LAST_OUTPUT}" 1 "store A job recorded exactly one retry"
e2e_run e2e_fixtures get --job-id="${A_JOB_ID}" --field=pid
e2e_check null "${E2E_LAST_OUTPUT}" "store A job is still pending (pid NULL)"
e2e_run e2e_fixtures get --job-id="${A_JOB_ID}" --field=error_log
e2e_check contains "${E2E_LAST_OUTPUT}" "Unauthorized job handler" \
    "store A error_log records the failure"
e2e_run e2e_fixtures count --store="${STORE_B_ID}"
e2e_check equals "${E2E_LAST_OUTPUT}" 0 "store B queue is empty"
e2e_run e2e_fixtures count --class="${NO_MOVE_INDEX_CLASS}" --method="${NO_MOVE_INDEX_METHOD}"
e2e_check equals "${E2E_LAST_OUTPUT}" 0 "no moveIndex job was enqueued during the run"

e2e_step "run 2: retry integrity for store A"
e2e_run_magento algolia:queue:process --max-processes=2
RUN2_CODE=${E2E_LAST_CODE}
RUN2_OUTPUT=${E2E_LAST_OUTPUT}

e2e_check equals "${RUN2_CODE}" 1 "second run still exits non-zero"
e2e_check matches "${RUN2_OUTPUT}" \
    "Store ${STORE_A_ID}( \\([^)]*\\))?: failed \\(exit code 1\\)" \
    "second run summary reports store A failed again"
e2e_run e2e_fixtures get --job-id="${A_JOB_ID}" --field=retries
e2e_check equals "${E2E_LAST_OUTPUT}" 2 "store A job retries increment to two"
e2e_run e2e_fixtures count --class="${NO_MOVE_INDEX_CLASS}" --method="${NO_MOVE_INDEX_METHOD}"
e2e_check equals "${E2E_LAST_OUTPUT}" 0 "still no moveIndex job exists"
