<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue\Stub;

use Algolia\AlgoliaSearch\Api\ClientProviderInterface;
use Algolia\AlgoliaSearch\Api\SearchClient;
use Algolia\AlgoliaSearch\Exceptions\AlgoliaException;
use Algolia\AlgoliaSearch\Service\AlgoliaConnector;

/**
 * Simulates a store whose Algolia client retries are exhausted.
 */
class ThrottlingAlgoliaConnector extends AlgoliaConnector
{
    /** @var array<int, int> Remaining simulated 429 failures, keyed by store ID */
    private array $failuresRemainingByStore = [];

    private int $invocationCount = 0;

    private int $throttledCount = 0;

    public function getInvocationCount(): int
    {
        return $this->invocationCount;
    }

    public function getThrottledCount(): int
    {
        return $this->throttledCount;
    }

    /**
     * @param array<int, int> $failuresByStore store ID => number of runs that should fail
     */
    public function throttleStores(array $failuresByStore): void
    {
        $this->failuresRemainingByStore = $failuresByStore;
    }

    /**
     * Every AlgoliaConnector method resolves its client through getClient(), so raising an exception
     * here effectively simulates a transport failure (without any actual HTTP traffic).
     *
     * @throws AlgoliaException
     */
    public function getClient(?int $storeId = ClientProviderInterface::ALGOLIA_DEFAULT_SCOPE): SearchClient
    {
        $storeKey = $storeId ?? ClientProviderInterface::ALGOLIA_DEFAULT_SCOPE;
        $this->invocationCount++;

        if (($this->failuresRemainingByStore[$storeKey] ?? 0) > 0) {
            $this->failuresRemainingByStore[$storeKey]--;
            $this->throttledCount++;

            throw new AlgoliaException(
                'Throttled by test stub (simulated exhausted client retries) for store ' . $storeKey
            );
        }

        return parent::getClient($storeId);
    }
}
