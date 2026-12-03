<?php

/**
 * Marker helpers for the shipped e2e scenarios: create, verify and delete a unique marker
 * record through a Magento bootstrap and the extension's AlgoliaConnector.
 *
 * The index name is resolved from the configured index prefix and store code; pass
 * --index=<name> to address an explicit index instead (useful for stores that cannot be
 * resolved). The marker is a single object with objectID=<marker>, so its presence in the
 * production index proves a moveIndex ran.
 *
 * Prerequisites: run from the Magento root (or set MAGENTO_ROOT), with Algolia credentials
 * configured for the store and indexing enabled. This touches real indices.
 *
 * Usage: php lib/index_marker.php <command> [--option=value ...]
 * Run with the "help" command for the full inventory.
 */

require_once __DIR__ . '/assert.php';
require_once __DIR__ . '/queue_fixtures.php';

function e2e_entity_index_suffix(string $entity): string
{
    $suffixes = [
        'products' => '_products',
        'categories' => '_categories',
        'pages' => '_pages',
        'suggestions' => '_suggestions',
        'additional_sections' => '_section',
    ];

    if (!isset($suffixes[$entity])) {
        throw new InvalidArgumentException(
            'Unknown entity "' . $entity . '". Use one of: ' . implode(', ', array_keys($suffixes)) . '.'
        );
    }

    return $suffixes[$entity];
}

function e2e_bootstrap_magento(): \Magento\Framework\ObjectManagerInterface
{
    $root = getenv('MAGENTO_ROOT');
    $root = rtrim($root === false ? getcwd() : $root, '/');
    $bootstrapFile = $root . '/app/bootstrap.php';

    if (!is_file($bootstrapFile)) {
        throw new RuntimeException(
            'Magento bootstrap not found at ' . $bootstrapFile
            . '. Run from the Magento root or set MAGENTO_ROOT.'
        );
    }

    chdir($root);
    require_once $bootstrapFile;

    $objectManager = \Magento\Framework\App\Bootstrap::create($root, $_SERVER)->getObjectManager();

    try {
        $objectManager->get(\Magento\Framework\App\State::class)
            ->setAreaCode(\Magento\Framework\App\Area::AREA_GLOBAL);
    } catch (\Magento\Framework\Exception\LocalizedException $e) {
        // Area code already set by a previous bootstrap step
    }

    return $objectManager;
}

/**
 * @param array<string, string|true> $options
 */
function e2e_index_options(
    \Magento\Framework\ObjectManagerInterface $objectManager,
    array $options
): \Algolia\AlgoliaSearch\Api\Data\IndexOptionsInterface {
    $storeId = (int) e2e_required_option($options, 'store');
    $builder = $objectManager->get(\Algolia\AlgoliaSearch\Service\Index\IndexOptionsBuilder::class);
    $indexName = e2e_option($options, 'index');

    if ($indexName !== null) {
        return $builder->buildWithEnforcedIndex($indexName, $storeId);
    }

    $entity = e2e_option($options, 'entity') ?? 'products';
    $isTmp = filter_var(e2e_option($options, 'tmp') ?? '0', FILTER_VALIDATE_BOOLEAN);

    return $builder->buildWithComputedIndex(e2e_entity_index_suffix($entity), $storeId, $isTmp);
}

function e2e_index_marker(): string
{
    return 'e2e-marker-' . bin2hex(random_bytes(8));
}

/**
 * @return array{0: bool, 1: string} whether the object is present and a detail message
 */
function e2e_marker_present(
    \Algolia\AlgoliaSearch\Service\AlgoliaConnector $connector,
    \Algolia\AlgoliaSearch\Api\Data\IndexOptionsInterface $indexOptions,
    string $marker
): array {
    $indexName = $indexOptions->getIndexName();

    if (!$connector->indexExists($indexName, $indexOptions->getStoreId())) {
        return [false, 'index ' . $indexName . ' does not exist'];
    }

    $response = $connector->getObjects($indexOptions, [$marker]);

    foreach ($response['results'] ?? [] as $result) {
        if (($result['objectID'] ?? null) === $marker) {
            return [true, 'object ' . $marker . ' found in ' . $indexName];
        }
    }

    return [false, 'object ' . $marker . ' not found in ' . $indexName];
}

