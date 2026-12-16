<?php
/**
 * This script invokes `bin/magento` but not before reading the environment variables passed by the
 * test harness factory and setting them to the $_SERVER scope.
 *
 * This enables any command invoked by `bin/magento` (e.g. `algolia:queue:process`) to use the integration
 * test database and *not* the primary database associated with the installed Magento application.
 *
 * It also provides two independent harness mechanisms: tracing a process's own start and exit
 * timestamps to a file, and holding a process before it completes so that expected semantics can be
 * proven and not assumed. (e.g. A worker that completes before it can be properly evaluated by the
 * harness can give a false positive.)
 */
$encodedInitParams = getenv('ALGOLIA_TEST_MAGE_INIT_PARAMS');

if ($encodedInitParams === false || $encodedInitParams === '') {
    fwrite(STDERR, 'Missing ALGOLIA_TEST_MAGE_INIT_PARAMS.' . PHP_EOL);
    exit(1);
}

$initParams = json_decode($encodedInitParams, true, 512, JSON_THROW_ON_ERROR);

foreach ($initParams as $key => $value) {
    $_SERVER[$key] = $value;
}

$traceFile = getenv('ALGOLIA_TEST_WORKER_TRACE');

if ($traceFile) {
    file_put_contents($traceFile, sprintf("started %.6F\n", microtime(true)));

    // Source of truth for when this worker actually ended
    register_shutdown_function(static function () use ($traceFile): void {
        file_put_contents($traceFile, sprintf("exited %.6F\n", microtime(true)), FILE_APPEND);
    });
}

$holdSpec = getenv('ALGOLIA_TEST_WORKER_HOLD');

if ($holdSpec) {
    $hold = json_decode($holdSpec, true, 512, JSON_THROW_ON_ERROR);

    // Signals to harness that this process is truly active
    file_put_contents($hold['readyFile'], (string) getmypid());

    // Hold the process until released by the harness - or the designated timeout elapses
    $deadline = microtime(true) + (float) $hold['timeoutSeconds'];
    while (microtime(true) < $deadline) {
        clearstatcache(true, $hold['releaseFile']);
        if (file_exists($hold['releaseFile'])) {
            break;
        }
        usleep(50000);
    }
}

require getcwd() . '/bin/magento';
