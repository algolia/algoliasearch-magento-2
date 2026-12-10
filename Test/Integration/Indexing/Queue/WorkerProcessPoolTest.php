<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue;

use Algolia\AlgoliaSearch\Model\IndicesConfigurator;
use Algolia\AlgoliaSearch\Model\Queue\Output\ConsoleQueueReporter;
use Algolia\AlgoliaSearch\Model\Queue\WorkerProcessPool;
use Algolia\AlgoliaSearch\Service\Queue\QueueWorker;
use Algolia\AlgoliaSearch\Service\StoreNameFetcher;
use Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue\Stub\SandboxWorkerProcessFactory;
use Magento\Framework\App\DeploymentConfig;
use Magento\Framework\DB\ExpressionConverter;
use PHPUnit\Framework\Attributes\Group;
use Symfony\Component\Console\Output\BufferedOutput;

/**
 * Proves the pool's multi-process behavior against real spawned bin/magento children.
 *
 * @magentoDataFixture Algolia_AlgoliaSearch::Test/Integration/_files/second_website_with_two_stores_and_products.php
 *
 * @magentoDbIsolation disabled
 *
 * @magentoAppIsolation enabled
 */
#[Group('algolia_queue_workers')]
class WorkerProcessPoolTest extends QueueTestCase
{
    private static bool $childWarmedUp = false;

    private SandboxWorkerProcessFactory $workerProcessFactory;

    private StoreNameFetcher $storeNameFetcher;

    private DeploymentConfig $deploymentConfig;

    private int $storeId;

    private int $secondStoreId;

    protected function setUp(): void
    {
        parent::setUp();

        $this->clearArchive();

        $this->setupChildConfig();

        $this->storeId = (int) $this->storeRepository->get('default')->getId();
        $this->secondStoreId = (int) $this->storeRepository->get(self::SECOND_STORE_CODE)->getId();
        $this->workerProcessFactory = $this->objectManager->create(SandboxWorkerProcessFactory::class);
        $this->storeNameFetcher = $this->objectManager->get(StoreNameFetcher::class);
        $this->deploymentConfig = $this->objectManager->get(DeploymentConfig::class);
    }

    protected function tearDown(): void
    {
        if (isset($this->connection)) {
            $this->clearArchive();
        }

        parent::tearDown();
    }

    /**
     * Smoke test for the harness itself: a real spawned worker boots the sandbox, reads the
     * config written to core_config_data, drains a queue row and logs the run under the
     * forwarded store and run ID.
     *
     * This ensures that this suite is executing against the integration test database and
     * not the database for a real Magento installation.
     */
    public function testPoolRunsSpawnedWorkerAgainstSandbox(): void
    {
        $this->warmUpChildProcess();

        $this->seedSuccessJob($this->storeId);

        $runId = 'spawn-' . uniqid();

        [$exitCodes, $output] = $this->runPool([$this->storeId], 1, $runId);

        $this->assertSame(
            0,
            $exitCodes[$this->storeId] ?? null,
            'The spawned worker must exit successfully. Output: ' . $output
        );
        $this->assertSame(
            0,
            $this->countJobsForStore($this->storeId),
            'The spawned worker must drain the seeded job. Output: ' . $output
        );

        $logRows = $this->fetchLogRowsForRun($runId);

        $this->assertCount(1, $logRows, 'The spawned worker must write a queue log row.');
        $this->assertSame($this->storeId, (int) $logRows[0]['store_id'], 'The log row must carry the worker store.');
        $this->assertGreaterThanOrEqual(
            1,
            (int) $logRows[0]['processed_jobs'],
            'The run must report the drained job.'
        );
    }

    /**
     * Every store's worker drains only its own rows, so two stores pending together are each
     * drained by their own spawned process.
     */
    public function testParallelWorkersDrainTheirOwnStores(): void
    {
        $this->warmUpChildProcess();

        $this->seedSuccessJob($this->storeId);
        $this->seedSuccessJob($this->secondStoreId);

        [$exitCodes, $output] = $this->runPool(
            [$this->storeId, $this->secondStoreId],
            2,
            'parallel-' . uniqid()
        );

        $this->assertSame(0, $exitCodes[$this->storeId] ?? null, 'The first store worker must succeed. ' . $output);
        $this->assertSame(0, $exitCodes[$this->secondStoreId] ?? null, 'The second store worker must succeed. ' . $output);
        $this->assertSame(0, $this->countJobsForStore($this->storeId), 'The first store must drain.');
        $this->assertSame(0, $this->countJobsForStore($this->secondStoreId), 'The second store must drain.');
    }

