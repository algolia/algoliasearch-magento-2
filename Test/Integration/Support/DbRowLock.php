<?php

namespace Algolia\AlgoliaSearch\Test\Integration\Support;

use InvalidArgumentException;
use Magento\Framework\App\DeploymentConfig;
use Magento\TestFramework\Helper\Bootstrap;
use PDO;
use RuntimeException;
use Throwable;

/**
 * Holds an InnoDB row lock from a second raw PDO connection.
 *
 * The lock is a transaction lock that stays held until release() is called which ends the
 * transaction. Using a dedicated connection keeps the open transaction off the test
 * process's Magento connection and models another storage client contending for the same row.
 */
final class DbRowLock
{
    private bool $released = false;

    private function __construct(private readonly PDO $connection)
    {
    }

    /**
     * Starts a transaction and locks the single row until release() is called.
     */
    public static function hold(string $table, string $keyColumn, int|string $key): self
    {
        self::assertIdentifier($table);
        self::assertIdentifier($keyColumn);

        $connection = self::openConnection();
        $connection->beginTransaction();

        try {
            $statement = $connection->prepare(sprintf(
                'SELECT `%s` FROM `%s` WHERE `%s` = ? FOR UPDATE',
                $keyColumn,
                $table,
                $keyColumn
            ));
            $statement->execute([$key]);

            if ($statement->fetchAll() === []) {
                throw new RuntimeException(
                    sprintf('No row in %s with %s = %s to lock.', $table, $keyColumn, $key)
                );
            }
        } catch (Throwable $exception) {
            $connection->rollBack();

            throw $exception;
        }

        return new self($connection);
    }

    /**
     * The second connection, for callers that need to change session or server state while
     * the lock is held.
     */
    public function getConnection(): PDO
    {
        return $this->connection;
    }

    /**
     * The server-side connection ID, which is also the session's thread ID in
     * information_schema.INNODB_TRX. Callers use it to attribute a lock wait to this session
     * rather than to any other lock on the server.
     */
    public function getConnectionId(): int
    {
        return (int) $this->connection->query('SELECT CONNECTION_ID()')->fetchColumn();
    }

    public function release(): void
    {
        if ($this->released) {
            return;
        }

        $this->released = true;

        if ($this->connection->inTransaction()) {
            $this->connection->rollBack();
        }
    }

    /**
     * Obtain a brand-new connection outside the test process.
     *
     * @throws \Magento\Framework\Exception\FileSystemException
     * @throws \Magento\Framework\Exception\RuntimeException
     */
    private static function openConnection(): PDO
    {
        /** @var DeploymentConfig $deploymentConfig */
        $deploymentConfig = Bootstrap::getObjectManager()->get(DeploymentConfig::class);

        /** @var array{host: string, dbname: string, username: string, password: string, port?: string|int} $config */
        $config = (array) $deploymentConfig->get('db/connection/default');
        $port = (int) ($config['port'] ?? 3306);

        return new PDO(
            sprintf('mysql:host=%s;port=%d;dbname=%s;charset=utf8mb4', $config['host'], $port, $config['dbname']),
            $config['username'],
            $config['password'],
            [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]
        );
    }

    private static function assertIdentifier(string $identifier): void
    {
        if (preg_match('/^[A-Za-z_][A-Za-z0-9_]*$/', $identifier) !== 1) {
            throw new InvalidArgumentException('Invalid SQL identifier: ' . $identifier);
        }
    }
}
