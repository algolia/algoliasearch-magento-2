<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue;

use Algolia\AlgoliaSearch\Api\Data\IndexOptionsInterface;
use Algolia\AlgoliaSearch\Api\SearchClientProviderInterface;
use Algolia\AlgoliaSearch\Helper\ConfigHelper;
use Algolia\AlgoliaSearch\Helper\Configuration\QueueHelper;
use Algolia\AlgoliaSearch\Model\IndexMover;
use Algolia\AlgoliaSearch\Model\IndicesConfigurator;
use Algolia\AlgoliaSearch\Model\Queue;
use Algolia\AlgoliaSearch\Service\AlgoliaConnector;
use Algolia\AlgoliaSearch\Service\Index\IndexNameFetcher;
use Algolia\AlgoliaSearch\Service\Index\IndexOptionsBuilder;
use Algolia\AlgoliaSearch\Service\SendStrategyResolver;
use Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue\Stub\ThrottlingAlgoliaConnector;
use Magento\Framework\Message\ManagerInterface;
use Magento\Store\Api\Data\StoreInterface;
use Magento\TestFramework\ObjectManager as TestFrameworkObjectManager;
use Symfony\Component\Console\Output\ConsoleOutput;
use Throwable;

/**
 * Tests backpressure - i.e. workers degrade visibly rather than silently when Algolia throttles a store.
 *
 * @magentoDataFixture Algolia_AlgoliaSearch::Test/Integration/_files/second_website_with_two_stores_and_products.php
 *
 * @magentoDbIsolation disabled
 *
 * @magentoAppIsolation enabled
 */
class RateLimitDegradationTest extends QueueTestCase
{
    private Queue $queue;

    private int $throttledStoreId;

    private int $healthyStoreId;

    private ?ThrottlingAlgoliaConnector $throttlingConnector = null;

    private ?AlgoliaConnector $originalConnector = null;

    protected function setUp(): void
    {
        parent::setUp();

        $this->connection->query('DELETE FROM algoliasearch_queue_archive');

        $this->setConfig(QueueHelper::IS_ACTIVE, '1');
        $this->setConfig(QueueHelper::USE_TMP_INDEX, '0');

        $this->throttledStoreId = (int) $this->storeRepository->get('default')->getId();

        $secondStore = $this->storeRepository->get('fixture_second_store');
        $this->healthyStoreId = (int) $secondStore->getId();
        $this->configureStore($secondStore);
    }

    protected function tearDown(): void
    {
        if ($this->throttlingConnector !== null && $this->originalConnector !== null) {
            $this->getTestObjectManager()->addSharedInstance(
                $this->originalConnector,
                AlgoliaConnector::class
            );
        }

        if (isset($this->connection)) {
            $this->connection->query('DELETE FROM algoliasearch_queue_archive');
        }

        parent::tearDown();
    }

    /**
     * A transient throttle (one failing run) must be absorbed by the retry: the promotion job stays
     * in the queue with retries incremented, then completes on the next run, while another store
     * promotes its own index unaffected.
     */
    public function testTransientRateLimitIsAbsorbedByRetries(): void
    {
        $stub = $this->installThrottlingConnector([$this->throttledStoreId => 1]);

        [$throttledTmp, $throttledProd, $throttledMarker] = $this->seedTmpMarker($this->throttledStoreId);
        [$healthyTmp, $healthyProd, $healthyMarker] = $this->seedTmpMarker($this->healthyStoreId);

        $this->seedMoveIndexJob($this->throttledStoreId, $throttledTmp, $throttledProd);
        $this->seedMoveIndexJob($this->healthyStoreId, $healthyTmp, $healthyProd);

        $this->runQueue();

        $this->assertGreaterThan(
            0,
            $stub->invocationCount,
            'ThrottlingAlgoliaConnector was never reached: addSharedInstance did not replace the connector used by job execution.'
        );
        $this->assertGreaterThan(
            0,
            $stub->throttledCount,
            'The throttled store never exercised the stub: the job execution path bypassed the replaced connector.'
        );

        $failedRow = $this->fetchJobRow($this->throttledStoreId);
        $this->assertNotNull($failedRow, 'A throttled job must be preserved for retries.');
        $this->assertSame(1, (int) $failedRow['retries']);
        $this->assertStringContainsString('Throttled by test stub', (string) $failedRow['error_log']);
        $this->assertNull($failedRow['pid'], 'A failed job must be released for the next run.');

        $this->assertSame(
            0,
            $this->countJobsForStore($this->healthyStoreId),
            'The healthy store must drain despite the throttled store.'
        );
        $this->waitForObject($healthyProd, $healthyMarker, 'The healthy store promotion must not be suppressed.');

        $this->runQueue();

        $this->assertSame(
            0,
            $this->countJobsForStore($this->throttledStoreId),
            'A transient rate limit must be absorbed by the retry.'
        );
        $this->waitForObject($throttledProd, $throttledMarker, 'The retried promotion must complete.');
    }

