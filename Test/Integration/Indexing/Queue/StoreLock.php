<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue;

use Algolia\AlgoliaSearch\Service\Queue\QueueWorker;
use Magento\Framework\App\DeploymentConfig;
use Magento\Framework\App\ResourceConnection;
use Magento\Framework\Lock\Backend\Database;
use Magento\Framework\Lock\LockBackendFactory;
use Magento\TestFramework\Helper\Bootstrap;
use RuntimeException;

/**
 * Holds the worker's store lock from the test process.
 *
 * The spawned child takes this lock through LockManagerInterface, which resolves to the
 * database advisory-lock backend (GET_LOCK). The integration test framework replaces that backend
 * with a no-op DummyLocker in the test process, so the real implementation is constructed directly
 * here instead of through the framework's object manager.
 */
final class StoreLock
{
    private bool $released = false;

    private function __construct(
        private readonly Database $backend,
        private readonly string $lockName
    ) {
    }

    public static function acquire(int $storeId): self
    {
        $objectManager = Bootstrap::getObjectManager();

        /** @var DeploymentConfig $deploymentConfig */
        $deploymentConfig = $objectManager->get(DeploymentConfig::class);

        $provider = (string) $deploymentConfig->get('lock/provider', LockBackendFactory::LOCK_DB);
        if ($provider !== LockBackendFactory::LOCK_DB) {
            throw new RuntimeException(
                'StoreLock resolves the db lock provider, but the deployment config selects "' . $provider . '".'
            );
        }

        $lockConfig = (array) $deploymentConfig->get('lock/config', []);

        $backend = new Database(
            $objectManager->get(ResourceConnection::class),
            $deploymentConfig,
            isset($lockConfig['prefix']) ? (string) $lockConfig['prefix'] : null
        );

        $lockName = QueueWorker::STORE_LOCK_NAME_PREFIX . $storeId;

        if (!$backend->lock($lockName, 0)) {
            throw new RuntimeException('Could not acquire the store lock for store ' . $storeId . '.');
        }

        return new self($backend, $lockName);
    }

    public function release(): void
    {
        if ($this->released) {
            return;
        }

        $this->released = true;
        $this->backend->unlock($this->lockName);
    }
}
