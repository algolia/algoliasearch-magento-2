<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue;

use Algolia\AlgoliaSearch\Model\IndicesConfigurator;
use Algolia\AlgoliaSearch\Model\Queue\Output\ConsoleQueueReporter;
use Algolia\AlgoliaSearch\Model\Queue\WorkerProcessPool;
use Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue\Stub\SandboxWorkerProcessFactory;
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

    private int $storeId;

    protected function setUp(): void
    {
        parent::setUp();

        $this->setupChildConfig();

        $this->storeId = (int) $this->storeRepository->get('default')->getId();
        $this->workerProcessFactory = $this->objectManager->create(SandboxWorkerProcessFactory::class);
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

        $this->seedJob([
            'store_id' => $this->storeId,
            'class' => IndicesConfigurator::class,
            'method' => 'saveConfigurationToAlgolia',
            'data' => json_encode([]),
            'data_size' => 1,
        ]);

        $runId = 'spawn-' . uniqid();

        [$exitCodes, $output] = $this->runPool([$this->storeId], 1, $runId);

        $this->assertSame(
            [$this->storeId => 0],
            $exitCodes,
            'The spawned worker must exit successfully. Output: ' . $output
        );
        $this->assertSame(
            0,
            $this->countJobsForStore($this->storeId),
            'The spawned worker must drain the seeded job. Output: ' . $output
        );

        $logRow = $this->connection->fetchRow(
            'SELECT store_id, run_id, processed_jobs FROM algoliasearch_queue_log WHERE run_id = ?',
            [$runId]
        );

        $this->assertNotNull($logRow, 'The spawned worker must write a queue log row.');
        $this->assertSame($this->storeId, (int) $logRow['store_id'], 'The log row must carry the worker store.');
        $this->assertSame($runId, $logRow['run_id'], 'The log row must carry the forwarded run ID.');
        $this->assertGreaterThanOrEqual(1, (int) $logRow['processed_jobs'], 'The run must report the drained job.');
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
