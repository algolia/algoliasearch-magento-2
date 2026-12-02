<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue;

use Algolia\AlgoliaSearch\Api\Data\IndexOptionsInterface;
use Algolia\AlgoliaSearch\Helper\ConfigHelper;
use Algolia\AlgoliaSearch\Helper\Configuration\QueueHelper;
use Algolia\AlgoliaSearch\Model\IndexMover;
use Algolia\AlgoliaSearch\Model\IndicesConfigurator;
use Algolia\AlgoliaSearch\Model\Queue;
use Algolia\AlgoliaSearch\Service\Product\IndexBuilder as ProductIndexBuilder;
use Magento\Framework\Exception\NoSuchEntityException;
use Magento\Store\Api\Data\StoreInterface;
use Magento\Store\Api\StoreRepositoryInterface;
use RuntimeException;
use Throwable;

/**
 * Tests backpressure and failure semantics - one store's failing job must never suppress another
 * store's moveIndex job (CR-11644 regression), and retries stay scoped to the failing store.
 *
 * @magentoDataFixture Algolia_AlgoliaSearch::Test/Integration/_files/second_website_with_two_stores_and_products.php
 *
 * @magentoDbIsolation disabled
 *
 * @magentoAppIsolation enabled
 */
class FailureIsolationTest extends QueueTestCase
{
    private const string MOVE_METHOD = 'moveIndexWithSetSettings';

    private StoreRepositoryInterface $storeRepository;

    private Queue $queue;

    private int $secondStoreId;

    protected function setUp(): void
    {
        parent::setUp();

        $this->setConfig(QueueHelper::IS_ACTIVE, '1');

        $this->storeRepository = $this->objectManager->get(StoreRepositoryInterface::class);
        $this->queue = $this->objectManager->create(Queue::class);

        $secondStore = $this->storeRepository->get('fixture_second_store');
        $this->secondStoreId = (int) $secondStore->getId();

        $this->configureStore($secondStore);

        $this->clearQueueTable();
    }

    protected function tearDown(): void
    {
        $this->clearQueueTable();

        parent::tearDown();
    }

    /**
     * Scenario: Store A's full reindex job fails, and store B's moveIndex job - seeded
     * after it - must still run and promote B's marker record to its production index.
     */
    public function testFailedStoreDoesNotSuppressOtherStoresMoveIndex(): void
    {
        $this->setConfig(QueueHelper::USE_TMP_INDEX, '1');

        $failedStoreId = $this->nonexistentStoreId();

        $tmpIndexOptions = $this->getIndexOptions('products', $this->secondStoreId, true);
        $productionIndexOptions = $this->getIndexOptions('products', $this->secondStoreId, false);

        // Add a marker object in the temp index - should arrive in prod
        $markerId = 'mage-1735-marker-' . uniqid();
        $this->algoliaConnector->deleteIndex($productionIndexOptions);
        $this->algoliaConnector->deleteIndex($tmpIndexOptions);
        $this->algoliaConnector->saveObjects($tmpIndexOptions, [['objectID' => $markerId, 'marker' => true]]);
        $this->algoliaConnector->waitLastTask($this->secondStoreId);

        // Seed failed job first so it keeps the lower job_id and is fetched before B's moveIndex job
        $this->seedJob([
            'store_id' => $failedStoreId,
            'class' => ProductIndexBuilder::class,
            'method' => 'buildIndexList',
            'data' => json_encode(['entityIds' => ['9']]),
            'is_full_reindex' => 1,
        ]);
        $this->seedJob([
            'store_id' => $this->secondStoreId,
            'class' => IndexMover::class,
            'method' => self::MOVE_METHOD,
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
        $this->assertNull($failedRow['pid']);

        $this->assertSame(0, $this->countMoveIndexJobs(), 'Store B moveIndex job must have been processed.');
        $this->waitForObject($productionIndexOptions, $markerId);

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

        $failedStoreId = $this->nonexistentStoreId();

        $this->seedJob([
            'store_id' => $failedStoreId,
            'class' => ProductIndexBuilder::class,
            'method' => 'buildIndexList',
            'data' => json_encode(['entityIds' => ['9']]),
            'is_full_reindex' => 1,
        ]);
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
        $this->assertNull($failedRow['pid']);

        $this->assertSame(0, $this->countJobsForStore($this->secondStoreId), 'The healthy store job must be drained.');
        $this->assertSame(0, $this->countMoveIndexJobs(), 'No moveIndex job must be enqueued with tmp index off.');

        $this->queue->runCron(force: true);

        $failedRow = $this->fetchJobRow($failedStoreId);
        $this->assertNotNull($failedRow);
        $this->assertSame(2, (int) $failedRow['retries'], 'A failed job must stay in the queue and be retried.');
    }

    private function configureStore(StoreInterface $store): void
    {
        $settings = [
            ConfigHelper::APPLICATION_ID => getenv('ALGOLIA_APPLICATION_ID'),
            ConfigHelper::SEARCH_ONLY_API_KEY => getenv('ALGOLIA_SEARCH_KEY'),
            ConfigHelper::API_KEY => getenv('ALGOLIA_API_KEY'),
            ConfigHelper::INDEX_PREFIX => $this->indexPrefix,
        ];

        foreach ($settings as $path => $value) {
            $this->setConfig($path, $value, scopeCode: $store->getCode());
        }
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
     * @return array{retries: string, error_log: string, pid: null|string}|null
     */
    private function fetchJobRow(int $storeId): ?array
    {
        $row = $this->connection->fetchRow(
            'SELECT retries, error_log, pid FROM algoliasearch_queue WHERE store_id = ?',
            [$storeId]
        );

        return $row ?: null;
    }

    private function countJobsForStore(int $storeId): int
    {
        return (int) $this->connection->fetchOne(
            'SELECT COUNT(*) FROM algoliasearch_queue WHERE store_id = ?',
            [$storeId]
        );
    }

    private function countMoveIndexJobs(): int
    {
        return (int) $this->connection->fetchOne(
            'SELECT COUNT(*) FROM algoliasearch_queue WHERE class = ? AND method = ?',
            [IndexMover::class, self::MOVE_METHOD]
        );
    }

    private function waitForObject(
        IndexOptionsInterface $indexOptions,
        string $objectId,
        int $timeoutSeconds = 30
    ): void {
        $deadline = time() + $timeoutSeconds;
        $lastError = null;

        do {
            try {
                $response = $this->algoliaConnector->getObjects($indexOptions, [$objectId]);
                foreach ($response['results'] ?? [] as $result) {
                    if (isset($result['objectID']) && $result['objectID'] === $objectId) {
                        return;
                    }
                }
            } catch (Throwable $e) {
                $lastError = $e;
            }

            sleep(1);
        } while (time() < $deadline);

        $this->fail(
            'Marker object was not promoted to the production index within ' . $timeoutSeconds . 's'
            . ($lastError !== null ? ': ' . $lastError->getMessage() : '')
        );
    }
}
