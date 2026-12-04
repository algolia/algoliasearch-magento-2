<?php

/**
 * Queue fixtures for the shipped e2e scenarios: seed, inspect, and clean up queue rows
 * through a direct PDO connection (no Magento bootstrap, so it is safe to run while a
 * worker holds row locks).
 *
 * Environment contract (all optional when app/etc/env.php is readable):
 *   MAGENTO_ROOT  Magento root used to locate app/etc/env.php (defaults to the cwd)
 *   DB_HOST       database host, may include ":port" (falls back to env.php)
 *   DB_PORT       database port (overrides the port in DB_HOST / env.php)
 *   DB_NAME       database name (falls back to env.php)
 *   DB_USER       database user (falls back to env.php)
 *   DB_PASS       database password (falls back to env.php; an empty value is valid)
 *
 * Machine-readable output: seed commands print "JOB_ID=<id>", get prints JSON
 * (or a raw value with --field), count and max-log-id print integers, config-get
 * prints the raw core_config_data value (exit 3 when no row exists).
 *
 * Usage: php lib/queue_fixtures.php <command> [--option=value ...]
 * Run with the "help" command for the full inventory.
 */

function e2e_env_or(string $name, string $default): string
{
    $value = getenv($name);

    return $value === false ? $default : $value;
}

/**
 * @return array<string, mixed>
 */
function e2e_magento_env(): array
{
    static $env = null;

    if ($env !== null) {
        return $env;
    }

    $root = getenv('MAGENTO_ROOT');
    $root = $root === false ? getcwd() : $root;
    $envFile = rtrim((string) $root, '/') . '/app/etc/env.php';

    if (!is_file($envFile)) {
        $env = [];

        return $env;
    }

    $loaded = require $envFile;
    $env = is_array($loaded) ? $loaded : [];

    return $env;
}

function e2e_db_prefix(): string
{
    static $prefix = null;

    if ($prefix === null) {
        $env = e2e_magento_env();
        $prefix = (string) ($env['db']['table_prefix'] ?? '');
    }

    return $prefix;
}

function e2e_table(string $name): string
{
    return '`' . e2e_db_prefix() . $name . '`';
}

/**
 * @return array{host: string, port: int, name: string, user: string, pass: string}
 */
function e2e_db_config(): array
{
    $connection = e2e_magento_env()['db']['connection']['default'] ?? [];

    $host = e2e_env_or('DB_HOST', (string) ($connection['host'] ?? '127.0.0.1'));
    $port = e2e_env_or('DB_PORT', '3306');

    if (preg_match('/^(.+):(\d+)$/', $host, $matches) === 1) {
        $host = $matches[1];
        $port = e2e_env_or('DB_PORT', $matches[2]);
    }

    return [
        'host' => $host,
        'port' => (int) $port,
        'name' => e2e_env_or('DB_NAME', (string) ($connection['dbname'] ?? '')),
        'user' => e2e_env_or('DB_USER', (string) ($connection['username'] ?? '')),
        'pass' => e2e_env_or('DB_PASS', (string) ($connection['password'] ?? '')),
    ];
}

function e2e_connect(): PDO
{
    $config = e2e_db_config();

    if ($config['name'] === '') {
        throw new RuntimeException(
            'Database name is not set. Provide DB_NAME or ensure MAGENTO_ROOT/app/etc/env.php is readable.'
        );
    }

    $dsn = str_starts_with($config['host'], '/')
        ? 'mysql:unix_socket=' . $config['host'] . ';dbname=' . $config['name'] . ';charset=utf8mb4'
        : 'mysql:host=' . $config['host'] . ';port=' . $config['port']
            . ';dbname=' . $config['name'] . ';charset=utf8mb4';

    return new PDO(
        $dsn,
        $config['user'],
        $config['pass'],
        [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]
    );
}

function e2e_out(string $line): void
{
    fwrite(STDOUT, $line . PHP_EOL);
}

function e2e_error(string $message): never
{
    fwrite(STDERR, 'ERROR: ' . $message . PHP_EOL);
    exit(1);
}

/**
 * @param string[] $args
 * @param string[] $allowed
 *
 * @return array<string, string|true>
 */
