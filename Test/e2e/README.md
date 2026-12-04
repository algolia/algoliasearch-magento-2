# End-to-end validation assets

These scripts run against a real Magento installation and a real Algolia application. They
complement the CI integration tests in `Test/Integration/Indexing/Queue/` with scenarios
that exercise spawned orchestrator workers, real database lock contention and real Algolia
index promotion.

Shell scripts do orchestration (config toggles, process lifecycle, cleanup traps). PHP
helpers do database access, lock simulation, Algolia access and assertions. 

## Layout

```
Test/e2e/
  README.md
  lib/assert.php           assertion helpers (library and CLI)
  lib/queue_fixtures.php   seed, inspect and clean up queue rows and config over PDO
  lib/hold_lock.php        hold a row lock on one job from a second DB session
  lib/index_marker.php     create, verify and delete marker objects via Magento + Algolia
  lib/common.sh            shared scenario preamble (env, wrappers, config trap, cleanup)
  scenarios/               scenario scripts (see the inventory below)
```

## Environment contract

The runner or harness supplies these. DB variables fall back to `app/etc/env.php` when
unset, so a container that already has a working Magento can omit them.

| Variable | Required | Meaning |
|---|---|---|
| `MAGENTO_ROOT` | No | Magento root. Defaults to the current working directory when it contains `bin/magento`. |
| `PHP_BIN` | No | PHP binary used to invoke the helpers and `bin/magento`. Defaults to `php`. |
| `DB_HOST` | No | Database host, optionally `host:port`. Falls back to `db.connection.default.host`. |
| `DB_PORT` | No | Database port. Overrides the port in `DB_HOST`. |
| `DB_NAME` | No | Database name. Falls back to `db.connection.default.dbname`. |
| `DB_USER` | No | Database user. Falls back to `db.connection.default.username`. |
| `DB_PASS` | No | Database password. Falls back to `db.connection.default.password`. |
| `STORE_A_ID` | Scenario | Failing store ID. Must be a valid, Algolia-enabled store view. See "Store A contract" below. |
| `STORE_B_ID` | Scenario | Second store ID. Must be a valid, Algolia-enabled store view. |

`db.table_prefix` is honoured for every table the helpers touch.

## Prerequisites

- Magento is installed, the extension is enabled, and the queue is active.
- The indexing queue is empty before a scenario starts. Each scenario seeds its own rows and
  deletes them in its cleanup trap. Rows left behind by an aborted run must be cleared first;
  `pending-stores` lists the stores that would otherwise be picked up.
- Two store views have Algolia credentials, indexing enabled, and a distinct index prefix.
  Give the test environment its own prefix so cleanup never touches shared indices.
- The PHP binary running the helpers has `pdo_mysql`.
- `bin/magento` works from `MAGENTO_ROOT`.
- For lock scenarios, the MySQL user can read `algoliasearch_queue` and hold transactions.

These helpers mutate real configuration and real Algolia indices. Run them on a disposable
development instance only, never on a shared or production environment.

## lib/assert.php

Every assertion prints one `PASS:` or `FAIL:` line to stdout. The process exits non-zero
when any assertion failed. Used as a library by the other helpers and as a CLI by shell
scenarios:

```bash
php lib/assert.php equals "$exit_code" 1 "orchestrator exits non-zero when a store fails"
php lib/assert.php contains "$output" "Store 999: failed" "summary reports store A failed"
php lib/assert.php null "$(jq -r '.pid' <<<"$row")" "failed job is not locked"
```

Commands: `equals`, `not-equals`, `contains`, `not-contains`, `matches`, `not-matches`,
`true`, `false`, `empty`, `non-empty`, `null`, `not-null`, `ge`, `le`, `file-exists`,
`file-not-exists`. `matches` and `not-matches` take an extended regular expression without
delimiters. Run `php lib/assert.php help` for the argument forms.

## lib/queue_fixtures.php

Direct PDO access to `algoliasearch_queue`, `algoliasearch_queue_log` and `store`. Safe to
run while a worker holds row locks.

