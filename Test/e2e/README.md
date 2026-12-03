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
  lib/queue_fixtures.php   seed, inspect and clean up queue rows over PDO
  lib/hold_lock.php        hold a row lock on one job from a second DB session
  lib/index_marker.php     create, verify and delete marker objects via Magento + Algolia
  scenarios/               scenario scripts (see the inventory below)
```

## Environment contract

The runner or harness supplies these. DB variables fall back to `app/etc/env.php` when
unset, so a container that already has a working Magento can omit them.

| Variable | Required | Meaning |
|---|---|---|
| `MAGENTO_ROOT` | No | Magento root. Defaults to the current working directory. |
| `PHP_BIN` | No | PHP binary used to invoke the helpers and `bin/magento`. Defaults to `php`. |
| `DB_HOST` | No | Database host, optionally `host:port`. Falls back to `db.connection.default.host`. |
| `DB_PORT` | No | Database port. Overrides the port in `DB_HOST`. |
| `DB_NAME` | No | Database name. Falls back to `db.connection.default.dbname`. |
| `DB_USER` | No | Database user. Falls back to `db.connection.default.username`. |
| `DB_PASS` | No | Database password. Falls back to `db.connection.default.password`. |
| `STORE_A_ID` | Scenario | First store ID. See "Store A contract" below. |
| `STORE_B_ID` | Scenario | Second store ID. Must be a valid, Algolia-enabled store view. |

`db.table_prefix` is honoured for every table the helpers touch.

## Prerequisites

- Magento is installed, the extension is enabled, and the queue is active.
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

Commands: `equals`, `not-equals`, `contains`, `not-contains`, `true`, `false`, `empty`,
`non-empty`, `null`, `not-null`, `ge`, `le`, `file-exists`, `file-not-exists`. Run
`php lib/assert.php help` for the argument forms.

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
php lib/queue_fixtures.php count --store="$STORE_B_ID" --pid=null
php lib/queue_fixtures.php job-id --store="$STORE_A_ID"
php lib/queue_fixtures.php logs --after-id="$BEFORE_LOG_ID"
php lib/queue_fixtures.php lock-timeout

# Clean up (never deletes the whole queue)
php lib/queue_fixtures.php delete --job-id=12,13
php lib/queue_fixtures.php delete --store="$STORE_B_ID"
```

`seed-failing-job` requires a store ID that is absent from the `store` table, because the
product `buildIndexList` job fails while resolving that store's configuration. Use
`nonexistent-store-id` to pick one instead of hard-coding it.

All values are validated: unknown or repeated options, invalid JSON and missing required
options exit 2 with a usage hint. Database failures exit 1.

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

## Store A contract

Failure scenarios need a job that fails deterministically during **job execution** so the
queue records `retries` and `error_log`. `seed-failing-job` achieves that with a product
`buildIndexList` job for a nonexistent store ID.

Be aware of the process boundary: `algolia:queue:process <storeId>` (worker mode) resolves
the store name before claiming jobs and exits non-zero for an unknown store. A nonexistent
`STORE_A_ID` therefore never reaches job execution in worker or orchestrator mode. Scenarios
that assert on `retries`/`error_log` must run the failing job through a path that executes
it, or assert the early-exit semantics instead. Do not change production code to fit a
scenario; adjust the scenario or escalate.

## Scenario inventory

The scenarios below are added under `scenarios/`. Each restores mutated configuration in a
`trap` and cleans up its markers, indices and queue rows.

| Scenario | Proves |
|---|---|
| `tmp-on-failure-isolation.sh` | With `USE_TMP_INDEX=1`, a failing store does not prevent another store's `moveIndex` from promoting its marker. |
| `tmp-off-failure-isolation.sh` | With `USE_TMP_INDEX=0`, no `moveIndex` jobs are created, the failing row is preserved and retried, and the healthy store drains. |
| `db-lock-block-release.sh` | A worker blocked on a row lock waits for the release, then processes the job successfully. |
| `db-lock-timeout.sh` | A worker blocked past `@@innodb_lock_wait_timeout` fails loudly, leaves the row untouched, and lets a later run process it. |

Run them through the mage-dev runner (`dev/tests/e2e/bin/run-e2e.sh <scenario>`) so the
environment contract is derived from the Warden container automatically.
