<?php

namespace Algolia\AlgoliaSearch\Model\Indexer;

use Algolia\AlgoliaSearch\Service\AlgoliaCredentialsManager;
use Magento\Framework\Indexer\IndexerInterface;
use Magento\Framework\Indexer\IndexerRegistry;
use Magento\Framework\Model\AbstractModel;

class PageObserver
{
    public function __construct(
        protected IndexerRegistry $indexerRegistry,
        protected AlgoliaCredentialsManager $algoliaCredentialsManager
    ) {}

    public function beforeSave(
        \Magento\Cms\Model\ResourceModel\Page $pageResource,
        AbstractModel $page
    ) {
        if (!$this->algoliaCredentialsManager->checkCredentialsWithSearchOnlyAPIKey()) {
            return [$page];
        }

        $pageResource->addCommitCallback(function () use ($page) {
            $indexer = $this->getIndexer();
            if (!$indexer->isScheduled()) {
                $indexer->reindexRow($page->getId());
            }
        });

        return [$page];
    }

    public function beforeDelete(
        \Magento\Cms\Model\ResourceModel\Page $pageResource,
        AbstractModel $page
    ) {
        if (!$this->algoliaCredentialsManager->checkCredentialsWithSearchOnlyAPIKey()) {
            return [$page];
        }

        $pageResource->addCommitCallback(function () use ($page) {
            $indexer = $this->getIndexer();
            if (!$indexer->isScheduled()) {
                $indexer->reindexRow($page->getId());
            }
        });

        return [$page];
    }

    protected function getIndexer(): IndexerInterface
    {
        return $this->indexerRegistry->get('algolia_pages');
    }
}