function e2e_parse_options(array $args, array $allowed): array
{
    $options = [];

    foreach ($args as $arg) {
        if (!str_starts_with($arg, '--')) {
            throw new InvalidArgumentException(
                'Unexpected argument "' . $arg . '". Options must use the --name=value form.'
            );
        }

        $nameValue = substr($arg, 2);
        $parts = explode('=', $nameValue, 2);
        $name = $parts[0];

        if (!in_array($name, $allowed, true)) {
            throw new InvalidArgumentException(
                'Unknown option --' . $name . '. Allowed options: --' . implode(', --', $allowed)
            );
        }

        if (array_key_exists($name, $options)) {
            throw new InvalidArgumentException('Option --' . $name . ' given more than once.');
        }

        $options[$name] = $parts[1] ?? true;
    }

    return $options;
}

/**
 * @param array<string, string|true> $options
 */
function e2e_required_option(array $options, string $name): string
{
    if (!isset($options[$name]) || $options[$name] === true || $options[$name] === '') {
        throw new InvalidArgumentException('Missing required option --' . $name . '=<value>.');
    }

    return (string) $options[$name];
}

/**
 * @param array<string, string|true> $options
 */
function e2e_option(array $options, string $name, ?string $default = null): ?string
{
    $value = $options[$name] ?? $default;

    return $value === true ? null : $value;
}

/**
 * @param array<string, string|true> $options
 */
function e2e_flag(array $options, string $name): bool
{
    return ($options[$name] ?? false) !== false;
}

/**
 * @return int[]
 */
function e2e_job_ids(array $options): array
{
    $jobIds = e2e_option($options, 'job-id');

    if ($jobIds === null) {
        return [];
    }

    return array_map(
        static fn (string $id) => (int) trim($id),
        explode(',', $jobIds)
    );
}

function e2e_store_exists(PDO $pdo, int $storeId): bool
{
    $statement = $pdo->prepare('SELECT COUNT(*) FROM ' . e2e_table('store') . ' WHERE store_id = ?');
    $statement->execute([$storeId]);

    return (int) $statement->fetchColumn() > 0;
}

/**
 * @param array<string, mixed> $row
 */
function e2e_insert_job(PDO $pdo, array $row): int
{
    $row = array_merge(
        [
            'pid' => null,
            'max_retries' => 3,
            'retries' => 0,
            'error_log' => '',
            'data_size' => 0,
            'created' => date('Y-m-d H:i:s'),
            'is_full_reindex' => 0,
            'store_id' => null,
        ],
        $row
    );

    $columns = array_keys($row);
    $sql = 'INSERT INTO ' . e2e_table('algoliasearch_queue')
        . ' (`' . implode('`, `', $columns) . '`)'
        . ' VALUES (' . implode(', ', array_fill(0, count($columns), '?')) . ')';

    $pdo->prepare($sql)->execute(array_values($row));

    return (int) $pdo->lastInsertId();
}

/**
 * @param array<string, string|true> $options
 */
function e2e_validate_json_option(array $options, string $name): ?string
{
    $value = e2e_option($options, $name);

    if ($value === null) {
        return null;
    }

    json_decode($value, true);

    if (json_last_error() !== JSON_ERROR_NONE) {
        throw new InvalidArgumentException('Option --' . $name . ' must be valid JSON: ' . json_last_error_msg());
    }

    return $value;
}

/**
 * @param array<string, string|true> $options
 *
 * @return array{0: string, 1: string, 2: int} path, scope, scope ID
 */
function e2e_config_target(array $options): array
{
    $scope = e2e_option($options, 'scope') ?? 'default';

    if (!in_array($scope, ['default', 'websites', 'stores'], true)) {
        throw new InvalidArgumentException('Option --scope must be one of: default, websites, stores.');
    }

    return [e2e_required_option($options, 'path'), $scope, (int) (e2e_option($options, 'scope-id') ?? '0')];
}

