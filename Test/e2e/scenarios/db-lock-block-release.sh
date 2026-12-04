#!/usr/bin/env bash
# shellcheck disable=SC1091,SC2153
#
# Scenario 3: a worker that hits a row locked by another session waits for the release and
# then processes the job successfully (short hold, well below innodb_lock_wait_timeout).
#
# A marker is saved to store A's products tmp index, then a moveIndex job is seeded and its
# row is locked with SELECT ... FOR UPDATE from a second session. The worker must stay blocked
# (pid NULL, still running) while the lock is held, finish only after the release, promote the
# marker and exit 0.
#
# This scenario promotes a throwaway tmp index over store A's production products index and
# deletes both in cleanup. Run it on a disposable instance only.
#
# See ../README.md for the environment contract and invariants.

set -euo pipefail

SCENARIO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/common.sh
source "${SCENARIO_DIR}/../lib/common.sh"

e2e_init "db-lock-block-release"

A_JOB_ID=''
A_MARKER=''
A_INDICES_CREATED=''
WORKER_PID=''
HOLD_PID=''
HOLD_SECONDS="${E2E_LOCK_HOLD_SECONDS:-10}"

scenario_cleanup() {
    e2e_cleanup_jobs

    if [ -n "${A_INDICES_CREATED}" ]; then
        e2e_cleanup_store_indices "${STORE_A_ID}" products
    fi
}

e2e_config_require "${E2E_QUEUE_ACTIVE_PATH}" 1

e2e_step "create a marker in store A's products tmp index"
A_CREATE_OUTPUT=$(e2e_marker create --store="${STORE_A_ID}" --entity=products --tmp=1 --reset)
A_INDICES_CREATED=1
e2e_print_indented "${A_CREATE_OUTPUT}"
A_TMP_INDEX=$(e2e_kv INDEX "${A_CREATE_OUTPUT}")
A_MARKER=$(e2e_kv MARKER "${A_CREATE_OUTPUT}")
A_PROD_INDEX=$(e2e_marker index-name --store="${STORE_A_ID}" --entity=products --tmp=0)
e2e_info "store A tmp index: ${A_TMP_INDEX}"
e2e_info "store A production index: ${A_PROD_INDEX}"
e2e_info "marker: ${A_MARKER}"

e2e_step "seed store A's moveIndex job"
A_SEED_OUTPUT=$(e2e_fixtures seed-move-index \
    --store="${STORE_A_ID}" \
    --tmp-index="${A_TMP_INDEX}" \
    --index="${A_PROD_INDEX}")
A_JOB_ID=$(e2e_kv JOB_ID "${A_SEED_OUTPUT}")
e2e_register_job "${A_JOB_ID}"
e2e_info "store A job: ${A_JOB_ID}"

e2e_step "hold the job row lock for ${HOLD_SECONDS}s from a second session"
e2e_start_background "${PHP_BIN}" "${E2E_LIB_DIR}/hold_lock.php" \
    --job-id="${A_JOB_ID}" --seconds="${HOLD_SECONDS}"
HOLD_PID=${E2E_LAST_BG_PID}
HOLD_LOG=${E2E_LAST_BG_LOG}

if ! e2e_wait_for_line "${HOLD_LOG}" "LOCKED" 20; then
    e2e_fail "the row lock was never acquired"
fi

e2e_info "row lock held; starting the worker"
WORKER_START_SECONDS=${SECONDS}
e2e_start_magento_background algolia:queue:process "${STORE_A_ID}"
WORKER_PID=${E2E_LAST_BG_PID}
WORKER_LOG=${E2E_LAST_BG_LOG}

sleep 2

e2e_step "worker state while the lock is held"
WORKER_RUNNING=false
if e2e_pid_running "${WORKER_PID}"; then
    WORKER_RUNNING=true
fi
e2e_check true "${WORKER_RUNNING}" "worker is still running while the row lock is held"

LOCK_RELEASED=false
if grep -q -F "RELEASED" "${HOLD_LOG}"; then
    LOCK_RELEASED=true
fi
e2e_check false "${LOCK_RELEASED}" "the row lock is still held by the second session"

e2e_run e2e_fixtures get --job-id="${A_JOB_ID}" --field=pid
if [ "${E2E_LAST_CODE}" -eq 0 ]; then
    e2e_check null "${E2E_LAST_OUTPUT}" "job is not claimed while its row lock is held"
else
    e2e_check equals "job-row-missing" "job-row-present" \
        "seeded job row exists while its row lock is held"
fi

e2e_step "wait for the worker to finish"
e2e_wait_background "${WORKER_PID}"
WORKER_CODE=${E2E_WAIT_CODE}
WORKER_DURATION=$((SECONDS - WORKER_START_SECONDS))
e2e_print_bg_log "${WORKER_LOG}"

e2e_check equals "${WORKER_CODE}" 0 "worker exits 0 after the lock is released"
e2e_check ge "${WORKER_DURATION}" "$((HOLD_SECONDS - 1))" \
    "worker waited for the lock (duration ${WORKER_DURATION}s, hold ${HOLD_SECONDS}s)"
e2e_check contains "$(cat "${WORKER_LOG}" 2>/dev/null || true)" "1 jobs processed" \
    "worker processed the moveIndex job"

e2e_step "wait for the lock holder to finish"
e2e_wait_background "${HOLD_PID}"
HOLD_PID=''
e2e_check equals "${E2E_WAIT_CODE}" 0 "lock holder exited cleanly"

e2e_step "job processed and marker promoted"
e2e_run e2e_fixtures count --job-id="${A_JOB_ID}"
e2e_check equals "${E2E_LAST_OUTPUT}" 0 "job row is deleted after successful processing"

e2e_run e2e_marker verify --store="${STORE_A_ID}" --marker="${A_MARKER}" --timeout=30
e2e_check equals "${E2E_LAST_CODE}" 0 "store A production index contains the marker"