    /**
     * A worker scoped to one store must not claim another store's rows: they stay unclaimed
     * for that store's own worker.
     */
    public function testWorkerLeavesOtherStoresRowsUnclaimed(): void
    {
        $this->warmUpChildProcess();

        $this->seedSuccessJob($this->storeId);
        $this->seedSuccessJob($this->secondStoreId);

        [$exitCodes] = $this->runPool([$this->storeId], 1, 'unclaimed-' . uniqid());

        $this->assertSame(0, $exitCodes[$this->storeId] ?? null);
        $this->assertSame(0, $this->countJobsForStore($this->storeId), 'The requested store must drain.');

        $remainingRow = $this->connection->fetchRow(
            'SELECT store_id, pid, locked_at FROM algoliasearch_queue WHERE store_id = ?',
            [$this->secondStoreId]
        );

        $this->assertNotNull($remainingRow, 'The other store job must remain queued.');
        $this->assertNull($remainingRow['pid'], 'The other store job must stay unclaimed.');
        $this->assertNull($remainingRow['locked_at'], 'The other store job must stay unlocked.');
    }

    /**
     * A store whose queue lock is already held is skipped with a warning and a success exit
     * code, leaving its rows untouched; once the lock is released the next worker drains it.
     */
    public function testWorkerSkipsStoreWhoseLockIsHeld(): void
    {
        $this->warmUpChildProcess();

        $this->seedSuccessJob($this->secondStoreId);

        $lockName = $this->acquireStoreLock($this->secondStoreId);

        try {
            $heldRunId = 'held-' . uniqid();

            [$exitCodes, $output] = $this->runPool([$this->secondStoreId], 1, $heldRunId);

            $this->assertSame(
                0,
                $exitCodes[$this->secondStoreId] ?? null,
                'A store should skip when another process holds its lock. ' . $output
            );
            $this->assertStringContainsString('already being processed', $output);

            $row = $this->fetchJobRow($this->secondStoreId);
            $this->assertNotNull($row, 'The skipped store job must stay queued.');
            $this->assertNull($row['pid'], 'The skipped store job must stay unclaimed.');
            $this->assertSame(0, (int) $row['retries'], 'A skipped store job must not be retried.');
            $this->assertCount(0, $this->fetchLogRowsForRun($heldRunId), 'A skipped store must not log a run.');
        } finally {
            $this->releaseStoreLock($lockName);
        }

        $releasedRunId = 'released-' . uniqid();

        [$exitCodes] = $this->runPool([$this->secondStoreId], 1, $releasedRunId);

        $this->assertSame(0, $exitCodes[$this->secondStoreId] ?? null);
        $this->assertSame(0, $this->countJobsForStore($this->secondStoreId), 'The store must drain after release.');
        $this->assertCount(1, $this->fetchLogRowsForRun($releasedRunId));
    }

    /**
     * With a concurrency cap of one the pool must run workers strictly one after another:
     * the second store's run starts no earlier than the first store's run ends, and their
     * relayed output never interleaves.
     */
    public function testCapOfOneRunsWorkersOneAfterAnother(): void
    {
        $this->warmUpChildProcess();

        $this->seedSuccessJob($this->storeId);
        $this->seedSuccessJob($this->secondStoreId);

        $runId = 'cap-one-' . uniqid();

        [$exitCodes, $output] = $this->runPool([$this->storeId, $this->secondStoreId], 1, $runId);

        $this->assertSame(0, $exitCodes[$this->storeId] ?? null, $output);
        $this->assertSame(0, $exitCodes[$this->secondStoreId] ?? null, $output);

        $logRows = $this->fetchLogRowsForRun($runId);
        $this->assertCount(2, $logRows, 'Each sequential worker must log its own run.');

        $first = $logRows[0];
        $second = $logRows[1];

        $this->assertSame($this->storeId, (int) $first['store_id'], 'The first worker must drain the first store.');
        $this->assertSame(
            $this->secondStoreId,
            (int) $second['store_id'],
            'The second worker must only start after the first one finishes.'
        );
        $this->assertGreaterThanOrEqual(
            strtotime((string) $first['started']) + (int) $first['duration'],
            strtotime((string) $second['started']),
            'The second worker must not start before the first one finishes.'
        );

        $lines = $this->nonEmptyLines($output);
        $lastFirst = $this->lastIndexOfPrefix($lines, $this->labelPrefix($this->storeId));
        $firstSecond = $this->firstIndexOfPrefix($lines, $this->labelPrefix($this->secondStoreId));

        $this->assertNotFalse($lastFirst, 'The first worker must relay output. ' . $output);
        $this->assertNotFalse($firstSecond, 'The second worker must relay output. ' . $output);
        $this->assertLessThan(
            $firstSecond,
            $lastFirst,
            'A cap of one must not interleave the workers\' relayed output.'
        );
    }

