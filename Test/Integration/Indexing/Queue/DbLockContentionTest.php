<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue;

use Algolia\AlgoliaSearch\Api\Data\IndexOptionsInterface;
use Algolia\AlgoliaSearch\Model\IndexMover;
use Algolia\AlgoliaSearch\Model\Queue;
use Algolia\AlgoliaSearch\Model\Queue\WorkerProcess;
use Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue\Stub\SandboxWorkerProcessFactory;
use Magento\Framework\App\DeploymentConfig;
use PDO;
use PDOException;
use PHPUnit\Framework\Attributes\Group;

/**
 * Proves how spawned workers behave when the database, rather than the store lock, is the
 * contended resource: a worker must wait out another session's row lock, and must fail
 * without mutating its job when the wait exceeds innodb_lock_wait_timeout.
 *
 * A row lock is an InnoDB transaction lock, not a named lock: it is held on a second raw PDO
 * connection opened from the sandbox deployment config. That keeps the open transaction off
 * the test process's own DB connection and models another storage client contending for the
 * row.
 *
 * LockManagerInterface plays no part on either side of this use case - it is the named advisory-lock
 * backend (GET_LOCK) the worker uses for its store lock
 *
 * @see WorkerProcessPoolTest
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

    private DeploymentConfig $deploymentConfig;

    private int $storeId;

    protected function setUp(): void
    {
        parent::setUp();

        $this->clearArchive();

        $this->setupChildConfig();

        $this->storeId = (int) $this->storeRepository->get('default')->getId();
        $this->workerProcessFactory = $this->objectManager->create(SandboxWorkerProcessFactory::class);
        $this->deploymentConfig = $this->objectManager->get(DeploymentConfig::class);

        $this->warmUpChildProcess($this->workerProcessFactory, $this->storeId);
    }

    protected function tearDown(): void
    {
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

        $lockConnection = $this->openLockConnection();
        $worker = null;

        try {
            $this->holdRowLock($lockConnection);

            $worker = $this->startWorker($this->storeId);
            $output = $this->waitForWorkerToBlockOnRowLock($worker);

            $row = $this->fetchJobRow($this->storeId);

            $this->assertNotNull($row, 'The locked job must stay queued while the row lock is held. ' . $output);
            $this->assertNull($row['pid'], 'The worker must not claim a row it cannot lock. ' . $output);
            $this->assertNull($row['locked_at'], 'The worker must not stamp a row it cannot lock. ' . $output);

            $lockConnection->commit();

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
            $this->releaseRowLock($lockConnection);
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

        $lockConnection = $this->openLockConnection();
        $worker = null;
        $retryWorker = null;
        $originalTimeout = null;
        $timeoutApplied = false;

        try {
            [$originalTimeout, $effectiveTimeout] = $this->applyLockWaitTimeout(
                $lockConnection,
                self::LOCK_WAIT_TIMEOUT_SECONDS
            );
            $timeoutApplied = $effectiveTimeout !== $originalTimeout;

            $this->holdRowLock($lockConnection);

            $worker = $this->startWorker($this->storeId);
            $output = $this->waitForWorkerToBlockOnRowLock($worker);

            $output = $this->appendOutput($output, $this->waitForWorkerToExit(
                $worker,
                min(self::WORKER_EXIT_DEADLINE_SECONDS, $effectiveTimeout + 60)
            ));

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

            $lockConnection->commit();

            $retryWorker = $this->startWorker($this->storeId);
            $retryOutput = $this->waitForWorkerToExit($retryWorker);

            $this->assertSame(
                0,
                $retryWorker->getEffectiveExitCode(),
                'The job must process once the row lock is released. ' . $retryOutput
            );
            $this->assertSame(0, $this->countJobsForStore($this->storeId), 'The released job must drain.');
        } finally {
            $this->releaseRowLock($lockConnection);

            if ($timeoutApplied && $originalTimeout !== null) {
                $this->restoreLockWaitTimeout($lockConnection, $originalTimeout);
            }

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
     * Polls until the server reports a transaction waiting on a lock, proving the worker
     * reached its claim query, and fails if the worker exits before that happens.
     */
    private function waitForWorkerToBlockOnRowLock(WorkerProcess $worker): string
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

            if ($this->countLockWaitTransactions() > 0) {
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

    private function countLockWaitTransactions(): int
    {
        return (int) $this->connection->fetchOne(
            "SELECT COUNT(*) FROM information_schema.INNODB_TRX WHERE trx_state = 'LOCK WAIT'"
        );
    }

    // ROW LOCKING

    /**
     * Opens the second connection from the sandbox deployment config, so it targets the
     * exact database the spawned children use.
     */
    private function openLockConnection(): PDO
    {
        /** @var array{host: string, dbname: string, username: string, password: string, port?: string|int} $config */
        $config = (array) $this->deploymentConfig->get('db/connection/default');
        $port = (int) ($config['port'] ?? 3306);

        return new PDO(
            sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $config['host'], $port, $config['dbname']),
            $config['username'],
            $config['password'],
            [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
        );
    }

    /**
     * Starts a transaction and locks the single seeded queue row until the transaction ends.
     */
    private function holdRowLock(PDO $connection): void
    {
        $jobId = (int) $this->connection->fetchOne(
            'SELECT job_id FROM algoliasearch_queue ORDER BY job_id LIMIT 1'
        );

        $this->assertGreaterThan(0, $jobId, 'A queue row must be seeded before its lock can be held.');

        $connection->beginTransaction();

        $statement = $connection->prepare('SELECT job_id FROM algoliasearch_queue WHERE job_id = ? FOR UPDATE');
        $statement->execute([$jobId]);
        $statement->fetchAll();
    }

    private function releaseRowLock(PDO $connection): void
    {
        if ($connection->inTransaction()) {
            $connection->rollBack();
        }
    }

    private function seedMoveIndexJob(
        int $storeId,
        IndexOptionsInterface $tmpIndexOptions,
        IndexOptionsInterface $productionIndexOptions
    ): void {
        $this->seedJob([
            'store_id' => $storeId,
            'class' => IndexMover::class,
            'method' => Queue::MOVE_INDEX_METHOD_NAME,
            'data' => json_encode([
                'tmpIndexName' => $tmpIndexOptions->getIndexName(),
                'indexName' => $productionIndexOptions->getIndexName(),
            ]),
            'is_full_reindex' => 0,
        ]);
    }

    // LOCK WAIT TIMEOUT

    /**
     * Lowers the server-wide lock wait timeout so the failure case runs in seconds. The new
     * value only reaches the worker because it opens its connection after this call.
     *
     * Without the privilege to change it the test falls back to the server's real timeout,
     * which makes the case slow rather than skipped.
     *
     * @return array{0: int, 1: int} original and effective timeouts in seconds
     */
    private function applyLockWaitTimeout(PDO $connection, int $seconds): array
    {
        $original = (int) $connection->query('SELECT @@GLOBAL.innodb_lock_wait_timeout')->fetchColumn();

        try {
            $connection->exec('SET GLOBAL innodb_lock_wait_timeout = ' . $seconds);
        } catch (PDOException) {
            return [$original, $original];
        }

        return [$original, $seconds];
    }

    private function restoreLockWaitTimeout(PDO $connection, int $seconds): void
    {
        $connection->exec('SET GLOBAL innodb_lock_wait_timeout = ' . $seconds);
    }
}
