<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue;

use Algolia\AlgoliaSearch\Model\Queue\WorkerProcess;
use Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue\Stub\SandboxWorkerProcessFactory;
use Algolia\AlgoliaSearch\Test\Integration\Support\DbLockWaitTimeout;
use Algolia\AlgoliaSearch\Test\Integration\Support\DbRowLock;
use Algolia\AlgoliaSearch\Test\Integration\Support\NamedLock;
use Magento\Framework\Exception\NoSuchEntityException;
use PHPUnit\Framework\Attributes\Group;
use Zend_Db_Statement_Exception;

/**
 * Proves how spawned workers behave when the database, rather than the store lock, is the
 * contended resource: a worker must wait out another session's row lock, and must fail
 * without mutating its job when the wait exceeds innodb_lock_wait_timeout.
 *
 * A row lock is an InnoDB transaction lock, not a named lock: DbRowLock holds it on a *second*
 * raw PDO connection opened from the sandbox deployment config. That keeps the open
 * transaction off the test process's own DB connection and models another storage client
 * contending for the same row.
 *
 * LockManagerInterface plays no part on either side of this use case - it is the named advisory-lock
 * backend (GET_LOCK) the worker uses for its store lock
 *
 * @see DbRowLock to see how the second connection is initiated
 * @see NamedLock for an example of the LockManagerInterface used in this test suite
 *
 * @magentoDataFixture Algolia_AlgoliaSearch::Test/Integration/_files/second_website_with_two_stores_and_products.php
 *
 * @magentoDbIsolation disabled
 *
 * @magentoAppIsolation enabled
 */
#[Group('algolia_queue_workers')]
class DbLockContentionTest extends QueueTestCase
{
    private const int LOCK_WAIT_TIMEOUT_SECONDS = 5;

    private const int LOCK_ACQUIRE_DEADLINE_SECONDS = 30;

    private const int WORKER_EXIT_DEADLINE_SECONDS = 115;

    private SandboxWorkerProcessFactory $workerProcessFactory;

    private int $storeId;

    private ?bool $hasDataLockWaitsTable = null;

    /**
     * @throws NoSuchEntityException
     * @throws Zend_Db_Statement_Exception
     */
    protected function setUp(): void
    {
        parent::setUp();

        $this->skipWithoutLockWaitVisibility();

        $this->clearArchive();

        $this->setupChildConfig();

        $this->storeId = (int) $this->storeRepository->get('default')->getId();
        $this->workerProcessFactory = $this->objectManager->create(SandboxWorkerProcessFactory::class);

        $this->warmUpChildProcess($this->workerProcessFactory, $this->storeId);
    }

    /**
     * In order to prove blocking we need to be able to read the InnoDB lock-wait catalog, which
     * the server only exposes to sessions with the PROCESS privilege. Skip if running under a
     * database user that lacks it rather than reporting a privilege error as a test failure.
     *
     * (Only the privilege error is absorbed; any other SQL error still fails the test.)
     */
    private function skipWithoutLockWaitVisibility(): void
    {
        try {
            $this->fetchLockWaitsForConnection(0); // Probe w/ a nonexistent ID
        } catch (Zend_Db_Statement_Exception $e) {
            if (!str_contains($e->getMessage(), 'PROCESS privilege')) {
                throw $e;
            }

            $this->markTestSkipped(
                'The InnoDB lock-wait catalog requires the PROCESS privilege, which the integration'
                . ' test database user lacks: ' . $e->getMessage()
            );
        }
    }

    protected function tearDown(): void
    {
        if (isset($this->workerProcessFactory)) {
            $this->workerProcessFactory->stopWorkers(); // invoke before any shared state is cleared
        }

        if (isset($this->connection)) {
            $this->clearArchive();
        }

        parent::tearDown();
    }

