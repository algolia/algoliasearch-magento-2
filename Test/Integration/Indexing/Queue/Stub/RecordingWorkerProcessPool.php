<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue\Stub;

use Algolia\AlgoliaSearch\Model\Queue\WorkerProcess;
use Algolia\AlgoliaSearch\Model\Queue\WorkerProcessPool;

/**
 * Records when each worker is spawned and exposes the spawned worker handles, so a test can
 * assert that workers were alive concurrently rather than run one after another.
 */
class RecordingWorkerProcessPool extends WorkerProcessPool
{
    /** @var array<int, float> Spawn time keyed by store ID */
    public array $startedAt = [];

    /** @var array<int, WorkerProcess> Spawned worker handles keyed by store ID */
    public array $workers = [];

    /** @var (\Closure(int): void)|null Called with the store ID before the worker is spawned */
    public ?\Closure $beforeStart = null;

    /** @var (\Closure(int): void)|null Called with the store ID after the worker is spawned */
    public ?\Closure $afterStart = null;

    protected function startWorker(int $storeId, ?string $runId = null): WorkerProcess
    {
        if ($this->beforeStart !== null) {
            ($this->beforeStart)($storeId);
        }

        $worker = parent::startWorker($storeId, $runId);

        $this->workers[$storeId] = $worker;
        $this->startedAt[$storeId] = microtime(true);

        if ($this->afterStart !== null) {
            ($this->afterStart)($storeId);
        }

        return $worker;
    }
}