```bash
# Seed jobs (prints JOB_ID=<id>)
php lib/queue_fixtures.php seed-failing-job --store="$STORE_A_ID"
php lib/queue_fixtures.php seed-move-index --store="$STORE_B_ID" \
    --tmp-index="$TMP_INDEX" --index="$PROD_INDEX"
php lib/queue_fixtures.php seed-config-job --store="$STORE_B_ID"
php lib/queue_fixtures.php seed-job --class='Algolia\AlgoliaSearch\Model\IndexMover' \
    --method=moveIndexWithSetSettings --store=2 --data='{"tmpIndexName":"a_tmp","indexName":"a"}'

# Inspect
php lib/queue_fixtures.php get --store="$STORE_A_ID" --field=retries
php lib/queue_fixtures.php get --store="$STORE_A_ID" --all
php lib/queue_fixtures.php count --job-id=12,13
php lib/queue_fixtures.php count --store="$STORE_B_ID" --pid=null
php lib/queue_fixtures.php job-id --store="$STORE_A_ID"
php lib/queue_fixtures.php pending-stores
php lib/queue_fixtures.php logs --after-id="$BEFORE_LOG_ID" \
    --store="$STORE_A_ID,$STORE_B_ID" --field=run_id
php lib/queue_fixtures.php lock-timeout

# Config (writes require bin/magento cache:clean config afterwards)
php lib/queue_fixtures.php config-get --path='algoliasearch_queue/queue/use_tmp_index'
php lib/queue_fixtures.php config-set --path='algoliasearch_queue/queue/use_tmp_index' --value=0
php lib/queue_fixtures.php config-delete --path='algoliasearch_queue/queue/use_tmp_index'

# Clean up (never deletes the whole queue)
php lib/queue_fixtures.php delete --job-id=12,13
php lib/queue_fixtures.php delete --store="$STORE_B_ID"
```

`seed-failing-job` requires a *valid* store ID and seeds a real handler class with a method
outside `Job::ALLOWED_HANDLERS`. `Job::execute()` rejects the method before any handler runs,
so the queue still claims the row, increments `retries`, writes `error_log` and clears `pid`.
This is deliberate: worker and orchestrator mode resolve store names before claiming jobs, so a
nonexistent store would exit non-zero without ever exercising job execution.

All values are validated: unknown or repeated options, invalid JSON, unknown columns and
missing required options exit non-zero with a usage hint. Database failures also exit 1.

## lib/hold_lock.php

Opens a second database session, starts a transaction, runs
`SELECT ... FOR UPDATE` on one queue row, sleeps, then commits.

```bash
php lib/hold_lock.php --job-id="$JOB_ID" --seconds=8
```

It prints `LOCKED job_id=<id> at=<timestamp>` once the lock is held (flushed immediately),
then `RELEASED ...` after the commit. Scenarios start it in the background, wait for the
`LOCKED` line, then start the worker. When `--seconds` exceeds
`@@innodb_lock_wait_timeout`, a worker blocked on the same row fails with a lock wait
timeout instead of waiting for the release.

## lib/index_marker.php

Bootstraps Magento, resolves the index name from the configured prefix and store code, and
manages a single marker object (`objectID=e2e-marker-*`). A marker that appears in the
production index proves a `moveIndex` ran.

```bash
# Resolve names
php lib/index_marker.php index-name --store="$STORE_B_ID" --entity=products --tmp=1

# Create (prints INDEX=<name> and MARKER=<id>)
php lib/index_marker.php create --store="$STORE_B_ID" --entity=products --tmp=1 --reset

# Verify (polling, default 30s) or verify absence
php lib/index_marker.php verify --store="$STORE_B_ID" --marker="$MARKER"
php lib/index_marker.php verify-absent --store="$STORE_A_ID" --marker="$MARKER" --index="$PROD_INDEX"

# Delete the marker or the indices
php lib/index_marker.php delete-object --store="$STORE_B_ID" --marker="$MARKER"
php lib/index_marker.php cleanup --store="$STORE_B_ID" --entity=products --tmp=both
```

`--index=<name>` addresses an explicit index and bypasses store-based name resolution.
That is the escape hatch when a store cannot be resolved (for example a deleted store).
`create --reset` deletes the target index first, so promotion assertions start from a
known state. `cleanup` is best effort: missing indices print `MISSING_INDEX=` and do not
fail the scenario.

## lib/common.sh

