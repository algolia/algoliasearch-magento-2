<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Support;

use PDO;
use PDOException;

/**
 * Runs a callback with a lowered server-wide innodb_lock_wait_timeout.
 *
 * The timeout is global so connections opened during the callback (such as a spawned worker)
 * inherit it. The original value is restored whether the callback returns or throws.
 *
 * Without the privilege to change it, the callback runs with the server's real timeout, which
 * simply makes the test case slower.
 */
class DbLockWaitTimeout
{
    /**
     * @param callable(int $effectiveTimeoutSeconds): mixed $callback
     */
    public static function run(PDO $connection, int $seconds, callable $callback): mixed
    {
        $original = (int) $connection->query('SELECT @@GLOBAL.innodb_lock_wait_timeout')->fetchColumn();

        try {
            $connection->exec('SET GLOBAL innodb_lock_wait_timeout = ' . $seconds);
        } catch (PDOException) {
            return $callback($original);
        }

        try {
            return $callback($seconds);
        } finally {
            $connection->exec('SET GLOBAL innodb_lock_wait_timeout = ' . $original);
        }
    }
}