    /**
     * While another session holds the row lock, the worker blocks on its claim query: it is
     * still running and the row stays unclaimed. Once the lock is released the worker drains
     * the job, so the moveIndex work it performs is what promotes the marker.
     */
    public function testWorkerWaitsForRowLock(): void
    {
        [$tmpIndexOptions, $productionIndexOptions, $markerId] = $this->seedTmpMarker($this->storeId);
        $this->seedMoveIndexJob($this->storeId, $tmpIndexOptions, $productionIndexOptions);

        $lock = DbRowLock::hold('algoliasearch_queue', 'job_id', $this->firstJobId());
        $worker = null;

        try {
            $worker = $this->startWorker($this->storeId);
            $output = $this->waitForWorkerToBlockOnRowLock($worker, $lock);

            $row = $this->fetchJobRow($this->storeId);

            $this->assertNotNull($row, 'The locked job must stay queued while the row lock is held. ' . $output);
            $this->assertNull($row['pid'], 'The worker must not claim a row it cannot lock. ' . $output);
            $this->assertNull($row['locked_at'], 'The worker must not stamp a row it cannot lock. ' . $output);

            $lock->release();

            $output = $this->appendOutput($output, $this->waitForWorkerToExit($worker));

            $this->assertSame(
                0,
                $worker->getEffectiveExitCode(),
                'The worker must succeed once the row lock is released. ' . $output
            );
            $this->assertSame(
                0,
                $this->countJobsForStore($this->storeId),
                'The released job must be processed.'
            );
            $this->waitForObject(
                $productionIndexOptions,
                $markerId,
                'The moveIndex job must promote the marker once the row lock is released.'
            );
        } finally {
            $lock->release();
            $this->awaitWorkerTermination($worker, self::LOCK_ACQUIRE_DEADLINE_SECONDS);
        }
    }

    /**
     * A row lock held past innodb_lock_wait_timeout makes the worker fail: the claim query
     * times out, the run reports the failure and exits non-zero, and the job is left
     * untouched for a later run. Releasing the lock lets the next worker process it.
     */
    public function testWorkerFailsOnLockTimeout(): void
    {
        $this->seedSuccessJob($this->storeId);

        $lock = DbRowLock::hold('algoliasearch_queue', 'job_id', $this->firstJobId());
        $worker = null;
        $retryWorker = null;

        try {
            $output = DbLockWaitTimeout::run(
                $lock->getConnection(),
                self::LOCK_WAIT_TIMEOUT_SECONDS,
                function (int $effectiveTimeout) use (&$worker, $lock): string {
                    $worker = $this->startWorker($this->storeId);
                    $output = $this->waitForWorkerToBlockOnRowLock($worker, $lock);

                    return $this->appendOutput($output, $this->waitForWorkerToExit(
                        $worker,
                        min(self::WORKER_EXIT_DEADLINE_SECONDS, $effectiveTimeout + 60)
                    ));
                }
            );

            $this->assertSame(
                1,
                $worker->getEffectiveExitCode(),
                'A worker whose claim query times out must report failure. ' . $output
            );
            $this->assertStringContainsString('Lock wait timeout exceeded', $output);

            $row = $this->fetchJobRow($this->storeId);

            $this->assertNotNull($row, 'The timed out job must stay queued. ' . $output);
            $this->assertNull($row['pid'], 'A timed out job must not stay claimed.');
            $this->assertNull($row['locked_at'], 'A timed out job must not stay locked.');
            $this->assertSame(0, (int) $row['retries'], 'A lock wait timeout is not a job failure.');
            $this->assertSame('', $row['error_log'], 'A lock wait timeout must not record a job error.');

            $lock->release();

            $retryWorker = $this->startWorker($this->storeId);
            $retryOutput = $this->waitForWorkerToExit($retryWorker);

            $this->assertSame(
                0,
                $retryWorker->getEffectiveExitCode(),
                'The job must process once the row lock is released. ' . $retryOutput
            );
            $this->assertSame(0, $this->countJobsForStore($this->storeId), 'The released job must drain.');
        } finally {
            $lock->release();
            $this->awaitWorkerTermination($worker, self::LOCK_ACQUIRE_DEADLINE_SECONDS);
            $this->awaitWorkerTermination($retryWorker, self::LOCK_ACQUIRE_DEADLINE_SECONDS);
        }
    }

    // WORKER LIFECYCLE

    /**
     * Joins two output captures without leaving a leading newline when the first is empty.
     */
    private function appendOutput(string $output, string $more): string
    {
        return $output === '' ? $more : $output . "\n" . $more;
    }

    private function startWorker(int $storeId): WorkerProcess
    {
        $worker = $this->workerProcessFactory->create($storeId);
        $worker->start();

        return $worker;
    }

