#!/usr/bin/env bash
#
# Shared preamble for the shipped e2e scenarios.
#
# Resolves the environment contract (MAGENTO_ROOT, PHP_BIN, STORE_A_ID, STORE_B_ID), wraps
# the PHP helpers and bin/magento, captures config values so a trap can restore them, records
# seeded job IDs for cleanup, starts and waits on background processes, and accumulates
# assertion failures so one scenario reports every failed check before exiting.
#
# Every scenario sources this file, calls e2e_init, defines an optional scenario_cleanup
# function, and ends normally. The EXIT trap runs scenario_cleanup, restores config, kills
# leftover background processes and prints a RESULT line. A scenario exits non-zero when at
# least one assertion failed or an unexpected command error aborted it.
#
# Environment contract (also documented in ../README.md):
#   MAGENTO_ROOT  Magento root; defaults to the current directory when it holds bin/magento
#   PHP_BIN       PHP binary used for bin/magento and the helpers; defaults to "php"
#   STORE_A_ID    Valid, Algolia-enabled store view used for the failing / locked store
#   STORE_B_ID    Valid, Algolia-enabled store view used as the healthy peer
#   E2E_KEEP_WORKDIR=1        Keep the temporary directory holding background logs
#   E2E_LOCK_HOLD_SECONDS=<n> Override the row-lock hold duration in db-lock-block-release

set -euo pipefail

E2E_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Consumed by the sourcing scenarios
# shellcheck disable=SC2034
E2E_QUEUE_ACTIVE_PATH='algoliasearch_queue/queue/active'
# shellcheck disable=SC2034
E2E_USE_TMP_INDEX_PATH='algoliasearch_queue/queue/use_tmp_index'

if [ -z "${MAGENTO_ROOT:-}" ]; then
    if [ -f "${PWD}/bin/magento" ]; then
        MAGENTO_ROOT="${PWD}"
    else
        printf 'ERROR: MAGENTO_ROOT is not set and %s/bin/magento does not exist.\n' "${PWD}" >&2
        exit 1
    fi
fi

MAGENTO_ROOT="$(cd "${MAGENTO_ROOT}" && pwd)"
PHP_BIN="${PHP_BIN:-php}"
export MAGENTO_ROOT
export PHP_BIN

e2e_info() {
    printf '[e2e] %s\n' "$*"
}

e2e_step() {
    printf '\n[e2e] === %s ===\n' "$*"
}

e2e_warn() {
    printf '[e2e] WARNING: %s\n' "$*" >&2
}

e2e_fail() {
    printf '[e2e] ERROR: %s\n' "$*" >&2
    E2E_FAILURES=$((E2E_FAILURES + 1))
    exit 1
}

e2e_php() {
    local helper=$1
    shift

    "${PHP_BIN}" "${E2E_LIB_DIR}/${helper}" "$@"
}

e2e_fixtures() {
    e2e_php queue_fixtures.php "$@"
}

e2e_marker() {
    e2e_php index_marker.php "$@"
}

e2e_assert() {
    e2e_php assert.php "$@"
}

e2e_magento() {
    ( cd "${MAGENTO_ROOT}" && "${PHP_BIN}" bin/magento "$@" )
}

e2e_print_indented() {
    [ -n "$1" ] || return 0
    printf '%s\n' "$1" | sed 's/^/    | /'
}

# Runs a command, captures merged stdout/stderr in E2E_LAST_OUTPUT and the exit code in
# E2E_LAST_CODE, and echoes the command plus its output into the scenario log.
e2e_run() {
    e2e_info "run: $*"

    set +e
    E2E_LAST_OUTPUT=$("$@" 2>&1)
    E2E_LAST_CODE=$?
    set -e

    e2e_print_indented "${E2E_LAST_OUTPUT}"
    e2e_info "exit code: ${E2E_LAST_CODE}"
}

e2e_run_magento() {
    e2e_run e2e_magento "$@"
}

