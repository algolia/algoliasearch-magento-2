<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Support;

use Magento\Framework\App\DeploymentConfig;
use Magento\Framework\App\ResourceConnection;
use Magento\Framework\Lock\Backend\Database;
use Magento\Framework\Lock\LockBackendFactory;
use Magento\TestFramework\Helper\Bootstrap;
use RuntimeException;

/**
 * Holds a named advisory lock from a test process.
 *
 * Locks taken through LockManagerInterface are no-ops in a test process because the integration
 * framework's DI preferences replace the configured backend with a DummyLocker.
 *
 * This class re-constructs the real database backend directly so a test can hold the same named lock
 * a spawned process or another client would contend for.
 *
 * The backend prefixes the name with the database name exactly as the core Magento backend does.
 */
class NamedLock
{
    private bool $released = false;

    private function __construct(
        private readonly Database $backend,
        private readonly string   $lockName
    ) {}

    public static function acquire(string $name): self
    {
        $objectManager = Bootstrap::getObjectManager();

        /** @var DeploymentConfig $deploymentConfig */
        $deploymentConfig = $objectManager->get(DeploymentConfig::class);

        $provider = (string) $deploymentConfig->get('lock/provider', LockBackendFactory::LOCK_DB);
        if ($provider !== LockBackendFactory::LOCK_DB) {
            throw new RuntimeException(
                'NamedLock supports the db lock provider, but the deployment config selects "' . $provider . '".'
            );
        }

        $lockConfig = (array) $deploymentConfig->get('lock/config', []);

        $backend = new Database(
            $objectManager->get(ResourceConnection::class),
            $deploymentConfig,
            isset($lockConfig['prefix']) ? (string) $lockConfig['prefix'] : null
        );

        if (!$backend->lock($name, 0)) {
            throw new RuntimeException('Could not acquire the named lock "' . $name . '".');
        }

        return new self($backend, $name);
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
