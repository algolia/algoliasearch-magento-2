<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue\Stub;

use Algolia\AlgoliaSearch\Model\Queue\WorkerProcess;

/**
 * Enforces the underlying process timeout from the polling methods the pool uses.
 * Symfony Process only checks the timeout from wait(), waitUntil(), getIterator() and run(),
 * none of which WorkerProcessPool calls, so a hung worker would hang the suite otherwise.
 */
class TimedWorkerProcess extends WorkerProcess
{
    public function isRunning(): bool
    {
        $this->process->checkTimeout();

        return parent::isRunning();
    }
}
