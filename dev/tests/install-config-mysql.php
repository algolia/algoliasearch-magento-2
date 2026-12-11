<?php

return [
    'db-host' => 'localhost',
    'db-user' => 'root',
    'db-password' => '123123q',
    'db-name' => 'magento_integration_tests',
    'db-prefix' => '',
    'backend-frontname' => 'backend',
    // An algolia backend search is avaialble, but it is not an installer-selectable 
    // engine. This is because Magento\Setup\Model\SearchConfigOptionsList hardcodes 
    // `elasticsearch8/opensearch`. The adapter registers at runtime instead.
    // So install with OpenSearch first, so that the adapter test suite can select 
    // Algolia via @magentoConfigFixture (default/catalog/search/engine algolia).
    // See https://github.com/algolia/algoliasearch-adapter-magento-2 for details.
    'search-engine' => 'opensearch',
    'opensearch-host' => 'localhost',
    'opensearch-port' => 9200,
    'admin-user' => \Magento\TestFramework\Bootstrap::ADMIN_NAME,
    'admin-password' => \Magento\TestFramework\Bootstrap::ADMIN_PASSWORD,
    'admin-email' => \Magento\TestFramework\Bootstrap::ADMIN_EMAIL,
    'admin-firstname' => \Magento\TestFramework\Bootstrap::ADMIN_FIRSTNAME,
    'admin-lastname' => \Magento\TestFramework\Bootstrap::ADMIN_LASTNAME,
    'disable-modules' => 'Magento_WebapiSecurity,Magento_Amqp',
];
