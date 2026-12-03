<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue;

use Algolia\AlgoliaSearch\Helper\Configuration\QueueHelper;
use Algolia\AlgoliaSearch\Model\IndexMover;
use Algolia\AlgoliaSearch\Model\IndicesConfigurator;
use Algolia\AlgoliaSearch\Model\Queue;
use Algolia\AlgoliaSearch\Service\Product\IndexBuilder as ProductIndexBuilder;
use Magento\Framework\Exception\NoSuchEntityException;
use RuntimeException;

/**
 * Tests failure semantics - i.e. one store's failing job must never suppress another
 * store's moveIndex job, and retries stay scoped to the failing store.
 *
 * @magentoDataFixture Algolia_AlgoliaSearch::Test/Integration/_files/second_website_with_two_stores_and_products.php
 *
 * @magentoDbIsolation disabled
 *
 * @magentoAppIsolation enabled
 */
class FailureIsolationTest extends QueueTestCase
{
    private Queue $queue;

    private int $secondStoreId;

    protected function setUp(): void
    {
        parent::setUp();

        $this->setConfig(QueueHelper::IS_ACTIVE, '1');

        $this->queue = $this->objectManager->create(Queue::class);

        $this->secondStoreId = $this->configureSecondStore();
    }

    /**
     * Scenario: Store A's full reindex job fails, and store B's moveIndex job - seeded
     * after it - must still run and promote B's marker record to its production index.
     */
    public function testFailedStoreDoesNotSuppressOtherStoresMoveIndex(): void
    {
        $this->setConfig(QueueHelper::USE_TMP_INDEX, '1');

        [$tmpIndexOptions, $productionIndexOptions, $markerId] = $this->seedTmpMarker($this->secondStoreId);

        // Seed failed job first so it keeps the lower job_id and is fetched before B's moveIndex job
        $failedStoreId = $this->seedFailingJob();
        $this->seedJob([
            'store_id' => $this->secondStoreId,
            'class' => IndexMover::class,
            'method' => Queue::MOVE_INDEX_METHOD_NAME,
            'data' => json_encode([
                'tmpIndexName' => $tmpIndexOptions->getIndexName(),
                'indexName' => $productionIndexOptions->getIndexName(),
            ]),
            'is_full_reindex' => 0,
        ]);

        $runId = 'run-' . uniqid();
        $this->queue->runCron(force: true, runId: $runId);

        $failedRow = $this->fetchJobRow($failedStoreId);
        $this->assertNotNull($failedRow, 'The failing store job must be preserved for retries.');
        $this->assertSame(1, (int) $failedRow['retries']);
        $this->assertNotEmpty($failedRow['error_log']);
        $this->assertStringContainsString(
            "The store that was requested wasn't found. Verify the store and try again",
            $failedRow['error_log']
        );
        $this->assertNull($failedRow['pid']);

        $this->assertSame(0, $this->countMoveIndexJobs(), 'Store B moveIndex job must have been processed.');
        $this->waitForObject(
            $productionIndexOptions,
            $markerId,
            'Marker object was not promoted to the production index.'
        );

        // Inspect the non-existent store log
        $logRow = $this->connection->fetchRow(
            'SELECT run_id, store_id FROM algoliasearch_queue_log ORDER BY id DESC LIMIT 1'
        );
        $this->assertSame($runId, $logRow['run_id']);
        $this->assertNull($logRow['store_id'], 'A store-agnostic run must not stamp a store on its log row.');
    }

    /**
     * With the temporary index disabled, a failure for one store must neither create
     * moveIndex jobs nor stop another store's job from draining, and the failed job must
     * stay retryable.
     */
    public function testTmpOffFailureDoesNotInterfereAcrossStores(): void
    {
        $this->setConfig(QueueHelper::USE_TMP_INDEX, '0');

        $failedStoreId = $this->seedFailingJob();
        $this->seedJob([
            'store_id' => $this->secondStoreId,
            'class' => IndicesConfigurator::class,
            'method' => 'saveConfigurationToAlgolia',
            'data' => json_encode([]),
            'data_size' => 1,
            'is_full_reindex' => 0,
        ]);

        $this->assertSame(0, $this->countMoveIndexJobs(), 'No moveIndex job must be seeded with tmp index off.');

        $this->queue->runCron(force: true);

        $failedRow = $this->fetchJobRow($failedStoreId);
        $this->assertNotNull($failedRow, 'The failing store job must be preserved for retries.');
        $this->assertSame(1, (int) $failedRow['retries']);
        $this->assertNotEmpty($failedRow['error_log']);
        $this->assertStringContainsString(
            "The store that was requested wasn't found. Verify the store and try again",
            $failedRow['error_log']
        );
        $this->assertNull($failedRow['pid']);

        $this->assertSame(0, $this->countJobsForStore($this->secondStoreId), 'The healthy store job must be drained.');
        $this->assertSame(0, $this->countMoveIndexJobs(), 'No moveIndex job must be enqueued with tmp index off.');

        $this->queue->runCron(force: true);

        $failedRow = $this->fetchJobRow($failedStoreId);
        $this->assertNotNull($failedRow);
        $this->assertSame(2, (int) $failedRow['retries'], 'A failed job must stay in the queue and be retried.');
    }

    private function nonexistentStoreId(): int
    {
        foreach (range(900, 999) as $candidate) {
            try {
                $this->storeRepository->getById($candidate);
            } catch (NoSuchEntityException) {
                return $candidate;
            }
        }

        throw new RuntimeException('Every candidate store ID is in use.');
    }

    /**
     * Seed a job for a non existent store and return the associated ID
     *
     * @return int a nonexistent store ID
     */
    private function seedFailingJob(): int
    {
        $failedStoreId = $this->nonexistentStoreId();
        $this->seedJob([
            'store_id' => $failedStoreId,
            'class' => ProductIndexBuilder::class,
            'method' => 'buildIndexList',
            'data' => json_encode(['entityIds' => ['9']]),
            'is_full_reindex' => 1,
        ]);

        return $failedStoreId;
    }

    private function countMoveIndexJobs(): int
    {
        return $this->countJobs([
            'class' => IndexMover::class,
            'method' => Queue::MOVE_INDEX_METHOD_NAME,
        ]);
    }
}
