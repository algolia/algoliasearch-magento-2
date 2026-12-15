<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue\Stub;

use Algolia\AlgoliaSearch\Api\QueueReporterInterface;
use Algolia\AlgoliaSearch\Model\Queue\WorkerProcess;
use Algolia\AlgoliaSearch\Model\Queue\WorkerProcessPool;

/**
 * Records when each worker is spawned and when its exit is first observed, so a test can
 * assert that workers were alive concurrently rather than run one after another.
 *
 * Both are timestamps on the parent side: startWorker() stamps after the child process has
 * been spawned, and relayLines() stamps the first poll that finds the worker has completed.
 */
class RecordingWorkerProcessPool extends WorkerProcessPool
{
    /** @var array<int, float> Spawn time keyed by store ID */
    public array $startedAt = [];

    /** @var array<int, float> First observed exit time keyed by store ID */
    public array $endedAt = [];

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

        $this->startedAt[$storeId] = microtime(true);

        if ($this->afterStart !== null) {
            ($this->afterStart)($storeId);
        }

        return $worker;
    }

    /**
     * We know when the child process starts but not when it ends.
     * This hook polls until the worker completes.
     */
    protected function relayLines(WorkerProcess $worker, QueueReporterInterface $reporter): void
    {
        parent::relayLines($worker, $reporter);

        if (!isset($this->endedAt[$worker->getStoreId()]) && !$worker->isRunning()) {
            $this->endedAt[$worker->getStoreId()] = microtime(true);
        }
    }
}
