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
 * The child runs through the entry point script (sandbox_worker_entry.php), which injects
 * the sandbox MAGE_DIRS into $_SERVER before booting bin/magento. Config is read from the
 * sandbox database, so it must also be written there.
 *
 * @see Test/Integration/Indexing/Queue/Stub/sandbox_worker_entry.php
 * @see QueueTestCase::setConfigForChild() for how config is passed to the worker processes
 */
class SandboxWorkerProcessFactory extends WorkerProcessFactory
{
    public const string INIT_PARAMS_ENV_VAR = 'ALGOLIA_TEST_MAGE_INIT_PARAMS';

    public const string HOLD_ENV_VAR = 'ALGOLIA_TEST_WORKER_HOLD';

    protected const int WORKER_TIMEOUT_SECONDS = 120;

    /** @var array<int, array{readyFile: string, releaseFile: string, exitedFile: string, timeoutSeconds: int}> */
    protected array $holds = [];

    /**
     * Captures an optional environment config to hold workers for a store at a wait point in the sandbox
     * entry script, before Magento boots, until the release file exists. The entry script creates the
     * ready file once it reaches the wait point and stamps the exit file when the process ends.
     *
     * @param int $storeId The store worker to hold
     * @param string $readyFile Temp file to capture the signal that the process is active
     * @param string $releaseFile Temp file to capture the signal the the process hold is done
     * @param string $exitedFile Temp file the process writes its own exit timestamp to
     * @param int $timeoutSeconds Optional timeout period until the hold - defaults to 10 seconds
     */
    public function holdWorkerForStore(
        int    $storeId,
        string $readyFile,
        string $releaseFile,
        string $exitedFile,
        int    $timeoutSeconds = 10
    ): void {
        $this->holds[$storeId] = [
            'readyFile' => $readyFile,
            'releaseFile' => $releaseFile,
            'exitedFile' => $exitedFile,
            'timeoutSeconds' => $timeoutSeconds,
        ];
    }

    /**
     * @throws \JsonException
     */
    public function create(int $storeId, ?string $runId = null): WorkerProcess
    {
        return $this->objectManager->create(WorkerProcess::class, [
            'storeId' => $storeId,
            'process' => $this->createProcess(
                $this->buildCommand($storeId, $runId),
                $this->buildHoldEnv($storeId)
            ),
        ]);
    }

    /**
     * Builds a sandbox-booting process from an already assembled bin/magento command.
     * Also used by tests that need one sequential child before exercising the pool.
     *
     * @param string[] $command
     * @param array<string, string> $extraEnv
     *
     * @throws \JsonException
     */
    public function createProcess(array $command, array $extraEnv = []): Process
    {
        $process = $this->processFactory->create([
            'command' => $command,
            'cwd' => $this->directoryList->getRoot(),
            'env' => [
                self::INIT_PARAMS_ENV_VAR => json_encode($this->buildInitParams(), JSON_THROW_ON_ERROR),
                ...$extraEnv,
            ],
        ]);
        $process->setTimeout(self::WORKER_TIMEOUT_SECONDS); //prevent a hung test suite

        return $process;
    }

    /**
     *
     * @throws \JsonException
     *
     * @return array<string, string>
     */
    protected function buildHoldEnv(int $storeId): array
    {
        if (!isset($this->holds[$storeId])) {
            return []; // We only boot the hold environment for a registered store
        }

        return [
            self::HOLD_ENV_VAR => json_encode($this->holds[$storeId], JSON_THROW_ON_ERROR),
        ];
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