    /**
     * A store whose job fails raises its retries, records the error and frees the row, while
     * the other store's worker still drains its own job and reports success.
     */
    public function testFailingWorkerDoesNotAffectOtherStores(): void
    {
        $this->warmUpChildProcess();

        // Seed bogus job
        $this->seedJob([
            'store_id' => $this->storeId,
            'class' => 'Algolia\AlgoliaSearch\Dummy\Class',
            'method' => 'buildIndexList',
            'data' => json_encode(['entityIds' => ['9']]),
        ]);
        $this->seedSuccessJob($this->secondStoreId);

        [$exitCodes, $output] = $this->runPool(
            [$this->storeId, $this->secondStoreId],
            2,
            'failing-' . uniqid()
        );

        $this->assertSame(1, $exitCodes[$this->storeId] ?? null, 'The failing store worker must exit non-zero. ' . $output);
        $this->assertSame(0, $exitCodes[$this->secondStoreId] ?? null, 'The healthy store worker must still succeed.');
        $this->assertSame(0, $this->countJobsForStore($this->secondStoreId), 'The healthy store must drain.');

        $failedRow = $this->fetchJobRow($this->storeId);
        $this->assertNotNull($failedRow, 'The failed job must stay queued for retries.');
        $this->assertSame(1, (int) $failedRow['retries'], 'The failed job must be retried once.');
        $this->assertNotEmpty($failedRow['error_log'], 'The failed job must record its error.');
        $this->assertNull($failedRow['pid'], 'The failed job must be released for a later retry.');

        $this->assertStringContainsString('Unauthorized job handler', $output);
        $this->assertStringContainsString('indexing job(s) failed for', $output);
    }

    /**
     * The orchestrator forwards one run ID to every worker, so all of a tick's queue log
     * rows correlate across stores.
     */
    public function testRunIdCorrelation(): void
    {
        $this->warmUpChildProcess();

        $this->seedSuccessJob($this->storeId);
        $this->seedSuccessJob($this->secondStoreId);

        $runId = 'correlate-' . uniqid();

        [$exitCodes] = $this->runPool([$this->storeId, $this->secondStoreId], 2, $runId);

        $this->assertSame(0, $exitCodes[$this->storeId] ?? null);
        $this->assertSame(0, $exitCodes[$this->secondStoreId] ?? null);

        $logRows = $this->fetchLogRowsForRun($runId);
        $this->assertCount(2, $logRows, 'Each worker must log under the forwarded run ID.');
        $this->assertEqualsCanonicalizing( //order doesn't matter
            [$this->storeId, $this->secondStoreId],
            array_map(static fn (array $row) => (int) $row['store_id'], $logRows)
        );

        foreach ($logRows as $logRow) {
            $this->assertGreaterThanOrEqual(1, (int) $logRow['processed_jobs']);
        }
    }

    /**
     * Relayed worker output must be routed through the reporter as complete, store-labelled
     * lines so a concurrent run stays readable.
     */
    public function testRelayedOutputIsPrefixed(): void
    {
        $this->warmUpChildProcess();

        $this->seedSuccessJob($this->storeId);

        [$exitCodes, $output] = $this->runPool([$this->storeId], 1, 'prefixed-' . uniqid());

        $this->assertSame(0, $exitCodes[$this->storeId] ?? null);

        $lines = $this->nonEmptyLines($output);
        $this->assertNotEmpty($lines, 'The worker must relay its output.');

        $prefix = $this->labelPrefix($this->storeId);

        foreach ($lines as $line) {
            $this->assertStringStartsWith($prefix, $line, 'Every relayed line must carry the store label prefix.');
        }

        $this->assertStringContainsStringIgnoringCase('jobs processed', $output);
    }

    // HELPER METHODS

