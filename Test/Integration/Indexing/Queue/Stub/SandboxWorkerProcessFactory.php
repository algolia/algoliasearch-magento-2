<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Indexing\Queue\Stub;

use Algolia\AlgoliaSearch\Model\Queue\WorkerProcess;
use Algolia\AlgoliaSearch\Model\Queue\WorkerProcessFactory;
use Magento\Framework\App\Bootstrap;
use Magento\Framework\App\Filesystem\DirectoryList;
use Magento\TestFramework\Helper\Bootstrap as TestBootstrap;
use Symfony\Component\Process\Process;

/**
 * Spawns workers that boot the integration sandbox instead of the real Magento installation.
 *
 * The child runs through the entry point script, which injects the sandbox MAGE_DIRS into
 * $_SERVER before booting bin/magento. Config is read from the sandbox database, so it must
 * also be written there.
 *
 * @see QueueTestCase::setConfigForChild()
 */
class SandboxWorkerProcessFactory extends WorkerProcessFactory
{
    public const string INIT_PARAMS_ENV_VAR = 'ALGOLIA_TEST_MAGE_INIT_PARAMS';

    protected const int WORKER_TIMEOUT_SECONDS = 120;

    /**
     * @throws \JsonException
     */
    public function create(int $storeId, ?string $runId = null): WorkerProcess
    {
        return $this->objectManager->create(WorkerProcess::class, [
            'storeId' => $storeId,
            'process' => $this->createProcess($this->buildCommand($storeId, $runId)),
        ]);
    }

    /**
     * Builds a sandbox-booting process from an already assembled bin/magento command.
     * Also used by tests that need one sequential child before exercising the pool.
     *
     * @param string[] $command
     *
     * @throws \JsonException
     */
    public function createProcess(array $command): Process
    {
        $process = $this->processFactory->create([
            'command' => $command,
            'cwd' => $this->directoryList->getRoot(),
            'env' => [
                self::INIT_PARAMS_ENV_VAR => json_encode($this->buildInitParams(), JSON_THROW_ON_ERROR),
            ],
        ]);
        $process->setTimeout(self::WORKER_TIMEOUT_SECONDS); //prevent a hung test suite

        return $process;
    }

    /**
     * Routes the original worker process command through the test harness script which
     * sets up the integration sandbox environment prior to execution.
     *
     * @return string[]
     */
    protected function buildCommand(int $storeId, ?string $runId = null): array
    {
        $command = parent::buildCommand($storeId, $runId);
        $command[1] = __DIR__ . '/sandbox_worker_entry.php'; // boots bin/magento in "sandbox" mode

        return $command;
    }

    /**
     * @return array<string, mixed> The params to set up the integration test sandbox environment
     *
     * @see \Magento\TestFramework\Application::getCustomDirs
     */
    protected function buildInitParams(): array
    {
        $initParams = TestBootstrap::getInstance()->getAppInitParams();

        // The test framework Application::getCustomDirs() builds these params but omits ROOT
        // in the return value. (It is instead passed separately to DirectoryList - check constructor)
        // We include it explicitly here as well - otherwise InitParamListener would throw
        // "Magento root directory is not specified."
        $initParams[Bootstrap::INIT_PARAM_FILESYSTEM_DIR_PATHS][DirectoryList::ROOT] = [
            DirectoryList::PATH => $this->directoryList->getRoot(),
        ];

        return $initParams;
    }
}