/**
 * @param callable(): array{0: bool, 1: string} $check
 *
 * @return array{0: bool, 1: string}
 */
function e2e_poll_until_true(callable $check, int $timeoutSeconds): array
{
    $deadline = time() + max(0, $timeoutSeconds);
    $detail = '';

    do {
        try {
            [$found, $detail] = $check();

            if ($found) {
                return [true, $detail];
            }
        } catch (Throwable $e) {
            $detail = $e->getMessage();
        }

        if (time() >= $deadline) {
            return [false, $detail];
        }

        sleep(1);
    } while (true);
}

/**
 * @return array{0: bool, 1: string}
 */
function e2e_poll_until_absent(
    \Algolia\AlgoliaSearch\Service\AlgoliaConnector $connector,
    \Algolia\AlgoliaSearch\Api\Data\IndexOptionsInterface $indexOptions,
    string $marker,
    int $timeoutSeconds
): array {
    $deadline = time() + max(0, $timeoutSeconds);
    $detail = '';

    do {
        try {
            [$present, $detail] = e2e_marker_present($connector, $indexOptions, $marker);

            if (!$present) {
                return [true, $detail];
            }
        } catch (Throwable $e) {
            // A transient read failure is not proof of presence: retry until the deadline
            $detail = $e->getMessage();
        }

        if (time() >= $deadline) {
            return [false, $detail];
        }

        sleep(1);
    } while (true);
}

function e2e_index_marker_usage(): string
{
    return <<<'USAGE'
        Usage: php lib/index_marker.php <command> [--option=value ...]

        Common options:
          --store=<id>          store whose index configuration is used (required)
          --entity=<name>       products (default), categories, pages, suggestions, additional_sections
          --tmp=0|1             use the temporary index (default 0)
          --index=<name>        address this explicit index instead of computing one

        Commands:
          index-name                                   Prints the resolved index name.
          create [--marker=<id>] [--reset]             Saves the marker and waits for Algolia.
                                                       --reset deletes the index first (if it exists).
                                                       Prints INDEX=<name> and MARKER=<id>.
          verify --marker=<id> [--timeout=<seconds>]   Polls until the marker is present (default 30s).
          verify-absent --marker=<id> [--timeout=<s>]  Polls until the marker is absent (default: check once).
          delete-object --marker=<id>                  Deletes the marker and waits for Algolia.
          cleanup [--tmp=both|0|1]                     Deletes the computed index (or both) when it exists.
          help                                         Prints this message.
        USAGE;
}

/**
 * @param string[] $args options only, without the script name
 */
