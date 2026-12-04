<?php

/**
 * Shared assertion helpers for the shipped e2e assets.
 *
 * Use it as a library (require it from a PHP helper) or as a CLI so shell scenarios can
 * assert on exit codes, command output and fixture values:
 *
 *   php lib/assert.php equals "$actual" "$expected" "message"
 *   php lib/assert.php contains "$output" "failed" "worker reported a failure"
 *
 * Every assertion prints exactly one PASS or FAIL line on stdout. The process exits
 * non-zero when at least one assertion failed, so scenarios can rely on `set -e`.
 */

function e2e_assert_pass(string $message): void
{
    fwrite(STDOUT, 'PASS: ' . $message . PHP_EOL);
}

function e2e_assert_fail(string $message, string $detail = ''): void
{
    $GLOBALS['e2e_assert_failures'] = ($GLOBALS['e2e_assert_failures'] ?? 0) + 1;

    $suffix = $detail === '' ? '' : ' (' . $detail . ')';
    fwrite(STDOUT, 'FAIL: ' . $message . $suffix . PHP_EOL);
}

function e2e_assert_equals(mixed $actual, mixed $expected, string $message): void
{
    if ((string) $actual === (string) $expected) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'expected "' . (string) $expected . '", got "' . (string) $actual . '"');
}

function e2e_assert_not_equals(mixed $actual, mixed $unexpected, string $message): void
{
    if ((string) $actual !== (string) $unexpected) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'did not expect "' . (string) $unexpected . '"');
}

function e2e_assert_contains(string $haystack, string $needle, string $message): void
{
    if (str_contains($haystack, $needle)) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'output does not contain "' . $needle . '"');
}

function e2e_assert_not_contains(string $haystack, string $needle, string $message): void
{
    if (!str_contains($haystack, $needle)) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'output unexpectedly contains "' . $needle . '"');
}

/**
 * @param string $regex Extended regular expression without delimiters
 */
function e2e_assert_matches(string $actual, string $regex, string $message): void
{
    if (preg_match('#' . str_replace('#', '\\#', $regex) . '#', $actual) === 1) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'no match for /' . $regex . '/');
}

/**
 * @param string $regex Extended regular expression without delimiters
 */
function e2e_assert_not_matches(string $actual, string $regex, string $message): void
{
    if (preg_match('#' . str_replace('#', '\\#', $regex) . '#', $actual) !== 1) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'unexpected match for /' . $regex . '/');
}

function e2e_assert_true(mixed $actual, string $message): void
{
    if (filter_var($actual, FILTER_VALIDATE_BOOLEAN)) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'expected a true value, got "' . (string) $actual . '"');
}

function e2e_assert_false(mixed $actual, string $message): void
{
    if (!filter_var($actual, FILTER_VALIDATE_BOOLEAN)) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'expected a false value, got "' . (string) $actual . '"');
}

function e2e_assert_empty(string $actual, string $message): void
{
    if ($actual === '') {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'expected an empty value, got "' . $actual . '"');
}

function e2e_assert_not_empty(string $actual, string $message): void
{
    if ($actual !== '') {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'expected a non-empty value');
}

function e2e_assert_null(string $actual, string $message): void
{
    if ($actual === '' || strcasecmp($actual, 'null') === 0) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'expected null, got "' . $actual . '"');
}

function e2e_assert_not_null(string $actual, string $message): void
{
    if ($actual !== '' && strcasecmp($actual, 'null') !== 0) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'expected a non-null value');
}

function e2e_assert_greater_or_equal(mixed $actual, mixed $minimum, string $message): void
{
    if ((float) $actual >= (float) $minimum) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'expected >= ' . (string) $minimum . ', got ' . (string) $actual);
}

function e2e_assert_less_or_equal(mixed $actual, mixed $maximum, string $message): void
{
    if ((float) $actual <= (float) $maximum) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'expected <= ' . (string) $maximum . ', got ' . (string) $actual);
}

function e2e_assert_file_exists(string $path, string $message): void
{
    if (is_file($path)) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'file not found: ' . $path);
}

function e2e_assert_file_not_exists(string $path, string $message): void
{
    if (!is_file($path)) {
        e2e_assert_pass($message);

        return;
    }

    e2e_assert_fail($message, 'file unexpectedly exists: ' . $path);
}

/**
 * Terminates the process. When no explicit code is given, any recorded failure exits 1.
 */
