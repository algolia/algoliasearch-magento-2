<?php
/**
 * This script invokes `bin/magento` but not before reading the environment variables passed by the
 * test harness factory and setting them to the $_SERVER scope.
 *
 * This enables any command invoked by `bin/magento` (e.g. `algolia:queue:process`) to use the integration
 * test database and *not* the primary database associated with the installed Magento application.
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

require getcwd() . '/bin/magento';