    /**
     * Seeds a job whose handler is cheap and always succeeds for an existing store.
     */
    private function seedSuccessJob(int $storeId): void
    {
        $this->seedJob([
            'store_id' => $storeId,
            'class' => IndicesConfigurator::class,
            'method' => 'saveConfigurationToAlgolia',
            'data' => json_encode([]),
            'data_size' => 1,
        ]);
    }

    /**
     * @param int[] $storeIds
     *
     * @return array{0: array<int, int>, 1: string}
     */
    private function runPool(array $storeIds, int $maxProcesses, ?string $runId = null): array
    {
        $pool = $this->objectManager->create(WorkerProcessPool::class, [
            'workerProcessFactory' => $this->workerProcessFactory,
        ]);

        $output = new BufferedOutput();
        $reporter = $this->objectManager->create(ConsoleQueueReporter::class, ['output' => $output]);

        $exitCodes = $pool->run($storeIds, $maxProcesses, $reporter, $runId);

        return [$exitCodes, $output->fetch()];
    }

    /**
     * @return array<int, array{store_id: ?string, started: string, duration: string, processed_jobs: string}>
     */
    private function fetchLogRowsForRun(string $runId): array
    {
        return $this->connection->fetchAll(
            'SELECT store_id, started, duration, processed_jobs'
            . ' FROM algoliasearch_queue_log WHERE run_id = ? ORDER BY id',
            [$runId]
        );
    }

    // PREFIX INSPECTION

    private function labelPrefix(int $storeId): string
    {
        return '[' . $this->storeNameFetcher->getStoreLabel($storeId) . '] ';
    }

    /**
     * @return string[]
     */
    private function nonEmptyLines(string $output): array
    {
        return array_values(array_filter(
            preg_split('/\R/', $output) ?: [],
            static fn (string $line) => trim($line) !== ''
        ));
    }

    /**
     * @param string[] $lines
     */
    private function firstIndexOfPrefix(array $lines, string $prefix): int|false
    {
        foreach ($lines as $index => $line) {
            if (str_starts_with($line, $prefix)) {
                return $index;
            }
        }

        return false;
    }

    /**
     * @param string[] $lines
     */
    private function lastIndexOfPrefix(array $lines, string $prefix): int|false
    {
        $found = false;

        foreach ($lines as $index => $line) {
            if (str_starts_with($line, $prefix)) {
                $found = $index;
            }
        }

        return $found;
    }

    // DB LOCKING

    /**
     * Holds the worker's store lock from this process.
     *
     * The integration framework replaces LockManagerInterface with a no-op DummyLocker, so the
     * lock is taken directly on this process's DB connection, using the same name the child's
     * Database lock backend builds.
     */
    private function acquireStoreLock(int $storeId): string
    {
        $databaseName = (string) $this->deploymentConfig->get('db/connection/default/dbname');
        $prefix = $databaseName !== '' ? $databaseName . '|' : '';
        $lockName = ExpressionConverter::shortenEntityName(
            $prefix . QueueWorker::STORE_LOCK_NAME_PREFIX . $storeId,
            $prefix
        );

        $acquired = (bool) $this->connection->query('SELECT GET_LOCK(?, 0)', [$lockName])->fetchColumn();

        $this->assertTrue($acquired, 'The test process must acquire the store lock before spawning the worker.');

        return $lockName;
    }

    private function releaseStoreLock(string $lockName): void
    {
        $this->connection->query('SELECT RELEASE_LOCK(?)', [$lockName]);
    }

    private function clearArchive(): void
    {
        $this->connection->query('DELETE FROM algoliasearch_queue_archive');
    }

    // WARMER

    /**
     * Boots one child to completion before the pool cases, populating the sandbox generated
     * code so concurrently spawned workers do not race on cold-start code generation.
     *
     * No jobs are actually intended to be processed by this execution.
     */
    private function warmUpChildProcess(): void
    {
        if (self::$childWarmedUp) {
            return;
        }

        self::$childWarmedUp = true;

        $worker = $this->workerProcessFactory->create($this->storeId);
        $worker->start();

        $output = [];
        while ($worker->isRunning()) {
            $output = [...$output, ...$worker->readLines()];
            usleep(100000);
        }
        $output = [...$output, ...$worker->readLines()];

        $this->assertSame(
            0,
            $worker->getEffectiveExitCode(),
            'Warmup worker failed: ' . implode("\n", $output)
        );
    }
}