function e2e_assert_exit(?int $exitCode = null): never
{
    if ($exitCode !== null) {
        exit($exitCode);
    }

    exit(($GLOBALS['e2e_assert_failures'] ?? 0) > 0 ? 1 : 0);
}

function e2e_assert_usage(): string
{
    return <<<'USAGE'
        Usage: php lib/assert.php <command> <arguments...>

        Commands:
          equals <actual> <expected> <message>
          not-equals <actual> <unexpected> <message>
          contains <haystack> <needle> <message>
          not-contains <haystack> <needle> <message>
          matches <actual> <regex> <message>          (regex without delimiters)
          not-matches <actual> <regex> <message>
          true|false <actual> <message>
          empty|non-empty <actual> <message>
          null|not-null <actual> <message>
          ge|le <actual> <boundary> <message>
          file-exists|file-not-exists <path> <message>
        USAGE;
}

function e2e_assert_cli_arguments(array $args, int $count): array
{
    if (count($args) < $count) {
        fwrite(STDERR, 'ERROR: missing arguments.' . PHP_EOL . e2e_assert_usage() . PHP_EOL);
        exit(2);
    }

    return array_slice($args, 0, $count);
}

function e2e_assert_cli(array $argv): void
{
    $command = $argv[1] ?? '';
    $args = array_slice($argv, 2);

    switch ($command) {
        case 'equals':
            [$actual, $expected, $message] = e2e_assert_cli_arguments($args, 3);
            e2e_assert_equals($actual, $expected, $message);

            break;
        case 'not-equals':
            [$actual, $unexpected, $message] = e2e_assert_cli_arguments($args, 3);
            e2e_assert_not_equals($actual, $unexpected, $message);

            break;
        case 'contains':
            [$haystack, $needle, $message] = e2e_assert_cli_arguments($args, 3);
            e2e_assert_contains($haystack, $needle, $message);

            break;
        case 'not-contains':
            [$haystack, $needle, $message] = e2e_assert_cli_arguments($args, 3);
            e2e_assert_not_contains($haystack, $needle, $message);

            break;
        case 'matches':
            [$actual, $regex, $message] = e2e_assert_cli_arguments($args, 3);
            e2e_assert_matches($actual, $regex, $message);

            break;
        case 'not-matches':
            [$actual, $regex, $message] = e2e_assert_cli_arguments($args, 3);
            e2e_assert_not_matches($actual, $regex, $message);

            break;
        case 'true':
            [$actual, $message] = e2e_assert_cli_arguments($args, 2);
            e2e_assert_true($actual, $message);

            break;
        case 'false':
            [$actual, $message] = e2e_assert_cli_arguments($args, 2);
            e2e_assert_false($actual, $message);

            break;
        case 'empty':
            [$actual, $message] = e2e_assert_cli_arguments($args, 2);
            e2e_assert_empty($actual, $message);

            break;
        case 'non-empty':
            [$actual, $message] = e2e_assert_cli_arguments($args, 2);
            e2e_assert_not_empty($actual, $message);

            break;
        case 'null':
            [$actual, $message] = e2e_assert_cli_arguments($args, 2);
            e2e_assert_null($actual, $message);

            break;
        case 'not-null':
            [$actual, $message] = e2e_assert_cli_arguments($args, 2);
            e2e_assert_not_null($actual, $message);

            break;
        case 'ge':
            [$actual, $boundary, $message] = e2e_assert_cli_arguments($args, 3);
            e2e_assert_greater_or_equal($actual, $boundary, $message);

            break;
        case 'le':
            [$actual, $boundary, $message] = e2e_assert_cli_arguments($args, 3);
            e2e_assert_less_or_equal($actual, $boundary, $message);

            break;
        case 'file-exists':
            [$path, $message] = e2e_assert_cli_arguments($args, 2);
            e2e_assert_file_exists($path, $message);

            break;
        case 'file-not-exists':
            [$path, $message] = e2e_assert_cli_arguments($args, 2);
            e2e_assert_file_not_exists($path, $message);

            break;
        case 'help':
            fwrite(STDOUT, e2e_assert_usage() . PHP_EOL);
            e2e_assert_exit(0);
        default:
            fwrite(STDERR, 'ERROR: unknown command "' . $command . '".' . PHP_EOL . e2e_assert_usage() . PHP_EOL);
            e2e_assert_exit(2);
    }

    e2e_assert_exit();
}

if (PHP_SAPI === 'cli' && isset($argv[0]) && realpath($argv[0]) === __FILE__) {
    e2e_assert_cli($argv);
}