# Runs one assertion through lib/assert.php and records its result. assert.php itself prints
# the PASS/FAIL line, so failures are visible in order without aborting the scenario.
e2e_check() {
    E2E_CHECKS=$((E2E_CHECKS + 1))

    if ! e2e_assert "$@"; then
        E2E_FAILURES=$((E2E_FAILURES + 1))
    fi
}

# Extracts KEY=value from multi-line helper output.
e2e_kv() {
    printf '%s\n' "$2" | sed -n "s/^$1=//p" | head -n 1
}

e2e_require_env() {
    local name

    for name in "$@"; do
        if [ -z "${!name:-}" ]; then
            e2e_fail "environment variable ${name} is required"
        fi
    done
}

e2e_config_clear_cache() {
    if ! e2e_magento cache:clean config >/dev/null 2>&1; then
        e2e_warn "bin/magento cache:clean config failed"
    fi
}

e2e_config_path_registered() {
    local i

    for ((i = 0; i < ${#E2E_CONFIG_PATHS[@]}; i++)); do
        if [ "${E2E_CONFIG_PATHS[$i]}" = "$1" ]; then
            return 0
        fi
    done

    return 1
}

# Sets a default-scope config value only when it differs, recording the previous state so
# e2e_restore_config can put it back. Reads through PDO: bin/magento config:show exits
# non-zero for unset paths, which cannot distinguish "unset" from "failed".
e2e_config_require() {
    local path=$1
    local value=$2
    local current=''
    local existed=1
    local rc

    set +e
    current=$(e2e_fixtures config-get --path="${path}")
    rc=$?
    set -e

    if [ "${rc}" -ne 0 ]; then
        existed=0
        current=''
    fi

    if [ "${existed}" = "1" ] && [ "${current}" = "${value}" ]; then
        e2e_info "config ${path} is already ${value}"
        return 0
    fi

    if ! e2e_config_path_registered "${path}"; then
        E2E_CONFIG_PATHS[${#E2E_CONFIG_PATHS[@]}]="${path}"
        E2E_CONFIG_VALUES[${#E2E_CONFIG_VALUES[@]}]="${current}"
        E2E_CONFIG_EXISTED[${#E2E_CONFIG_EXISTED[@]}]="${existed}"
    fi

    if [ "${existed}" = "1" ]; then
        e2e_info "config ${path}: ${current} -> ${value}"
    else
        e2e_info "config ${path}: unset -> ${value}"
    fi

    e2e_fixtures config-set --path="${path}" --value="${value}" >/dev/null
    e2e_config_clear_cache
}

e2e_restore_config() {
    local count=${#E2E_CONFIG_PATHS[@]}
    local i
    local path
    local failed=0

    if [ "${count}" -eq 0 ]; then
        return 0
    fi

    for ((i = count - 1; i >= 0; i--)); do
        path=${E2E_CONFIG_PATHS[$i]}

        if [ "${E2E_CONFIG_EXISTED[$i]}" = "1" ]; then
            if ! e2e_fixtures config-set --path="${path}" --value="${E2E_CONFIG_VALUES[$i]}" >/dev/null; then
                failed=1
                continue
            fi
        elif ! e2e_fixtures config-delete --path="${path}" >/dev/null; then
            failed=1
            continue
        fi

        e2e_info "restored config ${path}"
    done

    e2e_config_clear_cache

    if [ "${failed}" -ne 0 ]; then
        e2e_warn "one or more config values could not be restored; check core_config_data"
    fi
}

e2e_register_job() {
    if [ -z "${E2E_JOB_IDS}" ]; then
        E2E_JOB_IDS="$1"
    else
        E2E_JOB_IDS="${E2E_JOB_IDS},$1"
    fi
}

e2e_cleanup_jobs() {
    if [ -z "${E2E_JOB_IDS}" ]; then
        return 0
    fi

    e2e_info "deleting seeded queue rows: ${E2E_JOB_IDS}"
    e2e_fixtures delete --job-id="${E2E_JOB_IDS}" >/dev/null || e2e_warn "failed to delete seeded queue rows"
    E2E_JOB_IDS=''
}

e2e_cleanup_store_indices() {
    local store_id=$1
    local entity=${2:-products}

    e2e_step "delete ${entity} tmp and production indices for store ${store_id}"

    if ! e2e_marker cleanup --store="${store_id}" --entity="${entity}" --tmp=both; then
        e2e_warn "index cleanup failed for store ${store_id}"
    fi
}

# Starts a simple command in the background (the shell execs it, so the recorded PID is the
# command itself). Output goes to E2E_LAST_BG_LOG.
e2e_start_background() {
    E2E_BG_COUNTER=$((E2E_BG_COUNTER + 1))
    E2E_LAST_BG_LOG="${E2E_WORK_DIR}/bg-${E2E_BG_COUNTER}.log"

    "$@" >"${E2E_LAST_BG_LOG}" 2>&1 &
    E2E_LAST_BG_PID=$!
    E2E_BG_PIDS="${E2E_BG_PIDS} ${E2E_LAST_BG_PID}"

    e2e_info "started background process ${E2E_LAST_BG_PID}: $*"
    e2e_info "background log: ${E2E_LAST_BG_LOG}"
}

e2e_start_magento_background() {
    E2E_BG_COUNTER=$((E2E_BG_COUNTER + 1))
    E2E_LAST_BG_LOG="${E2E_WORK_DIR}/bg-${E2E_BG_COUNTER}.log"

    ( cd "${MAGENTO_ROOT}" && exec "${PHP_BIN}" bin/magento "$@" ) >"${E2E_LAST_BG_LOG}" 2>&1 &
    E2E_LAST_BG_PID=$!
    E2E_BG_PIDS="${E2E_BG_PIDS} ${E2E_LAST_BG_PID}"

    e2e_info "started background magento process ${E2E_LAST_BG_PID}: $*"
    e2e_info "background log: ${E2E_LAST_BG_LOG}"
}

# Waits for a background process and stores its exit code in E2E_WAIT_CODE.
e2e_wait_background() {
    local pid=$1
    local code

    set +e
    wait "${pid}" 2>/dev/null
    code=$?
    set -e

    E2E_WAIT_CODE=${code}
    E2E_BG_PIDS=" ${E2E_BG_PIDS} "
    E2E_BG_PIDS=${E2E_BG_PIDS/ ${pid} / }
    e2e_info "background process ${pid} exited with code ${code}"
}

e2e_kill_background() {
    local pid

    for pid in ${E2E_BG_PIDS}; do
        if kill -0 "${pid}" 2>/dev/null; then
            kill "${pid}" 2>/dev/null || true
        fi

        wait "${pid}" 2>/dev/null || true
    done

    E2E_BG_PIDS=''
}

e2e_pid_running() {
    kill -0 "$1" 2>/dev/null
}

e2e_print_bg_log() {
    local file=$1

    if [ ! -f "${file}" ]; then
        return 0
    fi

    e2e_step "background output: ${file}"
    sed 's/^/    | /' "${file}"
}

e2e_wait_for_line() {
    local file=$1
    local needle=$2
    local timeout=${3:-30}
    local attempts=$((timeout * 10))
    local i=0

    while [ "${i}" -lt "${attempts}" ]; do
        if [ -f "${file}" ] && grep -q -F -- "${needle}" "${file}"; then
            return 0
        fi

        sleep 0.1
        i=$((i + 1))
    done

    e2e_warn "timed out after ${timeout}s waiting for '${needle}' in ${file}"
    return 1
}

e2e_require_empty_queue() {
    local rows

    rows=$(e2e_fixtures count)

    if [ "${rows}" != "0" ]; then
        e2e_warn "the indexing queue is not empty (${rows} row(s)); stores with pending jobs:"
        e2e_fixtures pending-stores || true
        e2e_fail "clear the indexing queue before running a scenario"
    fi

    e2e_info "indexing queue is empty"
}

e2e_summary() {
    local status='PASS'

    if [ "${E2E_FAILURES}" -gt 0 ]; then
        status='FAIL'
    fi

    printf '\nRESULT: %s scenario=%s checks=%d failures=%d elapsed=%ds\n' \
        "${status}" "${E2E_SCENARIO}" "${E2E_CHECKS}" "${E2E_FAILURES}" "$((SECONDS - E2E_START_SECONDS))"
}

e2e_on_exit() {
    local code=$?

    trap - EXIT INT TERM
    set +e

    if [ "${code}" -ne 0 ]; then
        e2e_warn "scenario aborted with exit code ${code}"
    fi

    e2e_step "cleanup"

    # Kill leftovers first: a live lock holder would block the row cleanup
    e2e_kill_background

    if [ "$(type -t scenario_cleanup)" = "function" ]; then
        scenario_cleanup
    fi

    e2e_restore_config

    if [ -n "${E2E_WORK_DIR}" ] && [ "${E2E_KEEP_WORKDIR:-0}" != "1" ]; then
        rm -rf "${E2E_WORK_DIR}"
    elif [ -n "${E2E_WORK_DIR}" ]; then
        e2e_info "keeping work directory: ${E2E_WORK_DIR}"
    fi

    e2e_summary

    if [ "${E2E_FAILURES}" -gt 0 ]; then
        code=1
    fi

    exit "${code}"
}

e2e_init() {
    E2E_SCENARIO=${1:-scenario}
    E2E_CHECKS=0
    E2E_FAILURES=0
    E2E_JOB_IDS=''
    E2E_BG_PIDS=''
    E2E_BG_COUNTER=0
    E2E_CONFIG_PATHS=()
    E2E_CONFIG_VALUES=()
    E2E_CONFIG_EXISTED=()
    E2E_LAST_OUTPUT=''
    E2E_LAST_CODE=0
    E2E_LAST_BG_PID=''
    E2E_LAST_BG_LOG=''
    # Consumed by the sourcing scenarios after e2e_wait_background
    # shellcheck disable=SC2034
    E2E_WAIT_CODE=0
    E2E_START_SECONDS=${SECONDS}
    E2E_WORK_DIR=$(mktemp -d "${TMPDIR:-/tmp}/e2e-${E2E_SCENARIO}.XXXXXX")

    trap e2e_on_exit EXIT
    trap 'exit 130' INT TERM

    printf '=== e2e scenario: %s ===\n' "${E2E_SCENARIO}"
    e2e_info "magento root: ${MAGENTO_ROOT}"
    e2e_info "php binary: ${PHP_BIN}"

    e2e_require_env STORE_A_ID STORE_B_ID

    case "${STORE_A_ID}" in
        ''|*[!0-9]*) e2e_fail "STORE_A_ID must be a numeric store view ID (got '${STORE_A_ID}')" ;;
    esac

    case "${STORE_B_ID}" in
        ''|*[!0-9]*) e2e_fail "STORE_B_ID must be a numeric store view ID (got '${STORE_B_ID}')" ;;
    esac

    if [ "${STORE_A_ID}" = "${STORE_B_ID}" ]; then
        e2e_fail "STORE_A_ID and STORE_B_ID must be different store views"
    fi

    if ! e2e_fixtures store-exists --store="${STORE_A_ID}" >/dev/null; then
        e2e_fail "STORE_A_ID=${STORE_A_ID} does not exist in the store table"
    fi

    if ! e2e_fixtures store-exists --store="${STORE_B_ID}" >/dev/null; then
        e2e_fail "STORE_B_ID=${STORE_B_ID} does not exist in the store table"
    fi

    e2e_require_empty_queue
    e2e_info "store A=${STORE_A_ID} store B=${STORE_B_ID}"
}