function e2e_usage(): string
{
    return <<<'USAGE'
        Usage: php lib/queue_fixtures.php <command> [--option=value ...]

        Commands:
          seed-job            --class=<fqcn> --method=<name> [--store=<id>] [--data=<json>]
                              [--max-retries=<n>] [--is-full-reindex=0|1] [--data-size=<n>]
          seed-failing-job    --store=<id> [--max-retries=<n>]
                              Seeds a job whose method is outside Job::ALLOWED_HANDLERS for a valid
                              store. Job::execute() rejects it, exercising the real failure path.
          seed-move-index     --store=<id> --tmp-index=<name> --index=<name>
                              Seeds the IndexMover::moveIndexWithSetSettings job.
          seed-config-job     --store=<id>
                              Seeds the IndicesConfigurator::saveConfigurationToAlgolia job.
          get                 (--job-id=<id[,id]> | --store=<id>) [--all] [--field=<column>]
                              Prints job rows as JSON, or a single raw column value.
          job-id              --store=<id>          Prints the lowest pending job ID for a store.
          count               [--job-id=<id[,id]>] [--store=<id>] [--class=<fqcn>]
                              [--method=<name>] [--pid=null|set]
                              Prints the number of matching queue rows.
          delete              (--job-id=<id[,id]> | --store=<id>)
                              Deletes matching queue rows and prints DELETED=<count>.
          nonexistent-store-id [--from=<id>] [--to=<id>]
                              Prints the first store ID absent from the store table (default 900-999).
          store-exists        --store=<id>          Prints yes/no, exits 1 when absent.
          max-log-id                                Prints the highest algoliasearch_queue_log ID.
          pending-stores                            Prints store IDs with claimable jobs, FIFO ordered.
          logs                [--after-id=<id>] [--store=<id[,id]>] [--field=<column>]
                              Prints queue log rows as a JSON array, or one raw column value per
                              matching row when --field is given.
          lock-timeout                              Prints @@innodb_lock_wait_timeout.
          config-get          --path=<path> [--scope=<scope>] [--scope-id=<id>]
                              Prints the raw core_config_data value; exits 3 when no row exists.
          config-set          --path=<path> --value=<value> [--scope=<scope>] [--scope-id=<id>]
                              Upserts a core_config_data row. Prints CONFIG=<path>=<value>.
          config-delete       --path=<path> [--scope=<scope>] [--scope-id=<id>]
                              Deletes matching rows. Prints DELETED=<count>.
                              Call bin/magento cache:clean config after any config write.
          ping                                      Prints OK when the database is reachable.
          help                                      Prints this message.
        USAGE;
}

/**
 * @param string[] $argv
 */