function e2e_index_marker_main(array $args): void
{
    $command = $args[0] ?? '';

    if ($command === 'help') {
        fwrite(STDOUT, e2e_index_marker_usage() . PHP_EOL);
        exit(0);
    }

    try {
        $options = e2e_parse_options(
            array_slice($args, 1),
            ['store', 'entity', 'tmp', 'index', 'marker', 'timeout', 'reset']
        );

        $objectManager = e2e_bootstrap_magento();
        $connector = $objectManager->get(\Algolia\AlgoliaSearch\Service\AlgoliaConnector::class);

        switch ($command) {
            case 'index-name':
                e2e_out(e2e_index_options($objectManager, $options)->getIndexName());

                break;
            case 'create':
                $indexOptions = e2e_index_options($objectManager, $options);
                $storeId = (int) e2e_required_option($options, 'store');
                $marker = e2e_option($options, 'marker') ?? e2e_index_marker();

                if (e2e_flag($options, 'reset')
                    && $connector->indexExists($indexOptions->getIndexName(), $storeId)
                ) {
                    $connector->deleteIndex($indexOptions);
                    $connector->waitLastTask($storeId);
                }

                $connector->saveObjects($indexOptions, [['objectID' => $marker, 'marker' => true]]);
                $connector->waitLastTask($storeId);

                e2e_out('INDEX=' . $indexOptions->getIndexName());
                e2e_out('MARKER=' . $marker);

                break;
            case 'verify':
                $indexOptions = e2e_index_options($objectManager, $options);
                $marker = e2e_required_option($options, 'marker');
                $timeout = (int) (e2e_option($options, 'timeout') ?? '30');

                [$found, $detail] = e2e_poll_until_true(
                    static fn () => e2e_marker_present($connector, $indexOptions, $marker),
                    $timeout
                );

                if ($found) {
                    e2e_assert_pass('marker ' . $marker . ' is present: ' . $detail);
                    e2e_assert_exit(0);
                }

                e2e_assert_fail('marker ' . $marker . ' is present', $detail);
                e2e_assert_exit(1);

                break;
            case 'verify-absent':
                $indexOptions = e2e_index_options($objectManager, $options);
                $marker = e2e_required_option($options, 'marker');
                $timeout = (int) (e2e_option($options, 'timeout') ?? '0');

                [$absent, $detail] = e2e_poll_until_absent($connector, $indexOptions, $marker, $timeout);

                if ($absent) {
                    e2e_assert_pass('marker ' . $marker . ' is absent: ' . $detail);
                    e2e_assert_exit(0);
                }

                e2e_assert_fail('marker ' . $marker . ' is absent', $detail);
                e2e_assert_exit(1);

                break;
            case 'delete-object':
                $indexOptions = e2e_index_options($objectManager, $options);
                $storeId = (int) e2e_required_option($options, 'store');
                $marker = e2e_required_option($options, 'marker');

                if ($connector->indexExists($indexOptions->getIndexName(), $storeId)) {
                    $connector->deleteObjects([$marker], $indexOptions);
                    $connector->waitLastTask($storeId);
                }

                e2e_out('DELETED_OBJECT=' . $marker);

                break;
            case 'cleanup':
                $storeId = (int) e2e_required_option($options, 'store');
                $indexName = e2e_option($options, 'index');
                $tmpMode = e2e_option($options, 'tmp') ?? 'both';
                $targets = [];

                if ($indexName !== null) {
                    $targets[] = $indexName;
                } elseif ($tmpMode === 'both') {
                    $targets[] = e2e_index_options($objectManager, array_merge($options, ['tmp' => '0']))
                        ->getIndexName();
                    $targets[] = e2e_index_options($objectManager, array_merge($options, ['tmp' => '1']))
                        ->getIndexName();
                } else {
                    $targets[] = e2e_index_options($objectManager, array_merge($options, ['tmp' => $tmpMode]))
                        ->getIndexName();
                }

                $builder = $objectManager->get(\Algolia\AlgoliaSearch\Service\Index\IndexOptionsBuilder::class);

                foreach (array_unique($targets) as $target) {
                    $indexOptions = $builder->buildWithEnforcedIndex($target, $storeId);

                    if (!$connector->indexExists($target, $storeId)) {
                        e2e_out('MISSING_INDEX=' . $target);

                        continue;
                    }

                    $connector->deleteIndex($indexOptions);
                    $connector->waitLastTask($storeId);
                    e2e_out('DELETED_INDEX=' . $target);
                }

                break;
            case 'help':
                fwrite(STDOUT, e2e_index_marker_usage() . PHP_EOL);

                break;
            default:
                fwrite(
                    STDERR,
                    'ERROR: unknown command "' . $command . '".' . PHP_EOL . e2e_index_marker_usage() . PHP_EOL
                );
                exit(2);
        }
    } catch (Throwable $e) {
        fwrite(STDERR, 'ERROR: ' . $e->getMessage() . PHP_EOL);
        exit(1);
    }
}

if (PHP_SAPI === 'cli' && isset($argv[0]) && realpath($argv[0]) === __FILE__) {
    e2e_index_marker_main(array_slice($argv, 1));
}
