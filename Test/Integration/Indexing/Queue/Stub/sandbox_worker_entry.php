<?php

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