    /**
     * A throttle that never clears must fail loudly: the run reports the failure, the exhausted
     * job is archived with its error log on the next tick (not silently dropped), and other stores
     * still drain.
     */
    public function testSustainedRateLimitFailsLoudly(): void
    {
        $this->setConfig(QueueHelper::RETRY_LIMIT, '1');

        $stub = $this->installThrottlingConnector([$this->throttledStoreId => PHP_INT_MAX]);

        $throttledTmp = $this->getIndexOptions('products', $this->throttledStoreId, true);
        $throttledProd = $this->getIndexOptions('products', $this->throttledStoreId, false);
        [$healthyTmp, $healthyProd, $healthyMarker] = $this->seedTmpMarker($this->healthyStoreId);

        $this->seedMoveIndexJob($this->throttledStoreId, $throttledTmp, $throttledProd, maxRetries: 1);
        $this->seedMoveIndexJob($this->healthyStoreId, $healthyTmp, $healthyProd);

        $firstRun = $this->runQueue();

        $this->assertGreaterThan(
            0,
            $stub->throttledCount,
            'The throttled store never exercised the stub: the job execution path bypassed the replaced connector.'
        );

        $failedRow = $this->fetchJobRow($this->throttledStoreId);
        $this->assertNotNull($failedRow, 'A throttled job must be preserved for retries.');
        $this->assertSame(1, (int) $failedRow['retries']);
        $this->assertStringContainsString('Throttled by test stub', (string) $failedRow['error_log']);
        $this->assertGreaterThan(
            0,
            $firstRun->getNoOfFailedJobs($this->throttledStoreId),
            'The run must report the failed store.'
        );

        $this->assertSame(
            0,
            $this->countJobsForStore($this->healthyStoreId),
            'The healthy store must drain despite the sustained throttle.'
        );
        $this->waitForObject($healthyProd, $healthyMarker, 'The healthy store promotion must not be suppressed.');

        $this->runQueue();

        $this->assertSame(
            0,
            $this->countJobsForStore($this->throttledStoreId),
            'An exhausted job must leave the live queue on the next tick.'
        );

        $archivedRow = $this->fetchLatestArchiveRow();
        $this->assertNotNull($archivedRow, 'An exhausted failure must be archived instead of silently dropped.');
        $this->assertSame(IndexMover::class, $archivedRow['class']);
        $this->assertSame(0, (int) $archivedRow['success'], 'An exhausted job must be archived as a failure.');
        $this->assertSame(1, (int) $archivedRow['retries']);
        $this->assertNotEmpty($archivedRow['error_log'], 'The archived failure must retain its error log.');
    }

    /**
     * Represents one worker tick.
     *
     * A new Queue instance is created intentionally because the orchestrator dispatches every
     * tick (per store) in a fresh process, so the in-memory failure bucket must not leak into
     * the next tick.
     */
    private function runQueue(): Queue
    {
        $this->queue = $this->objectManager->create(Queue::class);
        $this->queue->runCron(force: true);

        return $this->queue;
    }

