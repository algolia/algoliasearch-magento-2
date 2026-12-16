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
 * Optionally bootstraps test environment to record lifecycle events or perform a hold on a
 * worker process.
 *
 * @see Test/Integration/Indexing/Queue/Stub/sandbox_worker_entry.php
 * @see QueueTestCase::setConfigForChild() for how config is passed to the worker processes
 */
class SandboxWorkerProcessFactory extends WorkerProcessFactory
{
    public const string INIT_PARAMS_ENV_VAR = 'ALGOLIA_TEST_MAGE_INIT_PARAMS';

    public const string HOLD_ENV_VAR = 'ALGOLIA_TEST_WORKER_HOLD';

    public const string TRACE_ENV_VAR = 'ALGOLIA_TEST_WORKER_TRACE';

    public const string EVENT_STARTED = 'started';

    public const string EVENT_EXITED = 'exited';

    protected const int WORKER_TIMEOUT_SECONDS = 120;

    protected const int TRACE_POLL_INTERVAL_MICROSECONDS = 50000;

    /** @var array<int, array{readyFile: string, releaseFile: string, timeoutSeconds: int}> */
    protected array $holds = [];

    /** @var array<int, string> Trace file path keyed by store ID */
    protected array $traces = [];

    /** @var Process[] Every process created by this factory, so a test can stop leftovers */
    protected array $processes = [];

    /**
     * Captures an optional environment config to hold workers for a store at a wait point in the sandbox
     * entry script, before Magento boots, until the release file exists. The entry script creates the
     * ready file once it reaches the wait point.
     *
     * @param int $storeId The store worker to hold
     * @param string $readyFile Temp file to capture the signal that the process is active
     * @param string $releaseFile Temp file to capture the signal the the process hold is done
     * @param int $timeoutSeconds Optional timeout period until the hold - defaults to 10 seconds
     */
    public function holdWorkerForStore(
        int    $storeId,
        string $readyFile,
        string $releaseFile,
        int    $timeoutSeconds = 10
    ): void {
        $this->holds[$storeId] = [
            'readyFile' => $readyFile,
            'releaseFile' => $releaseFile,
            'timeoutSeconds' => $timeoutSeconds,
        ];
    }

    /**
     * Captures an optional environment config for the sandbox entry script to record the worker's
     * own start and exit timestamps to a trace file.
     *
     * @param int $storeId The store worker to trace
     */
    public function traceWorkerForStore(int $storeId): void
    {
        $this->traces[$storeId] = sys_get_temp_dir() . '/algolia_worker_trace_' . $storeId . '_' . uniqid('', true);
    }

    /**
     * Waits for a traced worker to append an event to its trace file.
     *
     * @param string $event One of the EVENT_* constants
     * @param int $timeoutSeconds How long to wait for the event
     *
     * @return bool Whether the event was recorded before the deadline
     */
    public function waitForTraceEvent(int $storeId, string $event, int $timeoutSeconds): bool
    {
        $deadline = microtime(true) + $timeoutSeconds;

        while (microtime(true) < $deadline) {
            if (array_key_exists($event, $this->getTraceEvents($storeId))) {
                return true;
            }

            usleep(self::TRACE_POLL_INTERVAL_MICROSECONDS);
        }

        return false;
    }

    /**
     * Reads lifecycle events written by the sandbox entry script:
     * <event> <timestamp in floating point seconds>
     *
     * @return array<string, float> Timestamp keyed by event name
     *
     * @see Test/Integration/Indexing/Queue/Stub/sandbox_worker_entry.php
     */
    public function getTraceEvents(int $storeId): array
    {
        $traceFile = $this->traces[$storeId] ?? null;

        if ($traceFile === null) {
            return [];
        }

        clearstatcache(true, $traceFile);

        if (!file_exists($traceFile)) {
            return [];
        }

        $events = [];

        foreach (file($traceFile, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) ?: [] as $line) {
            $parts = explode(' ', $line, 2);

            if (count($parts) === 2) {
                $events[$parts[0]] = (float) $parts[1];
            }
        }

        return $events;
    }

    /**
     * Terminates any spawned process still running, so a held or orphaned worker cannot
     * outlive its test and touch shared state during teardown.
     */
    public function stopWorkers(): void
    {
        foreach ($this->processes as $process) {
            if ($process->isRunning()) {
                $process->stop(0);
            }
        }

        $this->processes = [];
    }

    public function clearTraces(): void
    {
        foreach ($this->traces as $traceFile) {
            @unlink($traceFile);
        }

        $this->traces = [];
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
                $this->buildHarnessEnv($storeId)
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
        $this->processes[] = $process;

        return $process;
    }

    /**
     * Compiles optional harness config for a single store based on what was already registered.
     *
     * @throws \JsonException
     *
     * @return array<string, string>
     */
    protected function buildHarnessEnv(int $storeId): array
    {
        $env = [];

        if (isset($this->holds[$storeId])) {
            $env[self::HOLD_ENV_VAR] = json_encode($this->holds[$storeId], JSON_THROW_ON_ERROR);
        }

        if (isset($this->traces[$storeId])) {
            $env[self::TRACE_ENV_VAR] = $this->traces[$storeId];
        }

        return $env;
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