    /**
     * Polls until a transaction is waiting on the lock held by the seeded row-lock session,
     * proving the worker reached its claim query, and fails if the worker exits before that.
     */
    private function waitForWorkerToBlockOnRowLock(WorkerProcess $worker, DbRowLock $lock): string
    {
        $lines = [];
        $deadline = microtime(true) + self::LOCK_ACQUIRE_DEADLINE_SECONDS;

        while (microtime(true) < $deadline) {
            $lines = [...$lines, ...$worker->readLines()];

            if (!$worker->isRunning()) {
                $this->fail(
                    'The worker exited before waiting on the row lock (exit code '
                    . $worker->getEffectiveExitCode() . '): ' . implode("\n", $lines)
                );
            }

            if ($this->fetchLockWaitsForConnection($lock->getConnectionId()) > 0) {
                return implode("\n", $lines);
            }

            usleep(200000);
        }

        $this->fail('The worker never waited on the seeded row lock: ' . implode("\n", $lines));
    }

    private function waitForWorkerToExit(
        WorkerProcess $worker,
        int $deadlineSeconds = self::WORKER_EXIT_DEADLINE_SECONDS
    ): string {
        $lines = [];
        $deadline = microtime(true) + $deadlineSeconds;

        while ($worker->isRunning()) {
            $lines = [...$lines, ...$worker->readLines()];

            if (microtime(true) >= $deadline) {
                $this->fail(
                    'The worker did not exit within ' . $deadlineSeconds . 's: ' . implode("\n", $lines)
                );
            }

            usleep(100000);
        }

        $lines = [...$lines, ...$worker->readLines()];

        return implode("\n", $lines);
    }

    /**
     * Best-effort block for a worker left running by a failed assertion, so it does not
     * outlive the test and interfere with the queue truncation in tearDown.
     */
    private function awaitWorkerTermination(?WorkerProcess $worker, int $deadlineSeconds): void
    {
        if ($worker === null) {
            return;
        }

        $deadline = microtime(true) + $deadlineSeconds;
        while ($worker->isRunning() && microtime(true) < $deadline) {
            $worker->readLines();
            usleep(100000);
        }
    }

    /**
     * Fetch transactions waiting on a lock held by the transaction on a connection ID. Matching
     * the blocking transaction to the lock's connection keeps an unrelated lock wait elsewhere
     * on the server from satisfying the assertion.
     */
    private function fetchLockWaitsForConnection(int $connectionId): int
    {
        return (int) $this->connection->fetchOne(
            $this->lockWaitCountQuery(),
            [$connectionId]
        );
    }

    /**
     * MySQL 8 exposes lock waits through performance_schema.data_lock_waits and no longer
     * provides information_schema.INNODB_LOCK_WAITS, which MariaDB still uses.
     */
    private function lockWaitCountQuery(): string
    {
        if ($this->hasDataLockWaitsTable()) {
            return 'SELECT COUNT(*)'
                . ' FROM performance_schema.data_lock_waits AS lock_waits'
                . ' JOIN information_schema.INNODB_TRX AS holder'
                . ' ON holder.trx_id = lock_waits.BLOCKING_ENGINE_TRANSACTION_ID'
                . ' WHERE holder.trx_mysql_thread_id = ?';
        }

        return 'SELECT COUNT(*)'
            . ' FROM information_schema.INNODB_LOCK_WAITS AS lock_waits'
            . ' JOIN information_schema.INNODB_TRX AS holder'
            . ' ON holder.trx_id = lock_waits.blocking_trx_id'
            . ' WHERE holder.trx_mysql_thread_id = ?';
    }

    private function hasDataLockWaitsTable(): bool
    {
        return $this->hasDataLockWaitsTable ??= (int) $this->connection->fetchOne(
            'SELECT COUNT(*)'
            . ' FROM information_schema.TABLES'
            . ' WHERE TABLE_SCHEMA = ?'
            . ' AND TABLE_NAME = ?',
            ['performance_schema', 'data_lock_waits']
        ) > 0;
    }

    /**
     * The seeded queue row to contend for. Must be read before the lock is held from another
     * session.
     */
    private function firstJobId(): int
    {
        $jobId = (int) $this->connection->fetchOne(
            'SELECT job_id FROM algoliasearch_queue ORDER BY job_id LIMIT 1'
        );

        $this->assertGreaterThan(0, $jobId, 'A queue row must be seeded before its lock can be held.');

        return $jobId;
    }
}
