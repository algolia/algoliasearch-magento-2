#!/usr/bin/env bash
# shellcheck disable=SC1091,SC2153
#
# Scenario 4: a worker that hits a row lock held past innodb_lock_wait_timeout must fail
# loudly with the lock wait timeout, leave the row untouched (the claim transaction rolls
# back before any retry or pid is recorded), and let a later run process it once the lock is
# released.
#
# A marker is saved to store A's products tmp index and a moveIndex job is seeded. The row is
# locked for lock time + 10s, so the worker times out first. The hold duration is read from
# the database rather than assumed.
#
# This scenario promotes a throwaway tmp index over store A's production products index and
# deletes both in cleanup. It runs for roughly innodb_lock_wait_timeout seconds. Run it on a
# disposable instance only.
#
# See ../README.md for the environment contract and invariants.

set -euo pipefail

SCENARIO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=../lib/common.sh
source "${SCENARIO_DIR}/../lib/common.sh"

e2e_init "db-lock-timeout"

A_JOB_ID=''
A_MARKER=''
A_INDICES_CREATED=''
HOLD_PID=''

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

LOCK_TIMEOUT=$(e2e_fixtures lock-timeout)
HOLD_SECONDS=$((LOCK_TIMEOUT + 10))
e2e_info "innodb_lock_wait_timeout=${LOCK_TIMEOUT}s, holding the row lock for ${HOLD_SECONDS}s"

e2e_step "hold the job row lock past the lock wait timeout"
e2e_start_background "${PHP_BIN}" "${E2E_LIB_DIR}/hold_lock.php" \
    --job-id="${A_JOB_ID}" --seconds="${HOLD_SECONDS}"
HOLD_PID=${E2E_LAST_BG_PID}
HOLD_LOG=${E2E_LAST_BG_LOG}

if ! e2e_wait_for_line "${HOLD_LOG}" "LOCKED" 20; then
    e2e_fail "the row lock was never acquired"
fi

e2e_step "run the worker while the row lock is held"
WORKER_START_SECONDS=${SECONDS}
e2e_run_magento algolia:queue:process "${STORE_A_ID}"
WORKER_CODE=${E2E_LAST_CODE}
WORKER_OUTPUT=${E2E_LAST_OUTPUT}
WORKER_DURATION=$((SECONDS - WORKER_START_SECONDS))

e2e_check equals "${WORKER_CODE}" 1 "worker exits 1 on a lock wait timeout"
e2e_check contains "${WORKER_OUTPUT}" "Lock wait timeout exceeded" \
    "worker output names the lock wait timeout"
e2e_check ge "${WORKER_DURATION}" "$((LOCK_TIMEOUT - 5))" \
    "worker waited for the lock (duration ${WORKER_DURATION}s, timeout ${LOCK_TIMEOUT}s)"

e2e_step "row is untouched by the failed claim"
e2e_run e2e_fixtures get --job-id="${A_JOB_ID}" --field=pid
e2e_check null "${E2E_LAST_OUTPUT}" "job has no pid after the timeout"
e2e_run e2e_fixtures get --job-id="${A_JOB_ID}" --field=retries
e2e_check equals "${E2E_LAST_OUTPUT}" 0 "job retries were not incremented"
e2e_run e2e_fixtures get --job-id="${A_JOB_ID}" --field=error_log
e2e_check empty "${E2E_LAST_OUTPUT}" "job error_log is empty (failure was in the claim transaction)"

e2e_step "wait for the lock holder to release"
e2e_wait_background "${HOLD_PID}"
HOLD_PID=''
e2e_check equals "${E2E_WAIT_CODE}" 0 "lock holder exited cleanly"

e2e_step "second run processes the preserved job"
e2e_run_magento algolia:queue:process "${STORE_A_ID}"
WORKER2_CODE=${E2E_LAST_CODE}

e2e_check equals "${WORKER2_CODE}" 0 "worker exits 0 after the lock is released"
e2e_run e2e_fixtures count --job-id="${A_JOB_ID}"
e2e_check equals "${E2E_LAST_OUTPUT}" 0 "job row is deleted after successful processing"

e2e_run e2e_marker verify --store="${STORE_A_ID}" --marker="${A_MARKER}" --timeout=30
e2e_check equals "${E2E_LAST_CODE}" 0 "store A production index contains the marker"
