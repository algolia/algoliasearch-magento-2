<?php

namespace Algolia\AlgoliaSearch\Test\Unit\Model\Indexer;

use Algolia\AlgoliaSearch\Model\Indexer\PageObserver;
use Algolia\AlgoliaSearch\Service\AlgoliaCredentialsManager;
use Algolia\AlgoliaSearch\Test\TestCase;
use Magento\Cms\Model\Page;
use Magento\Cms\Model\ResourceModel\Page as PageResourceModel;
use Magento\Framework\Indexer\IndexerInterface;
use Magento\Framework\Indexer\IndexerRegistry;

class PageObserverTest extends TestCase
{
    protected function createObjectToTest(
        ?IndexerInterface $pageIndexer = null,
        ?AlgoliaCredentialsManager $algoliaCredentialsManager = null,
    ): PageObserver {
        $indexerRegistry = $this->createStub(IndexerRegistry::class);
        $indexerRegistry->method('get')->willReturnMap([
            ['algolia_pages', $pageIndexer ?? $this->createStub(IndexerInterface::class)],
        ]);

        return new PageObserver(
            $indexerRegistry,
            $algoliaCredentialsManager ?? $this->createStub(AlgoliaCredentialsManager::class),
        );
    }

    public function testConstructionDoesNotResolveTheIndexer(): void
    {
        $indexerRegistry = $this->createMock(IndexerRegistry::class);
        $indexerRegistry->expects($this->never())->method('get');

        $observer = new PageObserver(
            $indexerRegistry,
            $this->createStub(AlgoliaCredentialsManager::class),
        );

        $this->assertInstanceOf(PageObserver::class, $observer);
    }

    public function testBeforeSaveReturnsEarlyWhenCredentialsInvalid(): void
    {
        $algoliaCredentialsManager = $this->createStub(AlgoliaCredentialsManager::class);
        $algoliaCredentialsManager->method('checkCredentialsWithSearchOnlyAPIKey')->willReturn(false);

        $indexerRegistry = $this->createMock(IndexerRegistry::class);
        $indexerRegistry->expects($this->never())->method('get');

        $pageResource = $this->createMock(PageResourceModel::class);
        $pageResource->expects($this->never())->method('addCommitCallback');

        $page = $this->createStub(Page::class);

        $observer = new PageObserver($indexerRegistry, $algoliaCredentialsManager);

        $this->assertSame([$page], $observer->beforeSave($pageResource, $page));
    }

    public function testBeforeSaveCallbackReindexesPageWhenNotScheduled(): void
    {
        $pageId = 7;

        $algoliaCredentialsManager = $this->createStub(AlgoliaCredentialsManager::class);
        $algoliaCredentialsManager->method('checkCredentialsWithSearchOnlyAPIKey')->willReturn(true);

        $pageIndexer = $this->createMock(IndexerInterface::class);
        $pageIndexer->method('isScheduled')->willReturn(false);
        $pageIndexer->expects($this->once())->method('reindexRow')->with($pageId);

        $observer = $this->createObjectToTest(
            pageIndexer: $pageIndexer,
            algoliaCredentialsManager: $algoliaCredentialsManager,
        );

        $page = $this->createStub(Page::class);
        $page->method('getId')->willReturn($pageId);

        $this->callAndInvokeCommitCallback($observer, 'beforeSave', $page);
    }

    public function testBeforeSaveCallbackSkipsReindexWhenScheduled(): void
    {
        $algoliaCredentialsManager = $this->createStub(AlgoliaCredentialsManager::class);
        $algoliaCredentialsManager->method('checkCredentialsWithSearchOnlyAPIKey')->willReturn(true);

        $pageIndexer = $this->createMock(IndexerInterface::class);
        $pageIndexer->method('isScheduled')->willReturn(true);
        $pageIndexer->expects($this->never())->method('reindexRow');

        $observer = $this->createObjectToTest(
            pageIndexer: $pageIndexer,
            algoliaCredentialsManager: $algoliaCredentialsManager,
        );

        $page = $this->createStub(Page::class);

        $this->callAndInvokeCommitCallback($observer, 'beforeSave', $page);
    }

    public function testBeforeDeleteReturnsEarlyWhenCredentialsInvalid(): void
    {
        $algoliaCredentialsManager = $this->createStub(AlgoliaCredentialsManager::class);
        $algoliaCredentialsManager->method('checkCredentialsWithSearchOnlyAPIKey')->willReturn(false);

        $indexerRegistry = $this->createMock(IndexerRegistry::class);
        $indexerRegistry->expects($this->never())->method('get');

        $pageResource = $this->createMock(PageResourceModel::class);
        $pageResource->expects($this->never())->method('addCommitCallback');

        $page = $this->createStub(Page::class);

        $observer = new PageObserver($indexerRegistry, $algoliaCredentialsManager);

        $this->assertSame([$page], $observer->beforeDelete($pageResource, $page));
    }

    public function testBeforeDeleteCallbackReindexesPageWhenNotScheduled(): void
    {
        $pageId = 9;

        $algoliaCredentialsManager = $this->createStub(AlgoliaCredentialsManager::class);
        $algoliaCredentialsManager->method('checkCredentialsWithSearchOnlyAPIKey')->willReturn(true);

        $pageIndexer = $this->createMock(IndexerInterface::class);
        $pageIndexer->method('isScheduled')->willReturn(false);
        $pageIndexer->expects($this->once())->method('reindexRow')->with($pageId);

        $observer = $this->createObjectToTest(
            pageIndexer: $pageIndexer,
            algoliaCredentialsManager: $algoliaCredentialsManager,
        );

        $page = $this->createStub(Page::class);
        $page->method('getId')->willReturn($pageId);

        $this->callAndInvokeCommitCallback($observer, 'beforeDelete', $page);
    }

    private function callAndInvokeCommitCallback(PageObserver $observer, string $method, Page $page): void
    {
        $capturedCallback = null;
        $pageResource = $this->createStub(PageResourceModel::class);
        $pageResource->method('addCommitCallback')
            ->willReturnCallback(function (callable $callback) use (&$capturedCallback) {
                $capturedCallback = $callback;
            });

        $this->assertSame([$page], $observer->$method($pageResource, $page));
        $this->assertNotNull($capturedCallback);
        $capturedCallback();
    }
}