function e2e_queue_fixtures_main(array $argv): void
{
    $command = $argv[1] ?? 'help';
    $args = array_slice($argv, 2);

    try {
        switch ($command) {
            case 'seed-job':
                $options = e2e_parse_options(
                    $args,
                    ['class', 'method', 'store', 'data', 'max-retries', 'is-full-reindex', 'data-size']
                );
                $pdo = e2e_connect();
                $jobId = e2e_insert_job(
                    $pdo,
                    [
                        'class' => e2e_required_option($options, 'class'),
                        'method' => e2e_required_option($options, 'method'),
                        'data' => e2e_validate_json_option($options, 'data') ?? '{}',
                        'store_id' => e2e_option($options, 'store') !== null
                            ? (int) e2e_option($options, 'store')
                            : null,
                        'max_retries' => (int) (e2e_option($options, 'max-retries') ?? '3'),
                        'is_full_reindex' => (int) (e2e_option($options, 'is-full-reindex') ?? '0'),
                        'data_size' => (int) (e2e_option($options, 'data-size') ?? '0'),
                    ]
                );
                e2e_out('JOB_ID=' . $jobId);

                break;
            case 'seed-failing-job':
                $options = e2e_parse_options($args, ['store', 'max-retries']);
                $storeId = (int) e2e_required_option($options, 'store');
                $pdo = e2e_connect();

                if (!e2e_store_exists($pdo, $storeId)) {
                    e2e_error(
                        'Store ' . $storeId . ' does not exist. The failing job must target a valid store '
                        . 'so worker and orchestrator mode reach job execution instead of exiting during '
                        . 'store resolution.'
                    );
                }

                $jobId = e2e_insert_job(
                    $pdo,
                    [
                        // Real handler class, method outside Job::ALLOWED_HANDLERS: the allow-list
                        // check in Job::execute() throws, so claiming, retries and failure recording
                        // run exactly as they do for a handler that fails on its own.
                        'class' => 'Algolia\AlgoliaSearch\Service\Product\IndexBuilder',
                        'method' => 'e2e-invalid-handler',
                        'data' => '{}',
                        'store_id' => $storeId,
                        'max_retries' => (int) (e2e_option($options, 'max-retries') ?? '3'),
                        'data_size' => 1,
                        'is_full_reindex' => 1,
                    ]
                );
                e2e_out('JOB_ID=' . $jobId);

                break;
            case 'seed-move-index':
                $options = e2e_parse_options($args, ['store', 'tmp-index', 'index', 'max-retries']);
                $pdo = e2e_connect();
                $jobId = e2e_insert_job(
                    $pdo,
                    [
                        'class' => 'Algolia\AlgoliaSearch\Model\IndexMover',
                        'method' => 'moveIndexWithSetSettings',
                        'data' => json_encode([
                            'tmpIndexName' => e2e_required_option($options, 'tmp-index'),
                            'indexName' => e2e_required_option($options, 'index'),
                        ]),
                        'store_id' => (int) e2e_required_option($options, 'store'),
                        'max_retries' => (int) (e2e_option($options, 'max-retries') ?? '3'),
                        'is_full_reindex' => 0,
                    ]
                );
                e2e_out('JOB_ID=' . $jobId);

                break;
            case 'seed-config-job':
                $options = e2e_parse_options($args, ['store', 'max-retries']);
                $pdo = e2e_connect();
                $jobId = e2e_insert_job(
                    $pdo,
                    [
                        'class' => 'Algolia\AlgoliaSearch\Model\IndicesConfigurator',
                        'method' => 'saveConfigurationToAlgolia',
                        'data' => '{}',
                        'store_id' => (int) e2e_required_option($options, 'store'),
                        'max_retries' => (int) (e2e_option($options, 'max-retries') ?? '3'),
                        'data_size' => 1,
                    ]
                );
                e2e_out('JOB_ID=' . $jobId);

                break;
            case 'get':
                $options = e2e_parse_options($args, ['job-id', 'store', 'field', 'all']);
                $jobIds = e2e_job_ids($options);
                $storeId = e2e_option($options, 'store');

                if ($jobIds === [] && $storeId === null) {
                    throw new InvalidArgumentException('Provide --job-id=<id[,id]> or --store=<id>.');
                }

                $pdo = e2e_connect();
                $where = [];
                $params = [];

                if ($jobIds !== []) {
                    $where[] = 'job_id IN (' . implode(', ', array_fill(0, count($jobIds), '?')) . ')';
                    $params = array_merge($params, $jobIds);
                } else {
                    $where[] = 'store_id = ?';
                    $params[] = (int) $storeId;
                }

                $sql = 'SELECT job_id, store_id, class, method, data, pid, retries, max_retries,'
                    . ' error_log, is_full_reindex, data_size, locked_at, created'
                    . ' FROM ' . e2e_table('algoliasearch_queue')
                    . ' WHERE ' . implode(' AND ', $where)
                    . ' ORDER BY job_id';

                if (!e2e_flag($options, 'all')) {
                    $sql .= ' LIMIT 1';
                }

                $statement = $pdo->prepare($sql);
                $statement->execute($params);
                $rows = $statement->fetchAll();

                if ($rows === []) {
                    e2e_error('No matching queue job found.');
                }

                $field = e2e_option($options, 'field');

                if ($field !== null) {
                    $row = $rows[0];

                    if (!array_key_exists($field, $row)) {
                        throw new InvalidArgumentException('Unknown column "' . $field . '".');
                    }

                    e2e_out($row[$field] === null ? 'NULL' : (string) $row[$field]);

                    break;
                }

                e2e_out(json_encode(
                    e2e_flag($options, 'all') ? $rows : $rows[0],
                    JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES
                ));

                break;
            case 'job-id':
                $options = e2e_parse_options($args, ['store']);
                $storeId = (int) e2e_required_option($options, 'store');
                $pdo = e2e_connect();
                $statement = $pdo->prepare(
                    'SELECT job_id FROM ' . e2e_table('algoliasearch_queue')
                    . ' WHERE store_id = ? ORDER BY job_id LIMIT 1'
                );
                $statement->execute([$storeId]);
                $jobId = $statement->fetchColumn();

                if ($jobId === false) {
                    e2e_error('No queue job found for store ' . $storeId . '.');
                }

                e2e_out((string) $jobId);

                break;
            case 'count':
                $options = e2e_parse_options($args, ['job-id', 'store', 'class', 'method', 'pid']);
                $pdo = e2e_connect();
                $where = [];
                $params = [];
                $jobIds = e2e_job_ids($options);

                if ($jobIds !== []) {
                    $where[] = 'job_id IN (' . implode(', ', array_fill(0, count($jobIds), '?')) . ')';
                    $params = array_merge($params, $jobIds);
                }

                foreach (['store' => 'store_id', 'class' => 'class', 'method' => 'method'] as $key => $column) {
                    $value = e2e_option($options, $key);

                    if ($value !== null) {
                        $where[] = $column . ' = ?';
                        $params[] = $value;
                    }
                }

                $pid = e2e_option($options, 'pid');

                if ($pid === 'null') {
                    $where[] = 'pid IS NULL';
                } elseif ($pid === 'set') {
                    $where[] = 'pid IS NOT NULL';
                } elseif ($pid !== null) {
                    $where[] = 'pid = ?';
                    $params[] = (int) $pid;
                }

                $sql = 'SELECT COUNT(*) FROM ' . e2e_table('algoliasearch_queue');

                if ($where !== []) {
                    $sql .= ' WHERE ' . implode(' AND ', $where);
                }

                $statement = $pdo->prepare($sql);
                $statement->execute($params);
                e2e_out((string) (int) $statement->fetchColumn());

                break;
            case 'delete':
                $options = e2e_parse_options($args, ['job-id', 'store']);
                $jobIds = e2e_job_ids($options);
                $storeId = e2e_option($options, 'store');

                if ($jobIds === [] && $storeId === null) {
                    throw new InvalidArgumentException(
                        'Provide --job-id=<id[,id]> or --store=<id>; refusing to delete the whole queue.'
                    );
                }

                $pdo = e2e_connect();
                $where = [];
                $params = [];

                if ($jobIds !== []) {
                    $where[] = 'job_id IN (' . implode(', ', array_fill(0, count($jobIds), '?')) . ')';
                    $params = array_merge($params, $jobIds);
                } else {
                    $where[] = 'store_id = ?';
                    $params[] = (int) $storeId;
                }

                $statement = $pdo->prepare(
                    'DELETE FROM ' . e2e_table('algoliasearch_queue') . ' WHERE ' . implode(' AND ', $where)
                );
                $statement->execute($params);
                e2e_out('DELETED=' . $statement->rowCount());

                break;
            case 'nonexistent-store-id':
                $options = e2e_parse_options($args, ['from', 'to']);
                $from = (int) (e2e_option($options, 'from') ?? '900');
                $to = (int) (e2e_option($options, 'to') ?? '999');
                $pdo = e2e_connect();

                for ($candidate = $from; $candidate <= $to; $candidate++) {
                    if (!e2e_store_exists($pdo, $candidate)) {
                        e2e_out((string) $candidate);
                        exit(0);
                    }
                }

                e2e_error('Every candidate store ID in ' . $from . '-' . $to . ' is in use.');

                break;
            case 'store-exists':
                $options = e2e_parse_options($args, ['store']);
                $storeId = (int) e2e_required_option($options, 'store');
                $exists = e2e_store_exists(e2e_connect(), $storeId);
                e2e_out($exists ? 'yes' : 'no');
                exit($exists ? 0 : 1);
            case 'max-log-id':
                $pdo = e2e_connect();
                e2e_out((string) (int) $pdo->query(
                    'SELECT COALESCE(MAX(id), 0) FROM ' . e2e_table('algoliasearch_queue_log')
                )->fetchColumn());

                break;
            case 'logs':
                $options = e2e_parse_options($args, ['after-id', 'store', 'field']);
                $afterId = (int) (e2e_option($options, 'after-id') ?? '0');
                $columns = ['id', 'started', 'duration', 'processed_jobs', 'with_empty_queue', 'store_id', 'run_id'];
                $where = ['id > ?'];
                $params = [$afterId];
                $storeOption = e2e_option($options, 'store');

                if ($storeOption !== null) {
                    $storeIds = array_map(
                        static fn (string $id) => (int) trim($id),
                        explode(',', $storeOption)
                    );
                    $where[] = 'store_id IN (' . implode(', ', array_fill(0, count($storeIds), '?')) . ')';
                    $params = array_merge($params, $storeIds);
                }

                $field = e2e_option($options, 'field');

                if ($field !== null && !in_array($field, $columns, true)) {
                    throw new InvalidArgumentException(
                        'Unknown log column "' . $field . '". Allowed columns: ' . implode(', ', $columns)
                    );
                }

                $pdo = e2e_connect();
                $statement = $pdo->prepare(
                    'SELECT ' . implode(', ', $columns)
                    . ' FROM ' . e2e_table('algoliasearch_queue_log')
                    . ' WHERE ' . implode(' AND ', $where) . ' ORDER BY id'
                );
                $statement->execute($params);
                $rows = $statement->fetchAll();

                if ($field !== null) {
                    foreach ($rows as $row) {
                        e2e_out($row[$field] === null ? 'NULL' : (string) $row[$field]);
                    }

                    break;
                }

                e2e_out(json_encode($rows, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES));

                break;
            case 'pending-stores':
                $pdo = e2e_connect();
                $statement = $pdo->query(
                    'SELECT store_id FROM ' . e2e_table('algoliasearch_queue')
                    . ' WHERE pid IS NULL AND retries < max_retries AND store_id IS NOT NULL'
                    . ' GROUP BY store_id ORDER BY MIN(job_id)'
                );

                foreach ($statement->fetchAll(PDO::FETCH_COLUMN) as $storeId) {
                    e2e_out((string) $storeId);
                }

                break;
            case 'lock-timeout':
                $pdo = e2e_connect();
                e2e_out((string) (int) $pdo->query('SELECT @@innodb_lock_wait_timeout')->fetchColumn());

                break;
            case 'config-get':
                $options = e2e_parse_options($args, ['path', 'scope', 'scope-id']);
                [$path, $scope, $scopeId] = e2e_config_target($options);
                $statement = e2e_connect()->prepare(
                    'SELECT value FROM ' . e2e_table('core_config_data')
                    . ' WHERE scope = ? AND scope_id = ? AND path = ?'
                );
                $statement->execute([$scope, $scopeId, $path]);
                $value = $statement->fetchColumn();

                if ($value === false) {
                    exit(3);
                }

                e2e_out($value === null ? '' : (string) $value);

                break;
            case 'config-set':
                $options = e2e_parse_options($args, ['path', 'value', 'scope', 'scope-id']);
                [$path, $scope, $scopeId] = e2e_config_target($options);

                if (!array_key_exists('value', $options) || $options['value'] === true) {
                    throw new InvalidArgumentException(
                        'Missing required option --value=<value> (an empty value is allowed).'
                    );
                }

                $value = (string) $options['value'];
                e2e_connect()->prepare(
                    'INSERT INTO ' . e2e_table('core_config_data')
                    . ' (scope, scope_id, path, value, updated_at) VALUES (?, ?, ?, ?, NOW())'
                    . ' ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = NOW()'
                )->execute([$scope, $scopeId, $path, $value]);
                e2e_out('CONFIG=' . $path . '=' . $value);

                break;
            case 'config-delete':
                $options = e2e_parse_options($args, ['path', 'scope', 'scope-id']);
                [$path, $scope, $scopeId] = e2e_config_target($options);
                $statement = e2e_connect()->prepare(
                    'DELETE FROM ' . e2e_table('core_config_data')
                    . ' WHERE scope = ? AND scope_id = ? AND path = ?'
                );
                $statement->execute([$scope, $scopeId, $path]);
                e2e_out('DELETED=' . $statement->rowCount());

                break;
            case 'ping':
                e2e_connect();
                e2e_out('OK');

                break;
            case 'help':
                fwrite(STDOUT, e2e_usage() . PHP_EOL);

                break;
            default:
                fwrite(STDERR, 'ERROR: unknown command "' . $command . '".' . PHP_EOL . e2e_usage() . PHP_EOL);
                exit(2);
        }
    } catch (Throwable $e) {
        e2e_error($e->getMessage());
    }
}

if (PHP_SAPI === 'cli' && isset($argv[0]) && realpath($argv[0]) === __FILE__) {
    e2e_queue_fixtures_main($argv);
}
