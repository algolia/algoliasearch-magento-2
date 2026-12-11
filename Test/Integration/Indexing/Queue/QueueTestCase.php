<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue;

use Algolia\AlgoliaSearch\Api\Data\IndexOptionsInterface;
use Algolia\AlgoliaSearch\Helper\ConfigHelper;
use Algolia\AlgoliaSearch\Helper\Configuration\QueueHelper;
use Algolia\AlgoliaSearch\Model\IndexMover;
use Algolia\AlgoliaSearch\Model\IndicesConfigurator;
use Algolia\AlgoliaSearch\Model\Queue;
use Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue\Stub\SandboxWorkerProcessFactory;
use Algolia\AlgoliaSearch\Test\Integration\TestCase;
use Magento\Framework\App\Cache\TypeListInterface;
use Magento\Framework\App\ResourceConnection;
use Magento\Framework\DB\Adapter\AdapterInterface;
use Magento\Store\Api\Data\StoreInterface;
use Magento\Store\Api\StoreRepositoryInterface;
use RuntimeException;
use Throwable;

abstract class QueueTestCase extends TestCase
{
    protected const string SECOND_STORE_CODE = 'fixture_second_store';

    protected const string CHILD_CONFIG_SCOPE = 'default';

    protected const int CHILD_CONFIG_SCOPE_ID = 0;

    /**
     * Config rows written for spawned children, kept static so a leaked row from a failed
     * test is cleaned by the next test's setUp in the same process.
     *
     * @var array<string, array{path: string, scope: string, scope_id: int}>
     */
    protected static array $childConfigRows = [];

    private static bool $childWarmedUp = false;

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
        $this->clearChildConfig();
    }

    protected function tearDown(): void
    {
        if (isset($this->connection)) {
            $this->clearQueueTable();
            $this->clearChildConfig();
        }

        parent::tearDown();
    }

    protected function clearQueueTable(): void
    {
        $this->connection->query('TRUNCATE TABLE algoliasearch_queue');
    }

    protected function clearArchive(): void
    {
        $this->connection->query('DELETE FROM algoliasearch_queue_archive');
    }

    /**
     * Writes a config value where a spawned child will read it.
     *
     * The sandbox config cache is enabled and persistent, and the CONFIG__ env-var override only
     * applies on a config cache miss. Writing to core_config_data and cleaning the config cache
     * makes the value visible to the child deterministically, without baking it into the cache
     * for later tests.
     */
    protected function setConfigForChild(
        string $path,
        string $value,
        string $scope = self::CHILD_CONFIG_SCOPE,
        int $scopeId = self::CHILD_CONFIG_SCOPE_ID
    ): void {
        $this->connection->insertOnDuplicate('core_config_data', [
            'scope' => $scope,
            'scope_id' => $scopeId,
            'path' => $path,
            'value' => $value,
        ], ['value']);

        self::$childConfigRows[$path . '|' . $scope . '|' . $scopeId] = [
            'path' => $path,
            'scope' => $scope,
            'scope_id' => $scopeId,
        ];

        $this->objectManager->get(TypeListInterface::class)->cleanType('config');
    }

    /**
     * Removes every config row written for a child process and refreshes the config cache.
     */
    protected function clearChildConfig(): void
    {
        if (!self::$childConfigRows) {
            return;
        }

        foreach (self::$childConfigRows as $row) {
            $this->connection->delete('core_config_data', [
                'path = ?' => $row['path'],
                'scope = ?' => $row['scope'],
                'scope_id = ?' => $row['scope_id'],
            ]);
        }

        self::$childConfigRows = [];

        $this->objectManager->get(TypeListInterface::class)->cleanType('config');
    }

    /**
     * Credentials, index prefix and queue activation for spawned children, at default scope so
     * every fixture store inherits them.
     */
    protected function setupChildConfig(): void
    {
        $settings = [
            ConfigHelper::APPLICATION_ID => getenv('ALGOLIA_APPLICATION_ID'),
            ConfigHelper::SEARCH_ONLY_API_KEY => getenv('ALGOLIA_SEARCH_KEY'),
            ConfigHelper::API_KEY => getenv('ALGOLIA_API_KEY'),
            ConfigHelper::INDEX_PREFIX => $this->indexPrefix,
            QueueHelper::IS_ACTIVE => '1',
        ];

        foreach ($settings as $path => $value) {
            $this->setConfigForChild($path, (string) $value);
        }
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
            'created' => date('Y-m-d H:i:s'),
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
     * Seeds a job whose handler is cheap and always succeeds for an existing store.
     */
    protected function seedSuccessJob(int $storeId): void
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
     * Seeds the "promotion" job for the temporary-index flow.
     * (Once indexing finishes, the store's temporary index becomes the production index.)
     */
    protected function seedMoveIndexJob(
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
     * Queue log rows written under a given run ID, in execution order.
     *
     * @return array<int, array{
     *     store_id: ?string,
     *     started: string,
     *     duration: string,
     *     processed_jobs: string
     * }>
     */
    protected function fetchLogRowsForRun(string $runId): array
    {
        return $this->connection->fetchAll(
            'SELECT store_id, started, duration, processed_jobs'
            . ' FROM algoliasearch_queue_log WHERE run_id = ? ORDER BY id',
            [$runId]
        );
    }

    /**
     * Fetch the first job row found for a given store.
     *
     * @return array{
     *     store_id: string,
     *     retries: string,
     *     error_log: string,
     *     pid: null|string,
     *     locked_at: null|string
     * }|null
     */
    protected function fetchJobRow(int $storeId): ?array
    {
        $row = $this->connection->fetchRow(
            'SELECT store_id, retries, error_log, pid, locked_at'
            . ' FROM algoliasearch_queue WHERE store_id = ?',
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
     * @throws \Algolia\AlgoliaSearch\Exceptions\AlgoliaException
     * @throws \Algolia\AlgoliaSearch\Exceptions\ExceededRetriesException
     * @throws \Magento\Framework\Exception\NoSuchEntityException
     *
     * @return array{0: IndexOptionsInterface, 1: IndexOptionsInterface, 2: string} tmp, production, marker ID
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

    /**
     * Boots one child to completion before the spawned-worker cases, populating the sandbox
     * generated code so concurrently spawned workers do not race on cold-start code generation.
     *
     * No jobs are actually intended to be processed by this execution.
     */
    protected function warmUpChildProcess(SandboxWorkerProcessFactory $workerProcessFactory, int $storeId): void
    {
        if (self::$childWarmedUp) {
            return;
        }

        self::$childWarmedUp = true;

        $worker = $workerProcessFactory->create($storeId);
        $worker->start();

        $output = [];
        while ($worker->isRunning()) {
            $output = [...$output, ...$worker->readLines()];
            usleep(100000);
        }
        $output = [...$output, ...$worker->readLines()];

        $exitCode = $worker->getEffectiveExitCode();
        if ($exitCode !== 0) {
            throw new RuntimeException(
                'Warmup worker failed with exit code ' . $exitCode . ': ' . implode("\n", $output)
            );
        }
    }
}