Sourced by every scenario. It resolves the environment contract, wraps the helpers and
`bin/magento` (`e2e_fixtures`, `e2e_marker`, `e2e_magento`), runs a command while capturing
`E2E_LAST_OUTPUT`/`E2E_LAST_CODE` (`e2e_run`), records assertion results without aborting
(`e2e_check`, one `PASS`/`FAIL` line per check from `lib/assert.php`), and manages cleanup:

- `e2e_init <name>` validates the environment, requires an empty queue, and installs the
  `EXIT` trap that kills leftover background processes, runs the scenario's
  `scenario_cleanup`, restores config and prints the `RESULT:` line.
- `e2e_config_require <path> <value>` sets a default-scope config value only when it differs
  and remembers the previous value (or its absence) for the trap. Writes go through PDO and
  are followed by `bin/magento cache:clean config`.
- `e2e_start_background` / `e2e_start_magento_background` start a process with its output in
  a temporary log and record its PID; `e2e_wait_background` stores the exit code in
  `E2E_WAIT_CODE`; `e2e_wait_for_line` blocks until a line appears.
- `e2e_register_job` records seeded row IDs so `e2e_cleanup_jobs` can delete them, even after
  an aborted run.
- `e2e_cleanup_store_indices <store> [entity]` deletes the tmp and production indices.

A scenario exits non-zero when any assertion failed or an unexpected command error aborted
it, and always attempts cleanup first. `E2E_KEEP_WORKDIR=1` keeps the background logs.

## Store A contract

Failure scenarios need a job that fails deterministically during **job execution** so the
queue records `retries` and `error_log`. `seed-failing-job` seeds a real handler class
(`Service\Product\IndexBuilder`) with a method outside `Job::ALLOWED_HANDLERS`. The allow-list
check in `Job::execute()` throws `Unauthorized job handler` before the handler body or any
network access, while the surrounding claim, retry and failure-recording path runs normally.
That makes the failure deterministic and offline, yet still exercises the job execution
mechanic rather than a store-resolution shortcut.

`STORE_A_ID` must therefore be a valid, Algolia-enabled store view. `algolia:queue:process
<storeId>` (worker mode) resolves the store name before claiming jobs and exits non-zero for
an unknown store, so a nonexistent `STORE_A_ID` never reaches job execution in worker or
orchestrator mode. 

Scenario invariants:

- The queue must be empty before seeding (check with `pending-stores`). The orchestrator
  discovers every store with claimable rows, so stray jobs from other stores change the worker
  set and the summary.
- Use `--max-processes=2` (or the number of stores under test) so the orchestrator does not
  fall back to sequential processing. Assert on the `Processing ... in parallel` line to catch
  that fallback.
- Lock scenarios promote a throwaway products tmp index over store A's production index. That
  is destructive to store A's product data; run on a disposable instance and clean up both A
  indices rather than restoring them.

## Scenario inventory

Each scenario sources `lib/common.sh`, validates the environment, requires an empty queue and
ends with a `RESULT: PASS|FAIL` line. Mutated configuration is restored in the `trap`; seeded
queue rows and the indices the scenario created are deleted there too.

| Scenario | Proves |
|---|---|
| `tmp-on-failure-isolation.sh` | With `USE_TMP_INDEX=1`, a failing store does not prevent another store's `moveIndex` from promoting its marker. Also asserts the orchestrator summary and a shared `run_id` on the worker log rows. |
| `tmp-off-failure-isolation.sh` | With `USE_TMP_INDEX=0`, no `moveIndex` jobs are created, the failing row is preserved and retried, and the healthy store drains. A second run proves `retries` increments. |
| `db-lock-block-release.sh` | A worker blocked on a row lock waits for the release, then processes the job successfully. The hold duration defaults to 10s (`E2E_LOCK_HOLD_SECONDS`). |
| `db-lock-timeout.sh` | A worker blocked past `@@innodb_lock_wait_timeout` fails loudly, leaves the row untouched, and lets a later run process it. The timeout is read from the database and the run takes roughly that long (around a minute by default). |

Run them through the mage-dev runner (`dev/tests/e2e/bin/run-e2e.sh <scenario>`) so the
environment contract is derived from the Warden container automatically.

Running a scenario directly (for example inside the app container) requires the environment
contract above to be exported first:

```bash
MAGENTO_ROOT=/var/www/html PHP_BIN=php STORE_A_ID=1 STORE_B_ID=2 \
    bash Test/e2e/scenarios/tmp-on-failure-isolation.sh
```