    private function seedMoveIndexJob(
        int $storeId,
        IndexOptionsInterface $tmpIndexOptions,
        IndexOptionsInterface $productionIndexOptions,
        int $maxRetries = 3
    ): void {
        $this->seedJob([
            'store_id' => $storeId,
            'class' => IndexMover::class,
            'method' => Queue::MOVE_INDEX_METHOD_NAME,
            'data' => json_encode([
                'tmpIndexName' => $tmpIndexOptions->getIndexName(),
                'indexName' => $productionIndexOptions->getIndexName(),
            ]),
            'max_retries' => $maxRetries,
            'is_full_reindex' => 0,
        ]);
    }

    /**
     * Reset both index generations for a store and put one marker record in the temporary index,
     * so a successful promotion is observable in the production index.
     *
     * @return array{0: IndexOptionsInterface, 1: IndexOptionsInterface, 2: string} tmp, production, marker ID
     */
    private function seedTmpMarker(int $storeId): array
    {
        $tmpIndexOptions = $this->getIndexOptions('products', $storeId, true);
        $productionIndexOptions = $this->getIndexOptions('products', $storeId, false);

        $markerId = 'mage-1735-ratelimit-' . $storeId . '-' . uniqid();
        $this->algoliaConnector->deleteIndex($productionIndexOptions);
        $this->algoliaConnector->deleteIndex($tmpIndexOptions);
        $this->algoliaConnector->saveObjects($tmpIndexOptions, [['objectID' => $markerId, 'marker' => true]]);
        $this->algoliaConnector->waitLastTask($storeId);

        return [$tmpIndexOptions, $productionIndexOptions, $markerId];
    }

    private function waitForObject(
        IndexOptionsInterface $indexOptions,
        string $objectId,
        string $failureMessage,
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

        $this->fail($failureMessage . ($lastError !== null ? ': ' . $lastError->getMessage() : ''));
    }

    /**
     * @return array{class: string, method: string, retries: string, success: string, error_log: string}|null
     */
    private function fetchLatestArchiveRow(): ?array
    {
        $row = $this->connection->fetchRow(
            'SELECT class, method, retries, success, error_log'
            . ' FROM algoliasearch_queue_archive ORDER BY archive_id DESC LIMIT 1'
        );

        return $row ?: null;
    }

    /**
     * @param array<int, int> $failuresByStore store ID => number of runs that should fail
     */
    private function installThrottlingConnector(array $failuresByStore): ThrottlingAlgoliaConnector
    {
        $this->originalConnector = $this->algoliaConnector;

        $stub = new ThrottlingAlgoliaConnector(
            $this->objectManager->get(ConfigHelper::class),
            $this->objectManager->get(ManagerInterface::class),
            $this->objectManager->get(ConsoleOutput::class),
            $this->objectManager->get(SearchClientProviderInterface::class),
            $this->objectManager->get(IndexNameFetcher::class),
            $this->objectManager->get(IndexOptionsBuilder::class),
            $this->objectManager->get(SendStrategyResolver::class)
        );
        $stub->throttleStores($failuresByStore);

        $this->throttlingConnector = $stub;

        $objectManager = $this->getTestObjectManager();
        $objectManager->addSharedInstance($stub, AlgoliaConnector::class);
        // The handlers may have been resolved (capturing the original connector) before the stub
        // was installed. Drop them so job execution rebuilds them against the stub.
        $objectManager->removeSharedInstance(IndexMover::class);
        $objectManager->removeSharedInstance(IndicesConfigurator::class);

        return $stub;
    }

    /**
     * Narrows return type of ObjectManagerInterface to expose shared instance methods
     */
    private function getTestObjectManager(): TestFrameworkObjectManager
    {
        /** @var TestFrameworkObjectManager */
        return $this->objectManager;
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
}
