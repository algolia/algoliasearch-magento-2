<?php

/**
 * Holds an InnoDB row lock on one queue job from a second database session, so a scenario
 * can start a worker concurrently and observe how the claim transaction degrades.
 *
 * The lock is a transaction that executes "SELECT ... FOR UPDATE" on the seeded row, sleeps,
 * then commits. Run it in the background and wait for the "LOCKED" line on stdout before
 * starting the worker.
 *
 * Usage: php lib/hold_lock.php (--job-id=<id> | --store=<id>) [--seconds=<n>]
 *
 * Output:
 *   LOCKED job_id=<id> at=<timestamp>
 *   RELEASED job_id=<id> at=<timestamp>
 */

require_once __DIR__ . '/queue_fixtures.php';

/**
 * @param string[] $args options only, without the script name
 */
function e2e_hold_lock_main(array $args): void
{
    if (($args[0] ?? '') === 'help') {
        fwrite(STDOUT, e2e_hold_lock_usage() . PHP_EOL);
        exit(0);
    }

    try {
        $options = e2e_parse_options($args, ['job-id', 'store', 'seconds']);
    } catch (Throwable $e) {
        fwrite(STDERR, 'ERROR: ' . $e->getMessage() . PHP_EOL . e2e_hold_lock_usage() . PHP_EOL);
        exit(2);
    }

    $jobIdOption = e2e_option($options, 'job-id');
    $storeIdOption = e2e_option($options, 'store');

    if ($jobIdOption === null && $storeIdOption === null) {
        fwrite(STDERR, 'ERROR: provide --job-id=<id> or --store=<id>.' . PHP_EOL);
        exit(2);
    }

    $seconds = (int) (e2e_option($options, 'seconds') ?? '8');

    if ($seconds < 1) {
        fwrite(STDERR, 'ERROR: --seconds must be at least 1.' . PHP_EOL);
        exit(2);
    }

    try {
        $pdo = e2e_connect();
        $jobId = $jobIdOption !== null
            ? (int) $jobIdOption
            : e2e_hold_lock_resolve_job_id($pdo, (int) $storeIdOption);

        $pdo->beginTransaction();

        $statement = $pdo->prepare(
            'SELECT job_id FROM ' . e2e_table('algoliasearch_queue') . ' WHERE job_id = ? FOR UPDATE'
        );
        $statement->execute([$jobId]);

        if ($statement->fetchColumn() === false) {
            throw new RuntimeException('Queue job ' . $jobId . ' does not exist.');
        }

        e2e_out('LOCKED job_id=' . $jobId . ' at=' . date('c'));
        fflush(STDOUT);

        usleep($seconds * 1000000);

        $pdo->commit();
        e2e_out('RELEASED job_id=' . $jobId . ' at=' . date('c'));
    } catch (Throwable $e) {
        if (isset($pdo) && $pdo->inTransaction()) {
            $pdo->rollBack();
        }

        fwrite(STDERR, 'ERROR: ' . $e->getMessage() . PHP_EOL);
        exit(1);
    }
}

function e2e_hold_lock_resolve_job_id(PDO $pdo, int $storeId): int
{
    $statement = $pdo->prepare(
        'SELECT job_id FROM ' . e2e_table('algoliasearch_queue')
        . ' WHERE store_id = ? ORDER BY job_id LIMIT 1'
    );
    $statement->execute([$storeId]);
    $jobId = $statement->fetchColumn();

    if ($jobId === false) {
        throw new RuntimeException('No queue job found for store ' . $storeId . '.');
    }

    return (int) $jobId;
}

function e2e_hold_lock_usage(): string
{
    return <<<'USAGE'
        Usage: php lib/hold_lock.php (--job-id=<id> | --store=<id>) [--seconds=<n>]

        Opens a second database session and holds a transaction-scoped row lock
        (SELECT ... FOR UPDATE) on the selected queue job for <n> seconds (default 8),
        then commits. Prints LOCKED once the lock is acquired and RELEASED after commit.
        USAGE;
}

if (PHP_SAPI === 'cli' && isset($argv[0]) && realpath($argv[0]) === __FILE__) {
    e2e_hold_lock_main(array_slice($argv, 1));
}
