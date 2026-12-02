<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue;

use Algolia\AlgoliaSearch\Api\Data\IndexOptionsInterface;
use Algolia\AlgoliaSearch\Helper\ConfigHelper;
use Algolia\AlgoliaSearch\Test\Integration\TestCase;
use Magento\Framework\App\ResourceConnection;
use Magento\Framework\DB\Adapter\AdapterInterface;
use Magento\Store\Api\Data\StoreInterface;
use Magento\Store\Api\StoreRepositoryInterface;
use Throwable;

abstract class QueueTestCase extends TestCase
{
    protected const SECOND_STORE_CODE = 'fixture_second_store';

    protected AdapterInterface $connection;

    protected StoreRepositoryInterface $storeRepository;

    protected function setUp(): void
    {
        parent::setUp();

        /** @var ResourceConnection $resource */
        $resource = $this->objectManager->get(ResourceConnection::class);
        $this->connection = $resource->getConnection();
        $this->storeRepository = $this->objectManager->get(StoreRepositoryInterface::class);

        // run as a safety measure in case prior tests error out without tearDown
        $this->clearQueueTable();
    }

    protected function tearDown(): void
    {
        if (isset($this->connection)) {
            $this->clearQueueTable();
        }

        parent::tearDown();
    }

    protected function clearQueueTable(): void
    {
        $this->connection->query('TRUNCATE TABLE algoliasearch_queue');
    }

    /**
     * Seeds a test job into the queue.
     *
     * The store_id column is always written explicitly (not only inside the payload JSON):
     * MAGE-1742 will make the column the source of truth for claiming, so the claim tests
     * must not depend on the payload fallback in Job::prepare().
     *
     * @param array $overrides column values on top of a valid buildIndexList job; pass
     *                         'store_id' => null for a legacy store-agnostic row
     */
    protected function seedJob(array $overrides = []): void
    {
        $storeId = array_key_exists('store_id', $overrides) ? $overrides['store_id'] : 1;

        $row = array_merge([
            'created' => '2017-09-01 12:00:00',
            'pid' => null,
            'class' => \Algolia\AlgoliaSearch\Service\Category\IndexBuilder::class,
            'method' => 'buildIndexList',
            'data' => json_encode(['storeId' => (string) $storeId, 'entityIds' => ['9', '22']]),
            'max_retries' => 3,
            'retries' => 0,
            'error_log' => '',
            'data_size' => 2,
            'store_id' => $storeId,
            'is_full_reindex' => 0,
        ], $overrides);

        $this->connection->insert('algoliasearch_queue', $row);
    }

    /**
     * Raw queue rows as the DB stores them, ordered by insertion. Used to assert on the
     * claim side effects (pid and locked_at stamping) rather than on in-memory job objects,
     * which mirror the same values.
     *
     * @return array<int, array{job_id: string, store_id: ?string, pid: ?string, locked_at: ?string}>
     */
    protected function fetchQueueRows(): array
    {
        return $this->connection->query(
            'SELECT job_id, store_id, pid, locked_at FROM algoliasearch_queue ORDER BY job_id'
        )->fetchAll();
    }

    /**
     * Fetch the first job row found for a given store.
     *
     * @return array{retries: string, error_log: string, pid: null|string}|null
     */
    protected function fetchJobRow(int $storeId): ?array
    {
        $row = $this->connection->fetchRow(
            'SELECT retries, error_log, pid FROM algoliasearch_queue WHERE store_id = ?',
            [$storeId]
        );

        return $row ?: null;
    }

    /**
     * @param array<string, string|int> $criteria column => value, ANDed together
     */
    protected function countJobs(array $criteria = []): int
    {
        $select = $this->connection->select()->from('algoliasearch_queue', 'COUNT(*)');

        foreach ($criteria as $column => $value) {
            $select->where($column . ' = ?', $value);
        }

        return (int) $this->connection->fetchOne($select);
    }

    protected function countJobsForStore(int $storeId): int
    {
        return $this->countJobs(['store_id' => $storeId]);
    }

    /**
     * Configures Algolia credentials for a second fixture's store and returns its ID.
     */
    protected function configureSecondStore(): int
    {
        $store = $this->storeRepository->get(self::SECOND_STORE_CODE);
        $this->configureStore($store);

        return (int) $store->getId();
    }

    /**
     * Reuse existing creds as the default store for testing queue behaviors.
     *
     * @see \Algolia\AlgoliaSearch\Test\Integration\Indexing\MultiStoreTestCase
     *      for more complex use cases where credentials can vary.
     */
    protected function configureStore(StoreInterface $store): void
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

    /**
     * Used for validating temp indexing scenarios (where the temp index is eventually published to production).
     *
     * Reset both index generations for a store and put one marker record in the temporary index,
     * so a successful promotion is observable in the production index.
     *
     * @return array{0: IndexOptionsInterface, 1: IndexOptionsInterface, 2: string} tmp, production, marker ID
     * @throws \Algolia\AlgoliaSearch\Exceptions\AlgoliaException
     * @throws \Algolia\AlgoliaSearch\Exceptions\ExceededRetriesException
     * @throws \Magento\Framework\Exception\NoSuchEntityException
     */
    protected function seedTmpMarker(int $storeId, string $entity = 'products'): array
    {
        $tmpIndexOptions = $this->getIndexOptions($entity, $storeId, true);
        $productionIndexOptions = $this->getIndexOptions($entity, $storeId, false);

        $markerId = 'queue-test-marker-' . $storeId . '-' . uniqid();
        $this->algoliaConnector->deleteIndex($productionIndexOptions);
        $this->algoliaConnector->deleteIndex($tmpIndexOptions);
        $this->algoliaConnector->saveObjects($tmpIndexOptions, [['objectID' => $markerId, 'marker' => true]]);
        $this->algoliaConnector->waitLastTask($storeId);

        return [$tmpIndexOptions, $productionIndexOptions, $markerId];
    }

    /**
     * Used to help assert that a marker object arrives in the destination index.
     */
    protected function waitForObject(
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

        $this->fail(
            $failureMessage
            . ' (waited ' . $timeoutSeconds . 's for object ' . $objectId . ')'
            . ($lastError !== null ? ': ' . $lastError->getMessage() : '')
        );
    }
}
