<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue\Stub;

use Algolia\AlgoliaSearch\Model\Queue\WorkerProcess;
use Algolia\AlgoliaSearch\Model\Queue\WorkerProcessPool;

/**
 * Exposes test hooks around worker spawning and keeps handles to spawned workers, so a test can
 * coordinate worker holds and observe whether a worker is still running.
 *
 * Spawned workers are exposed in this test stub only to keep the production class stateless.
 */
class ControlledWorkerProcessPool extends WorkerProcessPool
{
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

        if ($this->afterStart !== null) {
            ($this->afterStart)($storeId);
        }

        return $worker;
    }
}
