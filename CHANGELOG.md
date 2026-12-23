# CHANGE LOG

## 3.20.0

### Features
#### Parallel indexing
- Added store-aware job claiming to the queue, groundwork for store-partitioned indexing where one worker process runs per store view.
    - `Queue::runCron()`, `run()`, `getJobs()` and `fetchJobs()` accept a trailing optional `?int $storeId`. When given, jobs are claimed with a SQL `store_id` filter and failed-job cleanup stays scoped to the same store.
    - `Queue::discoverPendingStoreIds(): int[]` returns, ascending, the stores that have claimable jobs.
    - Store-scoped workers never claim `store_id IS NULL` rows; sequential (unfiltered) processing still drains them.
    - There is no behavior change when no store ID is passed.
- Added worker mode to `algolia:queue:process`: passing store ID(s) processes only those stores' jobs under a non-blocking per-store lock, so cron and one worker per store view can run concurrently without double-processing. A store already being drained is skipped, and a failure on one store does not abort the remaining stores. 
- Added queue concurrency configuration (Stores > Configuration > Algolia Search > Indexing Queue / Cron):
    - "Maximum parallel queue processes" sets how many parallel worker processes the queue orchestrator may spawn. The default `1` applies no parallelization; `0` means auto, resolving to one less than the detected CPU core count.
    - "Maximum auto-detected parallel processes" bounds the auto-resolved value (default 4). Explicit admin values and the CLI option bypass this cap.
    - `algolia:queue:process` gains a `--max-processes=N` option that takes precedence over the admin configuration and prints the effective value. Values below 1 are rejected.
    - Resolution is centralized in the new `Model\Queue\MaxProcessesResolver` service with precedence CLI override > admin configuration > auto-detection.
- Added orchestrator mode to `algolia:queue:process` and the built-in cron job: a no-argument run with an effective maximum of more than one parallel process discovers the stores that have pending jobs, spawns one child worker process per store
    - Falls back to the legacy sequential run when the effective maximum is 1, when process spawning is unsupported, or when store-agnostic (`store_id` NULL) rows are pending, since only the sequential path drains them.
    - Applies a non-blocking orchestrator lock (`algolia_queue_process`); when it is already held, the run warns and exits 0.
    - New `--sequential` option forces the legacy sequential run
    - The cron job (`algolia_queue_process` in the `algolia` group) dispatches through the same shared orchestrator service when parallel processing is enabled ("Maximum parallel queue processes" other than `1`); with the default configuration it runs the legacy sequential queue unchanged. Orchestrator lines go to `var/log/algolia.log` and the job never throws for per-store failures.
    - Queue progress reporting moved behind the new `Api\QueueReporterInterface`, the single output funnel for the orchestrator and its workers
    - Run-log correlation: each orchestrator tick now generates a run ID, passed to workers via the internal `--run-id` option and recorded with the store ID in the new `store_id` and `run_id` columns of `algoliasearch_queue_log`. Sequential runs leave both `NULL`.
    - Worker output is relayed line by line with a `[Store 2 (English)]` prefix
- Added `Queue::addJob(JobDefinition, ?JobContext)` as the canonical enqueue entry point, backed by the readonly DTOs `Model\Data\Queue\JobDefinition` and `Model\Data\Queue\JobContext`.
    - `JobDefinition::$storeId` is non-nullable and is the single source of truth for the job's store: it is persisted in the `store_id` column instead of the serialized payload, so job merging cannot cross store boundaries.
    - Jobs enqueued before this release keep draining unchanged. All in-tree enqueuers now use `addJob()`.
- Added a Store view column (sortable) and a Store view select filter to the Indexing Queue admin grid.
    - The shared `StoreView` grid renderer now guards against rows whose store view was deleted after the job was enqueued, rendering `Store ID: N (deleted)` instead of throwing. This also fixes the landing pages and search queries grids that share the renderer.
    - Rows without a store render an empty cell instead of being mislabeled "All Store Views".

#### Pricing V2
- Complete rewrite of the pricing calculation system introducing a service-oriented architecture with clear separation of concerns.
- Uses dedicated pricing services per product type (`Service/Product/Pricing/*`),
- Introduced strategy pattern for customer group handling,
- Introduced typed interfaces replacing the legacy `Helper/Entity/Product/PriceManager` classes.
- Introduced key components include `PricingStrategyResolver` for dynamic strategy resolution, `PriceDataFormatter` for centralized formatting,
- Introduced `CatalogRulesManager` and `CustomerGroupsManager` for rule and group handling, and store-aware collection caching.
- Opt-in via configuration (`Stores > Configuration > Algolia Search > Indexing Settings > Pricing Version`).


### Updates
- Added an indexed `store_id` column to the `algoliasearch_queue` table, backfilled by a data patch for existing jobs (rows whose store cannot be determined remain `NULL`).
- Deprecated `Queue::addToQueue()`. Third-party callers should migrate to `Queue::addJob()` with a `JobDefinition`.
- Migrated queue related configuration from `ConfigHelper` to `QueueHelper` equivalents, which read the same configuration paths. 
- Simplified store-scoped runs of `algolia:queue:clear`: pending jobs are now deleted by the `store_id` column instead of JSON filtering on the serialized payload. Legacy rows whose store is only inside the payload are no longer matched by a store-scoped clear, but a run without store arguments still removes them.
- Refactor item count display in categories autocomplete template (thanks @joe-vortex)

### Bug fixes
- Fixed `setup:install` failing with `Invalid entity_type specified: customer` when `Magento_Cms` installs before `Magento_Customer`, by lazy-loading the page observer's DI dependencies and resolving the `algolia_pages` indexer only when a page reindex is needed.
- Scoped queue failure tracking to the store of the failing job. Previously a failure in one store made `Queue::run()` skip `moveIndexWithSetSettings` for every subsequent store of the same pass, leaving their index settings silently stale.
- Fixed a potential fatal error when claiming legacy queue rows whose `store_id` is `NULL` while resolving the batch size.

### Breaking changes
- The no-argument run of `algolia:queue:process` now exits with code 1 when Algolia credentials are missing, instead of the legacy 0.
- A store-scoped run of `algolia:queue:process <storeId>` now exits with code 1 when that store had failed jobs (previously 0). Scripts keying on the exit code are affected.
- Changed the signature of the `protected` methods `Queue::getJobs()` and `Queue::fetchJobs()` to accept a trailing optional `?int $storeId` parameter. Third-party subclasses overriding these methods must update their signatures.
- Changed the signature of the `protected` method `Queue::getStoreMaxBatchSize()` from a required `int $storeId` to a nullable trailing optional `?int $storeId = null`.
- Replaced the `protected` property `Queue::$noOfFailedJobs` (int counter) with the per-store failure map `Queue::$noOfFailedJobsByStore` (keyed by store ID, with jobs without a store tracked under `Queue::NO_STORE`).
- Added new constructor dependencies:
    - `ProcessQueueCommand` (`StoreNameFetcher`, `QueueOrchestrator`, `QueueWorker`, `MaxProcessesResolver`), `Queue` (`QueueHelper`, `JobContextFactory`) and the five `Service/*/BatchQueueProcessor` classes (`JobDefinitionFactory`, `JobContextFactory`). 
    - `Block\Algolia`, `Block\Adminhtml\Queue\Status`, `Controller\Adminhtml\Queue\Index`, `Block\Adminhtml\Reindex\AbstractReindexAllButton`, `Controller\Adminhtml\IndexingManager\Reindex`, `Helper\Configuration\NoticeHelper` and `ViewModel\Adminhtml\IndexingManager\Form` now require `Helper\Configuration\QueueHelper`. `Block\Configuration` inherits the dependency from `Block\Algolia`.
- Only code instantiating these classes directly is affected.

## 3.19.2

### Features
- Introduced "Asynchronous configuration save" feature for multi-stores setup experiencing very long saving time.

### Bug fixes
- Removed virtual type queue archive grid collection and added regular type instead.

## 3.19.1

### Updates
- Updated `IndexSettingsHandler::setSettings`:
    - It now fetches the remote settings once, runs preservation, then threads that same payload into the comparator.
    - It now use multiple `IndexSettingsComparator::matches()` for settings both forwarded and non-forwarded to replicas to ensure no no-op operations are sent to the dashboard.
    - Removed `waitLastTask` occurrences in favor of `collectTaskIdToWaitFor` ones to ensure waiting at the end of the process.
    - Updated unit tests related to those classes.
- Updated all unit and integration tests to be compatible with PHPUnit 12.

### Bug fixes
- Updated `IndexSettingsComparator` to include a protected method `reconcileKeys` to ensure empty attributes such as `customRanking` or `unretrievableAttributes` are handled properly.

## 3.19.0

### Security
- Raised the `guzzlehttp/guzzle` floor to `^7.15.2` and dropped the EOL `^6.3.3` branch, remediating three CVEs: dot-only cookie domains matching all hosts, silent HTTPS-proxy downgrade to cleartext, and [CVE-2026-69246](https://github.com/advisories/GHSA-v5mv-p594-2x33) ([#1964](https://github.com/algolia/algoliasearch-magento-2/pull/1964), [#1981](https://github.com/algolia/algoliasearch-magento-2/pull/1981), [#1984](https://github.com/algolia/algoliasearch-magento-2/pull/1984)).

### Features
- Added support for the new Algolia Ingestion module ([algolia/algoliasearch-ingestion-magento-2](https://github.com/algolia/algoliasearch-ingestion-magento-2)), which routes product indexing through the Algolia Ingestion API to unlock pre-indexing JavaScript transformations, low-latency Collections, and per-operation observability. This release ships in lockstep with Ingestion module 0.2.0 ([#1919](https://github.com/algolia/algoliasearch-magento-2/pull/1919), [#1967](https://github.com/algolia/algoliasearch-magento-2/pull/1967)).
- Introduced a per-store `SendStrategy` resolver on `AlgoliaConnector`, enabling alternative indexing backends to be selected at the store scope while direct indexing remains the default ([#1924](https://github.com/algolia/algoliasearch-magento-2/pull/1924), [#1923](https://github.com/algolia/algoliasearch-magento-2/pull/1923)).
- Added `SearchClientProvider` and `AbstractClientProvider`, extracting Algolia client construction behind `ClientProviderInterface` / `SearchClientProviderInterface` so satellite modules can supply their own clients ([#1926](https://github.com/algolia/algoliasearch-magento-2/pull/1926), [#1928](https://github.com/algolia/algoliasearch-magento-2/pull/1928)).

### Updates
- Unified temporary index management across entities so the move-to-production step is consistent for products, categories, pages, suggestions, and additional sections; page indexing now supports delta updates ([#1960](https://github.com/algolia/algoliasearch-magento-2/pull/1960)).
- Added `IndexSettingsPreserver` to retain ingestion-owned index settings across a full reindex, and reorganized the `Service/Index*` class family into `Service/Index/` and `Service/Index/Settings/` (no behavior change) ([#1961](https://github.com/algolia/algoliasearch-magento-2/pull/1961), [#1956](https://github.com/algolia/algoliasearch-magento-2/pull/1956)).
- Updated the Algolia PHP API Client to version 4.40.0 ([#1922](https://github.com/algolia/algoliasearch-magento-2/pull/1922)).
- Centralized the default store scope constant and added a reflection utility in preparation for the Ingestion task service ([#1927](https://github.com/algolia/algoliasearch-magento-2/pull/1927)).
- Added an `AlgoliaLogger` virtual type for PSR-3 substitution and a helper for resolving the original (production) name of a temporary index ([#1932](https://github.com/algolia/algoliasearch-magento-2/pull/1932)).
- Completed a PHPStan (`magento2-analyse`) static-analysis cleanup so analyzer reports zero file errors ([#1973](https://github.com/algolia/algoliasearch-magento-2/pull/1973)).
- `AlgoliaLogger` now extends `Magento\Framework\Logger\Monolog` instead of `Monolog\Logger` directly, resolving the "extends @final class" violation introduced by Monolog 3.x, with no behavior change ([#1973](https://github.com/algolia/algoliasearch-magento-2/pull/1973)).
- Replaced deprecated `getResource()` / `_getResource()` usage in the LandingPage and Query merchandising admin controllers and blocks by injecting the resource models directly ([#1973](https://github.com/algolia/algoliasearch-magento-2/pull/1973)).
- `Controller\Router` now resolves the landing page identifier through `ResourceModel\LandingPage` directly; the `Model\LandingPage::checkIdentifier()` passthrough was removed ([#1973](https://github.com/algolia/algoliasearch-magento-2/pull/1973)).
- Replaced the deprecated product reload in the bundle and downloadable price managers with `ProductRepositoryInterface::getById()` ([#1973](https://github.com/algolia/algoliasearch-magento-2/pull/1973)).
- Replaced the deprecated `media_gallery` attribute reload in `Service\Product\RecordBuilder` with the catalog gallery `ReadHandler`, and resolved product and category attributes through injected resource models ([#1973](https://github.com/algolia/algoliasearch-magento-2/pull/1973)).
- Removed the unused `Model\Job::saveError()` method. The one remaining `Model\Job::save()` deprecation is temporarily suppressed via a scoped, documented `phpstan.neon` entry pending a dedicated JobProcessor refactor ([#1973](https://github.com/algolia/algoliasearch-magento-2/pull/1973)).
- `Logger\Handler\AlgoliaLoggerHandler` now accepts the log level and file name as constructor arguments, allowing developers to tune `var/log/algolia.log` verbosity via `di.xml` (defaults to `INFO`, previously hard-coded to `DEBUG`) ([#1973](https://github.com/algolia/algoliasearch-magento-2/pull/1973)).
- Upgraded the bundled `algoliasearch` JavaScript client from v4.24.0 to the v5.56.0 "lite" build ahead of the v4 August 2026 deprecation ([#1970](https://github.com/algolia/algoliasearch-magento-2/pull/1970)).
- Bumped InstantSearch.js to 4.106.0 and Autocomplete.js to 1.19.9 for optimal v5 peer compatibility ([#1970](https://github.com/algolia/algoliasearch-magento-2/pull/1970)).
- Migrated the frontend Recommend surfaces (Frequently Bought Together, Related Products, Trending Items, Looking Similar) from the standalone `@algolia/recommend` and `@algolia/recommend-js` v4 bundles to the InstantSearch.js recommend widgets running on the v5 lite client. Widgets are lazy-loaded via `IntersectionObserver` so their weight stays off the PDP and cart critical path ([#1975](https://github.com/algolia/algoliasearch-magento-2/pull/1975)).
- The Recommend product template (`view/frontend/web/js/template/recommend/products.js`) received a new `getNoResultHtml({html})` method so integrators can customize it via the same mixin mechanism ([#1975](https://github.com/algolia/algoliasearch-magento-2/pull/1975)).
- `Cron\ProcessQueue` now resolves the queue-active and built-in-cron conditions through `Helper\Configuration\QueueHelper` instead of the deprecated `ConfigHelper` equivalents. The evaluated configuration paths are unchanged ([#1977](https://github.com/algolia/algoliasearch-magento-2/pull/1977)).
- Retired the `*Testable` subclass test pattern in favor of direct unit testing, and introduced reusable Claude testing guides alongside a regenerated `AlgoliaConnector` unit suite ([#1929](https://github.com/algolia/algoliasearch-magento-2/pull/1929)).
- Added a standardized unit-test generation workflow covering blocks, controllers, helpers, models, observers, plugins, services, and view models, and removed the remaining `@dataProvider` annotations in favor of PHPUnit attributes ([#1940](https://github.com/algolia/algoliasearch-magento-2/pull/1940)).
- Applied the updated `magento2-tools` PHPCS-Fixer linting baseline across the module for a consistent contribution standard, retaining PHP 8.2 backward compatibility ([#1923](https://github.com/algolia/algoliasearch-magento-2/pull/1923)).
- Refactored `ConfigHelper` and many block, controller, observer, and service classes to align with the new linting baseline and tighten type declarations.
- Hoisted CLI command unit tests to the `AbstractStoreCommand` scope ([#1942](https://github.com/algolia/algoliasearch-magento-2/pull/1942)).
- Added an architecture context document and adopted the open `AGENTS.md` standard for contributor and agent guidance ([#1921](https://github.com/algolia/algoliasearch-magento-2/pull/1921)).
- Updated unit and integration tests ([#1932](https://github.com/algolia/algoliasearch-magento-2/pull/1932), [#1980](https://github.com/algolia/algoliasearch-magento-2/pull/1980)).

### Bug fixes
- Injected the missing `CollectionProcessorInterface` into `Model\QueueArchiveRepository`, fixing a latent runtime fatal in `getList()` ([#1973](https://github.com/algolia/algoliasearch-magento-2/pull/1973)).
- Fixed `Uncaught Exception: Serialization of 'Closure' is not allowed` on the Indexing Queue and Queue Archive job view pages, caused by storing the fully hydrated model in the backend session. (thanks @angelvilaplana, [#1939](https://github.com/algolia/algoliasearch-magento-2/pull/1939), [#1978](https://github.com/algolia/algoliasearch-magento-2/pull/1978))
- Fixed a getter typo in the Queue Archive view template that left the Processed At field blank on the Queue Archive view page ([#1978](https://github.com/algolia/algoliasearch-magento-2/pull/1978)).
- Stripped `semanticSearch` from the settings merged onto a temporary index. An empty `semanticSearch` object returned by `getSettings` round-trips through PHP as an empty array and re-encodes as a JSON array, which the API rejects ([#1972](https://github.com/algolia/algoliasearch-magento-2/pull/1972)).
- Fixed incorrect escaping of object IDs passed to the Recommend widgets, and fixed the standalone Looking Similar widget failing to render on the cart page ([#1975](https://github.com/algolia/algoliasearch-magento-2/pull/1975)).
- Added a missing CDATA tag in `system.xml`.

### Breaking Changes
- Raised the minimum requirements to PHP 8.3 and Magento 2.4.8. Supported targets are now Magento `~2.4.8||~2.4.9` on PHP `~8.3||~8.4||~8.5`; PHP 8.2 and Magento 2.4.7 are no longer supported ([#1959](https://github.com/algolia/algoliasearch-magento-2/pull/1959)).
- Several constructor signatures changed. Any class extending these must update its `parent::__construct()` call:
  - `Service\Product\RecordBuilder` now requires `Magento\Catalog\Model\ResourceModel\Product` and `Magento\Catalog\Model\Product\Gallery\ReadHandler` (12 to 14 arguments).
  - `Helper\Entity\Product\PriceManager\ProductWithoutChildren` now requires `Magento\Catalog\Api\ProductRepositoryInterface` in place of `Magento\Catalog\Model\ProductFactory`.
  - The LandingPage and Query admin controllers and edit blocks, and `Controller\Router`, gained resource-model constructor dependencies.
  - `Controller\Adminhtml\Queue\AbstractAction` and `Controller\Adminhtml\QueueArchive\AbstractAction` no longer accept `Magento\Framework\Session\SessionManagerInterface`.
  - `Block\Adminhtml\Job\View` now requires `Model\JobFactory` and `Model\ResourceModel\Job` in place of the session manager.
  - `Block\Adminhtml\QueueArchive\View` now requires `Api\QueueArchiveRepositoryInterface` in place of the session manager.
  - `Cron\ProcessQueue` now requires `Helper\Configuration\QueueHelper` in place of `Helper\ConfigHelper`.
- `composer.json` now declares conflicts with the companion modules it can no longer work with: `algolia/algoliasearch-inventory-magento-2:<1.5.0` and `algolia/algoliasearch-adapter-magento-2:<0.10.0` ([#1976](https://github.com/algolia/algoliasearch-magento-2/pull/1976), [#1975](https://github.com/algolia/algoliasearch-magento-2/pull/1975)).
- The MSI compatibility module `algolia/algoliasearch-inventory-magento-2` extends `Service\Product\RecordBuilder`, so it requires the coordinated 1.5.0 release to stay compatible with 3.19.0. Install `algolia/algoliasearch-inventory-magento-2:^1.5.0` alongside this version ([#1976](https://github.com/algolia/algoliasearch-magento-2/pull/1976)).
- `Helper\Entity\ProductHelper::addStockFilter()` now declares `ProductCollection $products` and `int $storeId`. A subclass overriding this protected method with a narrower or incompatible signature will fatal on class load; untyped or wider overrides remain valid ([#1976](https://github.com/algolia/algoliasearch-magento-2/pull/1976)).
- The Recommend product template (`view/frontend/web/js/template/recommend/products.js`) now passes a single destructured options object to its methods instead of positional arguments, aligning it with the autocomplete product template. Any RequireJS mixin overriding these methods must be updated ([#1975](https://github.com/algolia/algoliasearch-magento-2/pull/1975)).

## 3.18.1

### Updates
- Ensured compatibility of the extension with Magento 2.4.9 and PHP 8.5
- Added improvements on `setSettings` operations sent during indexing and configuration saving:
    - Introduced `IndexSettingsComparator` service to compare settings with the Algolia Dashboard.
    - Added diff check for both configuration save and batch processing.
    - Added collect of all task IDs during `SaveSettings` and wait only once for all operations to complete at the end.
    - Added store filtering during `SaveSettings`.
    - Updated Unit and Integration tests to reflect those changes.

## 3.18.0

### Features
- Introduced **Algolia Query Suggestions** feature ([#1885](https://github.com/algolia/algoliasearch-magento-2/pull/1885), [#1863](https://github.com/algolia/algoliasearch-magento-2/pull/1863)):
  - Added possibility to switch between legacy Magento Search Queries and Algolia Query Suggestions.
  - Updated configuration in the Autocomplete menu section.
  - Implemented the feature on the frontend out of the box.
- Introduced [Algolia Adapter module](https://github.com/algolia/algoliasearch-adapter-magento-2) ([#1846](https://github.com/algolia/algoliasearch-magento-2/pull/1846), [#1850](https://github.com/algolia/algoliasearch-magento-2/pull/1850), [#1844](https://github.com/algolia/algoliasearch-magento-2/pull/1844))
  - Registers Algolia as a native Magento 2 search engine.
  - Provides backend (server-side) rendering for category pages and search results.
  - Provides friendly indexable content for search-engine crawlers, LLM-based discovery tools, and any client that doesn't execute JavaScript.
- Added configurable number of replicas limit ([#1901](https://github.com/algolia/algoliasearch-magento-2/pull/1901)).
- Enhanced paging configuration which now takes into account Magento's configuration for grid mode and list mode in addition to the custom mode (value set by the user) ([#1869](https://github.com/algolia/algoliasearch-magento-2/pull/1869), [#1873](https://github.com/algolia/algoliasearch-magento-2/pull/1873)).

### Updates
- **Removed backend rendering management** (see "Breaking Changes section") ([#1900](https://github.com/algolia/algoliasearch-magento-2/pull/1900), [#1844](https://github.com/algolia/algoliasearch-magento-2/pull/1844),  [#1934](https://github.com/algolia/algoliasearch-magento-2/pull/1934)).
- Refactored many portions of the codebase to expose extendable components to be used by the Algolia Adapter module ([#1862](https://github.com/algolia/algoliasearch-magento-2/pull/1862), [#1864](https://github.com/algolia/algoliasearch-magento-2/pull/1864), [#1860](https://github.com/algolia/algoliasearch-magento-2/pull/1860)).
- Synchronized InstantSearch price, sorting and paging params with backend render by introducing `params-manager.js` object ([#1873](https://github.com/algolia/algoliasearch-magento-2/pull/1873), [#1889](https://github.com/algolia/algoliasearch-magento-2/pull/1889), [#1888](https://github.com/algolia/algoliasearch-magento-2/pull/1888)).
- The unused legacy class `AlgoliaHelper` has been removed ([#1850](https://github.com/algolia/algoliasearch-magento-2/pull/1850)).
- Monolog v2 deprecation observed but maintaining compatibility with Magento 2.4.7 until v2.4.9 release.
- `IndexOptionsBuilder::buildWithComputedIndex` now requires an index suffix ([#1855](https://github.com/algolia/algoliasearch-magento-2/pull/1855), [#1856](https://github.com/algolia/algoliasearch-magento-2/pull/1856)).
- Added `ProductRecordFieldsInterface` API contract for canonical visibility fields ([#1862](https://github.com/algolia/algoliasearch-magento-2/pull/1862)).
- Added `CategoryPathProvider`, `PriceKeyResolver` and `RenderingManager` services ([#1887](https://github.com/algolia/algoliasearch-magento-2/pull/1887), [#1872](https://github.com/algolia/algoliasearch-magento-2/pull/1872), [#1900](https://github.com/algolia/algoliasearch-magento-2/pull/1900)).
- Added `FrontendProductUrl` virtual type ([#1906](https://github.com/algolia/algoliasearch-magento-2/pull/1906), [#1870](https://github.com/algolia/algoliasearch-magento-2/pull/1870)).
- Added links leading to facets and sortings configurations in the InstantSearch section ([#1896](https://github.com/algolia/algoliasearch-magento-2/pull/1896), [#1899](https://github.com/algolia/algoliasearch-magento-2/pull/1899)).
- Fix PHP 8.4 deprecated warning by making $resource parameter explicitly nullable - thank you @mohaelmrabet ([#1898](https://github.com/algolia/algoliasearch-magento-2/pull/1898)).
- Clean up some types in the `Model\ResourceModel` directory ([#1902](https://github.com/algolia/algoliasearch-magento-2/pull/1902)).
- Updated Indexing Manager default values for auto full indexing - full reindex must be explicitly invoked unless this setting is changed ([#1854](https://github.com/algolia/algoliasearch-magento-2/pull/1854)).
- Updated admin CSS.
- Updated and refactored unit and integration tests ([#1903](https://github.com/algolia/algoliasearch-magento-2/pull/1903), [#1861](https://github.com/algolia/algoliasearch-magento-2/pull/1861)).
- Removed the deprecated `beforecontent.phtml` template and its block declaration in `algolia_search_handle.xml` (deprecated in v3.16) ([#1936](https://github.com/algolia/algoliasearch-magento-2/pull/1936)).

### Bug Fixes
- Fixed product url indexing when URL rewrites are disabled ([#1906](https://github.com/algolia/algoliasearch-magento-2/pull/1906), [#1870](https://github.com/algolia/algoliasearch-magento-2/pull/1870)).
- Fixed some integration tests ([#1903](https://github.com/algolia/algoliasearch-magento-2/pull/1903), [#1861](https://github.com/algolia/algoliasearch-magento-2/pull/1861)).
- Fixed undefined property `indexerRegistry` exception on `CategoryObserver` ([#1917](https://github.com/algolia/algoliasearch-magento-2/pull/1917)).

### Breaking Changes
- Backend rendering management is no longer supported in this module, please refer to the [Algolia Adapter module](https://github.com/algolia/algoliasearch-adapter-magento-2).

## 3.17.3

### Updates
- Fix PHP 8.4 deprecated warning by making $resource parameter explicitly nullable - thank you @mohaelmrabet

### Bug Fixes
- Fixed product url indexing when URL rewrites are disabled
- Defaulted `scopeId` to `0` for config writer call in `InstantSearch::SetSorting` method to prevent integrity constraint violation in integration tests.

## 3.17.2

### Security
- Hardened queue job handler validation

## 3.17.1

### Updates
- Removed `Magento\Catalog\Model\Product\Url` preference
- Moved `algolia_algoliasearch_plugin_category_url` plugin to global area so it can be used in the new indexers
- Added "Extension/Magento versions support" paragraphs to the README file.

## 3.17.0

### Features
- Added an Algolia indexing cache for storing metadata to prevent extra queries. Large collections that run periodic full indexes can benefit from this cache. 
- Price indexing is now optional. If the price attribute is not present in the product attributes, sorts, facets or custom ranking then that information will not be indexed in the product record.
- Creating a temporary index while performing a full index is now optional and can be enabled or disabled in the Magento admin.
- Added Batching optimizer feature which performs a catalog analysis and provides recommendation regarding optimal batching size for indexing.
- Added Clear queue CLI command which handles indexing queue clearing from the console.

### Updates
- Fixed Indexing Queue merging mechanism, it should now have way better performances with delta indexing (updates) jobs.
- Updated CLI command organization, queue related commands now have a different prefix compared to the indexing ones.
- Updated default "Maximum number of records sent per indexing request" to 1000 (previously 300).
- Updated `ConfigHelper` class, it now has more methods deprecated and ported to separate helper classes.
- Updated Unit and Integration tests.
- Removed all `is_null` occurrences

### Bug fixes
- Fixed indexing queue templates escaping.
- Fixed 3.17 setup:upgrade on PHP 8.4
- Performed code sanitization for Codacy compliance
- Fixed issue where missing pricing keys were not handled gracefully in the Autocomplete product template
- Fixed issue where category was not properly checked in the configuration block - thank you @benjamin-volle
- Fixed issue on duplicated product save

## 3.16.1

### Updates
- Add checks on configuration migration processed on data patch
- `EventProcessor` now calculates decimal precision on currency based on `Magento\Framework\Locale\FormatInterface`
- Local InstantSearch widgets can now override facet sorting behavior in merchandising rules
- Updated various unit/integration tests

### Bug fixes
- Fixed Indexing Queue display in backend templates.
- Fixed Indexing Queue merging mechanism, it should now have way better performances with delta indexing (updates) jobs.
- Fixed implicit nullable types for PHP 8.4
- Ensure that only non-redirect URL rewrites are considered when generating product URLs - thank you @fasimana
- Apply rounding to insight events revenue values to avoid floating point precision errors - thank you @PromInc
- Fix issue where double conversion occurred during price indexing in case of multi currency stores - thank you @natedawg92
- Fix issue where non-clickable links where rendered on InstantSearch - thank you @PromInc
- Fixed issue where replica setting forwarding can abort if async operation fails to complete in time
- Fixed some Codacy issues

## 3.16.0

### Features

- Automatic full indexing has been deprecated in 3.16 - you can now opt out of Algolia initiating full reindexing from `indexer_reindex_all_invalid`.
- Added an "Indexing Manager" section within the Algolia configuration which allows disabling automatic full reindexing with Magento indexers. **IMPORTANT: If you want to perform full reindexing, we highly suggest to turn this configuration off and run the newly created CLI commands instead.**
- Added an "Indexing Manager" page which shows the created indices for main entities (products, categories and pages) and corresponding stores with a link to directly check them on the Algolia dashboard along with a form to reindex those entities directly from the Magento admin.
- CLI commands are now provided to run explicit full reindex of all entities and stores.
- Products and CMS pages can now be reindexed directly from Magento admin grids.
- The indexing queue cron job can now be configured from the Magento admin.
- Dynamic faceting through Algolia merchandising rules is now supported in Magento via an opt-in feature flag.
- No code redirects via merchandising rules in Algolia are now supported in Magento for both Autocomplete and InstantSearch. Support is enabled by default for Autocomplete.
- Settings updates are now automatically forwarded to replicas (if this behavior is not desirable it can be disabled in the admin)
- Integration tests and unit tests added

### Bug Fixes
- Behavior of conjunctive vs disjunctive facets has been clarified.
- Replica data patches and delete operations have been enhanced to handle potential latency when detaching from the primary index.
- Prices are now indexed using store scoped currency codes.
- Fixed WSOD error on invalid creds when using manual SKU indexer (also included in 3.15.1).
- Fixed Recommend model validation when configuring through the Magento admin 
- Fixed edge case with null queries - thank you @PromInc 
- Removed conditional behavior on setting the vary string from the plugin on `\Magento\Framework\App\Http\Context` so that a consistent `X-Magento-Vary` cookie is sent across all requests 

### Updates
- `beforecontent.html` is no longer used and has been deprecated. If you're overriding or referencing this file, please update your layout and customizations accordingly.
- An additional separate crontab is no longer needed to run the indexing queue. Enable via admin config to run the queue using Magento's built-in cron.  
- `BatchQueueProcessorInterface` has been introduced to decouple Algolia operations for core `Indexer` models.
- Magento will set a default `renderingContent` based on its configured facets. Be sure that "Facet Display" is supported by your Algolia plan before attempting to use.
- Auto full indexing can be disabled in this release under Stores > Configuration > Algolia Search > Indexing Manager. We are moving towards more intentional indexing so please note that this will become the default in a future release.
- InstantSearch has been refactored to support customization via JavaScript mixins. 
- A new front end hook called `beforeFacetInitialization` has been added which allows a user to extend the functionality by adding, removing or modifying "builder" functions which are used to define a facet config that will drive the rendering of facets.
- Removed InstantSearch enablement dependency in Magento admin to prevent losing facet and sorting config when disabling the feature.
- InstantSearch has been updated to v4.78.
- Autocomplete has been updated to v1.18.1.
- PHP API client has been pinned to 4.18.3 (also included in 3.15.1).
- Credentials form expanded by default in admin
- Removed deprecated methods from Entity Helpers
- Removed every call to deprecated `AlgoliaHelper`'s methods in the codebase, `AlgoliaConnector` is now targeted directly. (`AlgoliaHelper` will be removed in a future v3.17.0)
- Updated integration tests
- Added support for PHPUnit 10
- Added support for Magento 2.4.8 on PHP 8.4 - Special shout out to @jajajaime for his help here
- Refactored code to PHP 8.2 baseline standard
- Added string escaping to untrusted inputs
- The InstantSearch "replace categories" feature must now be explicitly enabled on new instances aligning with our documentation: https://www.algolia.com/doc/integration/magento-2/guides/category-pages/#enable-category-pages

### Breaking Changes
- `ProductHelper::setSettings()` is now taking `IndexOptions` objects as two first parameters instead of index names (strings).

## 3.15.1

### Features
- Algolia's [Query Categorization feature](https://www.algolia.com/doc/integration/magento-2/how-it-works/query-categorization) is now compatible with the extension.

### Updates
- Updated integration tests to use `AlgoliaConnector`
- Updated `ReplicaManager` service to handle multi stores properly with a `$storeId` parameter.
- Pinned PHP Client version to 4.18.3

### Bug Fixes
- Fixed `RebuildReplicasPatch` bug where replica detach logic wasn't properly applied in some cases.
- Fixed a bug where credentials errors weren't gracefully handled on the SKU reindexing form
- Fixed a bug where the `q` parameter wasn't properly handled in case it was missing on the catalogsearch page. (thanks @PromInc)
- Fixed Recommend model validation when configuration is saved in the Magento admin.

## 3.15.0

### Features
- Added support for Multi-Application IDs (see [documentation](https://www.algolia.com/doc/integration/magento-2/getting-started/quick-start/#support-for-multiple-application-ids))
- Refactored frontend library to no longer utilize the legacy `algoliaBundle` (see [documentation](https://www.algolia.com/doc/integration/magento-2/customize/custom-front-end-events/?client=php#frontend-javascript-libraries-and-the-legacy-bundle))
- Added support for core Algolia UI library overrides via RequireJS
- Added support for mixins through RequireJS in addition to [front end custom events](https://www.algolia.com/doc/integration/magento-2/customize/custom-front-end-events) 
- See our `CustomAlgolia` demo extension's [1.4.0 release](https://github.com/algolia/algoliasearch-custom-algolia-magento-2/releases/tag/1.4.0) for examples on how to take advantage of these changes
- Added granular profiling through the [Magento Profiler](https://experienceleague.adobe.com/en/docs/commerce-operations/configuration-guide/setup/mage-profiler) to aid in troubleshooting indexing performance issues
- Added a feature to enable automatic price indexing within the Advanced section of the configuration (This feature should help alleviate issues where missing pricing records prevent Algolia from being able to index products. See [documentation](https://www.algolia.com/doc/integration/magento-2/troubleshooting/data-indexes-queues/#price-index-dependencies) for further details.)
- Reorganization of the test folders
- Added unit and integration tests for full page cache (FPC)
- Added new CLI command for synonyms deduplication

### Updates
- Tests: Added possibility to run tests with multiple applications IDs.
- Introduced Index Builders which are services responsible for creating and filling indices with data.
- **IMPORTANT**: As a result `AlgoliaHelper` is now deprecated and will be removed from the codebase in version 3.16.0
- Added `BackendSearch` Service to move `getSearchResults` method into.
- Updated Indexing Queue display in the admin by adding the `class` column
- Updated Indexing Queue `data` column formatting
- Added documentation link on the queue archive page
- Debugging information now writes to `algolia.log`
- Removed dependency on `algoliaBundle` package
- Removed dependency on JavaScript global `window` objects with the exception of `algoliaConfig`
- The Hogan.js library is still packaged for injection as needed but be advised that Mustache.js is now used internally instead (see [documentation](https://www.algolia.com/doc/integration/magento-2/customize/instant-search-page/?client=php#mustache-templates))
- JavaScript bundling is supported but to use the RequireJS Optimizer transpiling will be needed for ES6 constructs

### Bug Fixes
- Fixed a bug where admin menus didn't display properly on Magento 2.4.7
- Fixed customer groups prices ranges on configurable products
- Fixed a bug where categories highlighting didn't work as expected on PLP powered by InstantSearch
- Fixed a bug where excluded websites weren't taken into account while indexing customer prices on products. (thanks @kamilszewczyk)
- Fixed a bug where full page cache (FPC) didn't work on category pages
- Fixed a bug where credentials errors weren't gracefully handled on the SKU reindexing form

### Breaking Changes
- If you have customized your front end implementation based on the `algoliaBundle` you may need to shim your application accordingly (Full details are shared in [our documentation](https://www.algolia.com/doc/integration/magento-2/troubleshooting/front-end-issues/))


## 3.14.4

### Features
- Added a feature to enable automatic price indexing on the Advanced section of the configuration (This feature should help alleviate issues where missing pricing records prevent Algolia from being able to index products.)

### Updates
- Updated `getCookie` method to make it more consistent
- Removed dependency to `catalog_product_price` indexer

### Bug Fixes
- Fixed a bug where the Landing Page Builder was crashing on save with customer group pricing was enabled.
- Fixed issue where Insights information wasn't kept on the url after clicking "add to cart" on PLP powered by InstantSearch
- Fixed a bug where synonyms were unintentionally duplicated on the Algolia dashboard

## 3.14.3

### Updates
- Updated PHP client version in the composer file
- Tests: added new integration scenarios including multi-stores ones.

### Bug Fixes
- Fixed landing page typing error
- Improved query method for alternate root categories - Thank you @igorfigueiredogen
- Fixed an error where a missing prefix can throw errors with strong types added to ConfigHelper
- Fixed an error where stale cache data was preventing ranking applied on replica
- Fixed reindexing issue with NeuralSearch
- Tests : Fixed current integration tests

## 3.14.2

### Updates
- Trained model check before enabling recommend

## 3.14.1

### Updates
- Token clean up on session expiration

### Bug Fixes
- Query string append issue addressed
- Fixed issue with "base table not found" in integration tests due to new CLI command classes
- Removed a warning during indexing of entities with no `created_at` attribute
- Fixed incorrect Recommend paths resulting from earlier JS asset reorg
- README.md updated

## 3.14.0

GA release

### Features

- New PHP API client (v4) under the hood for communicating with Algolia
- Authenticated user tokens now utilized for backend and frontend events to track entire customer journey
- Revenue data now sent with all events including application of Magento specific discounts such as catalog price rules and customer group pricing
- Support for event subtypes allowing the capture of conversion data for both "Add to cart" and "Place order" events
- Increased protection of PII in the event data
- Introduced new admin groups to InstantSearch for improved UX
- Virtual replicas can now be configured granularly by attribute or store
  - Added new sorting admin option via source model
  - Added derived virtual replica enablement to `ConfigHelper` based on `ArraySerialized`
  - Intro’d simplified data structures to avoid array diff mismatches
  - Intro’d new `ReplicaManager` abstraction to map Magento sorting to Algolia replica configuration
  - Removed dependencies in backend models to handle replica config updates in Algolia addressing stale data
  - Added `ReplicaState` registry for tracking changes to sorting configuration to minimize number of replica build operations
  - Added logic to preserve replicas created outside of Magento such as Merchandising Studio "sorting strategies"
  - Added handling for customer group pricing
  - Added handling for virtual / standard replica toggling
  - Added store scoped state management
  - Added error handling for replica limits
- Added Looking Similar recommendations
- Added data patches to migrate old configurations
- Added CLI utilities for replica migration and troubleshooting
- Introduced PHP 8 constructor property promotion on affected classes
- Added stronger typing to affected classes and methods
- Updated `ConfigHelper` to use new paths 

### Bug fixes

- Fixed issue with how Algolia extension handles end user consent for allowing cookies
- Improved handling of user tokens across insights events and corresponding queries
- Cleaned up integration tests
- Applied bugfix for query rule disable on facets with new admin groupings

### Breaking changes

If you have customized your Algolia implementation or are running on an older version of Magento, pay attention to these latest updates:

- Updated timestamps to utilize UTC per [Algolia recommended guidelines](https://www.algolia.com/doc/guides/sending-and-managing-data/prepare-your-data/in-depth/what-is-in-a-record/#dates)
- Restructured web asset files to comply with [Magento recommendations](https://developer.adobe.com/commerce/php/development/build/component-file-structure/) Thanks @sgeleon!
- Previous replica configurations may be invalid. Be sure to run `bin/magento setup:upgrade` in a controlled staging environment prior to deploying.
- Dropped support for Magento 2.3
- PHP 8.1+ required

## 3.13.8

### Bug Fixes
- Restored compatibility with PHP 7.4

## 3.13.7

### Features
- Added a feature to enable automatic price indexing on the Advanced section of the configuration (This feature should help alleviate issues where missing pricing records prevent Algolia from being able to index products.)

### Updates
- Updated `getCookie` method to make it more consistent
- Removed dependency to `catalog_product_price` indexer

### Bug Fixes
- Fixed a bug where the Landing Page Builder was crashing on save with customer group pricing was enabled.
- Fixed issue where Insights information wasn't kept on the url after clicking "add to cart" on PLP powered by InstantSearch

## 3.13.6

### Bug Fixes
- Improve handling of insights params for URLs that already have a query string
- Improve query method for alternate root categories - Thank you @igorfigueiredogen

## 3.13.5

### Updates
- Polyfill.io removed from CSP whitelist - Thank you @hostep
- Hide Recommend Titles when not in use
- Incorporate community fix for higher specificity CSS selectors on Recommend - Thank you @sgeleon
### Bug Fixes
- Incorporate community fix for missing DOM element selector - Thank you @sgeleon

## 3.13.4

### Bug Fixes
- Fixed XSS vulnerability issue in InstantSearch search box
- Fixed Algolia merchandising product listing issue
- Fixed lock timeout issue on indexing queue integration test
- Community fix added - job queue dropping jobs from sandwiched full reindexes - thank you @pikulsky

## 3.13.3

### Updates
- Updated CSP whitelist
- Updated code to show current version of AlgoliaSearch extension in Magento admin
- Updated code to make compatible with PHP 7
- Updated code and merged community submitted PRs
- Updated code for consistent auth tokens
- Updated code for Autocomplete highlights

### Bug Fixes
- Fixed issues with Recommend items in mobile view
- Fixed issue related to decompoundedAttributes admin config error
- Fixed issue with Analytics Overview date format bug


## 3.13.2

### Updates
- Updated code to refactor the deprecated usage of the registry in the extension
- Updated the code to prevent the creation of indexer for websites excluded in customer groups
- Removed the unused polyfill script from the extension.

### Bug Fixes
- Fixed issue with the special price range for configurable products
- Fixed issue with tier prices
- Fixed issue causing duplicate replica errors to occur when saving the configuration.


## 3.13.1

### Bug Fixes
- Fixed the issue with PHP8.2 compatibility for recommendations on the cart page

## 3.13.0

### Updates
- Updated instantSearch library version from 4.41.0 to 4.63.0
- Updated disclaimer for advanced algolia indices settings in the magento admin
  
## 3.12.1

### Updates
- Updated  insights library version from 2.6.0 to 2.11.0
- Updated all click events to add authenticatedUserToken for login customer
- Updated view events to add authenticatedUserToken for login customer
- Added German translations in plugin
- Updated code to provide a way for customers to modify timeout values for Algolia PHP Client

### Bug Fixes
- Fixed the issue with recommendations for grouped products in cart page
- Fixed the issue with InstantSearch filters with quotations

## 3.12.0

### Updates
- Updated code to consider user’s cookie consent to send events to Algolia by using ‘useCookie’ parameter
- Updated references to support@algolia.com to new ticket link
- Updated code to refactor the deprecated registry for categories
- Updated code to ensure compatibility with NeuralSearch
- Updated AlgoliaBundle by eliminating the unnecessary jQuery library
- Included the promotion class in autocomplete menu when a product has any promotions

### Bug Fixes
- Fixed formatting issue in product object related to CategoryPageId attribute
- Fixed issue with Clear Refinements button in InstantSearch page
- Fixed issue with custom banner functionality via merchandising dashboard in admin
- Fixed issue with hierarchicalMenu widget when utilizing transformItems when the number of categories exceeded the limit
- Fixed issue with indexing text field attributes with a value of 0
- Fixed issue with user cookies not clearing upon customer logout
- Fixed back button issue with pagination in instant search page and category pages
  
## 3.11.0

### Updates
- Added support for Merchandising Studio and Visual Merchandiser by indexing flattened categoryID attribute to product index.
- Upgraded the Algolia PHP client to version 3.3.2
- Upgraded the Algolia insights to version 2.6.0
- Added ability to preserve facets selection after adding an item to the cart from the PLP
- Added ability to hide Pagination when results have only one page in InstantSearch page
- Increased the character limit of class field in algoliasearch_queue, algoliasearch_queue_archive table
- Added ability to debounce and control the query length in autocomplete
- Added ability to turn off suggestions and pages indexing

### Bug Fixes
- Fixed vulnerability in query (htmlspecialcharacters) while searching using special characters
- Fixed issues related to overlooked special characters in autocomplete search queries.
- Fixed error message 'cannot apply the deleteOndex operation on a replica index' in admin
- Fixed Bundle Product Price indexing issue for Dynamic and Static Product Types


## 3.10.6

### Bug Fixes
- Replaced referenceBlock by referenceContainer following Magento best practices.


## 3.10.5

### Bug Fixes
- Added the code to hide Pagination when the results have only one page in InstantSearch page
- Add the code to fix the php8.2 version compatibility issues
- Replaced referenceBlock by referenceContainer following Magento best practices.
- Revert removal of tier price field for product
  
## 3.10.4

### Bug Fixes
- Fixed the checkout console “tagName” error due to autocomplete not defined by ensuring proper loading of the js library
- Fixed the undefined config variable issue in recommend
- Fixed the issue with logged in user token for click and conversion when personification is turned off.
- Fixed the issue with Items click position for Recommend Events
- Fixed the issue with Hyphen converted to slash in facets.


## 3.10.3

### UPDATES
- Ensured compatibility of the extension with Magento 2.4.6 with PHP 8.2
- Addressed dependency when pushing data to Algolia to ensure that the pricing records are in place.
- Enforce RequireJS for all JavaScript libraries to ensure proper dependency loading order
- Added support for Algolia Query Suggestions.
- Added new frontend events for Autocomplete v1 (afterAutocompleteSources and afterAutocompletePlugins)
- Removed the indexing of out-of-stock options for configurable products from algolia config and instead utilize Magento's out-of-stock settings to determine how products are displayed and indexed. 
- Introduced enhanced logging for indexing Queue

### Bug Fixes
- Updated code to fix the autocomplete position during click events.
- Fixed issue with empty rangeSlider on instant search page
- Fixed Bundle product add to cart issue for instant search page with default selected options.
- Addressed missing category data for products when the "show_cats_not_included_in_navigation" option is enabled.
- Fixed rating_summary issue with null values on the instant search page has been fixed.
- Added condition to handle algoliaConfig variable if search disabled from admin


## 3.10.2

### UPDATES
- Ensured compatibility of the extension with Magento 2.4.6
- Updated the code to allow for convenient customization of object serialization
- Enhanced comments for non-castable attributes in system configuration
- Updated the code to ensure that accurate prices are indexed for bundle products when the dynamic price attribute is turned off
- Updated autocomplete to include userToken and enablePersonalization tag in search requests



### Bug Fixes
- Fixed issue with section.label in autocomplete
- Resolved issue with nbOfQuerySuggestions in autocomplete
- Fixed routing error related to disabling searchBox for instant search page
- Resolved deployment issue with prefixed Magento database tables
- Fixed spacing issue with pagination on instant search page


## 3.10.1

### UPDATES
- Added recommended js version in readme file.

### Bug Fixes
- Add caching on category name lookup (scoped by store) to fix slowness in indexing.
- Prevent loss of synonyms while copying from tmp index during Indexing in Algolia Dashboard.
- Fixed the translation issue of labels in Algolia autocomplete dropdown
- Ensured compatibility of the extension with PHP 7.4
- Resolved the deployment issue related to prefixing Magento database tables


## 3.10.0

### UPDATES
- Updated the sorting strategy to select between using Virtual Replica v/s Standard Replica. 
- Deprecated the set up of Algolia synonyms from Magento admin
- Updated Algolia Recommend version to 1.8.0 and refactored the corresponding code.
- Added code to delete category from Algolia when the category is deleted from Magento.
- Added keyboard navigation in autocomplete
- Added search input placeholder translation in the autocomplete.
- Added 10 SKU limit in SKU indexing form in the Magento admin.
- Added configuration to enable/disable the searchBox widget on the instant search page.


### FIXES
- Fixed the issue with the price filter in Algolia Merchandiser.
- Fixed the product price issue when the special price and catalog price rules are present.
- Fixed the group price issues for all product types [Simple, Configurable, Bundle, Group, Downloadable, and Virtual Product].
- Fixed the Algolia objectID issue in Recommend
- Fixed the issue on the instant search page where the current search term was not reflecting on the page title.
- Fixed the TagName error in autocomplete.
- Fixed the issue with stock indexing when manage stock is set to No
- Added code to prevent full indexing after placing order when MSI is disabled


## 3.9.1

### UPDATES
- Refactored the Autocomplete to provide an extensible model for function-based templates by utilizing tagged template literals. The approach supports the use of RequireJS mixins for overriding the template functionality. 
- Update the synonym area notice in the Magento admin to point customers to use the Algolia dashboard for Synonym management as Magento Dashboard will be deprecated in a future release
- Refactored the casting Attributes
- Managing Max record size via the admin


### FIXES
- Autocomplete category links not preselecting facets on the target URL
- Fixed bug related to conjunctive facets and adaptive images in autocomplete
- Fixed issue with showing __empty__ in the url if autocomplete was disabled 
- Fixed autocomplete suggestions
- Instant search fixes when the price was set to retrievable = 'no'
- Price attribute fixes in autocomplete when the price attribute is set to Non-Retrievable
- Add to cart triggering duplicate view event for the Algolia recommend products
- Issues while saving and loading data by the wrong cache key for the popular queries
- Issues with max_retries in clear old jobs function in the queue
- Place Order duplicate Conversion issue for Grouped Product
- Fixes issues with store-specific category index



## 3.9.0

### New Features
- Trends Recommendations: We have added the ability to add Trending Items to the PDP and the shopping cart page. More information can be found <a href="https://www.algolia.com/doc/integration/magento-2/how-it-works/recommend/?client=php#trending-items">here</a>. We also provide a <a href="https://www.algolia.com/doc/integration/magento-2/how-it-works/recommend/?client=php#configure-the-trending-items-widget">Trending Items widget</a> that can be used to add Trending Items to any page.
- Added an option to show Recommend Related and Frequently Bought Together products on the shopping cart page.
- Added an option to enable the Add To Cart button for all types of recommended products (Related, Frequently Bought Together, and Trending Items).
- Added Algolia Recommend dashboard link on the Magento dashboard
- Added Algolia Search extensions release notes link in the Magento admin to be able to access release notes easily.
- Implemented Recommended Product click event using personalization.

### UPDATES
- Refactored the Algolia Insight functionality in the extension code base per Magento standard (moved the observer directory in the module root).
- Refactored the autocomplete 2.0 code to make it more developer-friendly to allow for customization per customer needs.
- Collated all autocomplete-specific logic in a single autocomplete.js file and segregated JS-based templates that control the layout of the different autocomplete sources to be more developer-friendly. This enables the customers to easily override the layout of the autocomplete menu in the custom theme and the extension.


### FIXES
- Click event in autocomplete
- Autocomplete errors if the product is not assigned a category and indexed into Algolia
- Issues with the price attribute in autocomplete when price attribute is set to Non-Retrievable
- The autocomplete in Query merchandiser (in the Magento admin) shows products from the default store on switching stores [Fixed]
- Issues with triggering Add to Cart Conversion for Configurable Product
- Issues with indexer not updating when product goes out of stock when the last of the inventory is done


## 3.8.1

### UPDATES
- Updated the system configuration message for Click & Conversion Analytics 
- Added validation in synonyms upload section (for Algolia Search) in the Magento admin(#1226)
- Updated code to set "Filter Only" facets via the instantsearch/facets settings in the Magento admin panel(#1224)
- Updated CSR policy to fix content security error for insights.io(#1228)

### FIXES
- Fixed the InstantSearch variant image issue(#1223)
- Fixed the proper case for 'Related Products' in comment Magento Admin (#1221)
- Fixed the code deploy error if the DB has tables with Prefix - patch not applied(#1229)
- Fixed the Remove trailing ? url in category page(#1222)

## 3.8.0

### New Features
- Added Algolia Recommend(#1212)

### UPDATES
- Updated Autocomplete V1.6.3 (#1217)

### FIXES
- Fixed the analytics dashboard issue in the magento admin(#1215)
- Fixed the compatibility issue with landing page (#1216)
- Fixed the issue with in_numeric in search suggestion indexing(#1218)

## 3.7.0

### UPDATES
- Updated instantsearch.js(#1203)

### FIXES
- Fixed the autocomplete.js vulnerability issues (#1205)
- Fixed the issue with PHP 8.1: Deprecated Functionality: explode() on category page (#1208)
- Fixed the issue with Mview update by patch (#1210)

## 3.6.1

### UPDATES
- Updated Algolia Php Client version 2.5.1 to 3.2.0(#1200)

## 3.6.0

### UPDATES
- Implemented DB schema using the Declarative schema(#1196)
- Updated to support the latest released Magento 2.4.4 with PHP 8.1(#1196)
- Updated to support Guzzle Http version with 6.3 and 7.4 for compatibility with Magento 2.4.x  (#1187)
- Updated to support the latest released Magento 2.4.4 with PHP 7.4 (#1173)
- Updated PHP Unit Integration Test for magento 2.4.4 (#1176)
- Release Notes Automation using github release.yml (#1174)

### FIXES
- Fixed the merchandised query on Query Merchandiser to display query-based products for merchandising (#1177)
- Fixed the issue with userToken not being sent to Algolia for the logged-in user for personalisation (#1178)
- Fixed the issue with requirejs not being defined on the swagger (#1172) 

### TOOLING
-  Update CS fixer with the Version 3 (#1173)

## 3.2.0

### UPDATES
- Update module sequence and indexers (#1132)
- Add additional attributes for customer groups (#1144)
- Add priceRanges back to uistate (#1151)
- Set visibility of getTaxPrice() to public in ProductWithoutChildren (#1159) (@JeroenVanLeusden)
- Improve check: and try to handle URL by URL rewrites if request path is NULL. (#1149) (@vmalyk)
- Unfilter getCoreCategories() from private getCategoryById() (#1154)
- Add ability to change region for Analytics call (#1131) (@bchatard)

### FIXES
- Add missing indexName for autocomplete sections (#1133)
- Add check if color object is defined for adaptive images (#1135)
- Add small change on category indexing for Enterprise Edition (#1136)
- Refactor loops and fix analytics overview issues (#1137)
- Fix missing 'out of' translation on search results page (#1139) (@NickdeK)
- Restore query value in custom instant search box (#1142) (@vmalyk)
- Fix instantsearch rangeInput labels (#1148)
- Recalculate special price if zero default pricing (#1160)
- Add missing label for queue method rebuildCategoryIndex (#1152) (@tezlopchan)
- Fix max original price for product with children (#1155) (@valeriish)
- Store scope category merchandising based on store_id param (#1156)
- Fix Subproduct Image Data (#1157)
- Add try/catch to add to cart push events (#1158)
- Fix for BE side renderting and caching 2 types of content (#1161) (@sudma)
- Fix: categories not included filtering on product listing (#1163)
- Fix: removing old feature checking for C&C that triggers deprecated endpoint (#1164)

### TOOLING
-  Update CI testing (#1140)

## 3.1.0

### UPDATES
- Fetch Algolia additional data only in the extension's sections in the Magento config (#1119)
- Remove image URL manipulation (#1120) by @fredden
- Add product source hook to modify search options (#1123) 
- Use button element for search button (#1102) by @fredden
- Set Price Calculation to true for every tax field during price calculation (#1124)
- Update maintainers.md with process info (#1128) 
- Update algoliaBundle with latest instantsearch version (#1127) 

### FIXES
- Fix to keep the price slider values in the filter when user refresh the page (#1121)
- Add missing handle for cms editor layout needed for pagebuilder (#1122) 
- Adding credentials check to prevent Magento from crashing on fresh install (#1125)

## 3.0.2

### FEATURES
- CMS Page indexing improvement (#1113) (by @vmalyk)

### UPDATES
- Add tags for QM and LPB queries to use VM if applicable (#1103)
- InfiniteHits change showMoreLabel to showMoreText (#1105)
- Turn off Perso when it’s not available in the plan but activated in the Magento admin (#1104)
- Keep custom Rules set directly on Algolia dashboard for CMS Pages, Suggestions and Additional sections. (#1106)
- Remove from composer suggestion for es compatibility (#1114)

### FIXES
- linter fix templates (#1108)
- Configurable product with broken image when set to “no_selection” (#1101) (by @dverkade)
- Insights Analytics - Fix Add to Cart Conversion (#1111)
- Added try/catch on CheckoutSuccess event (#1112)
- Merge 2 connect-src policy sections to 1 (#1110) (by @vmalyk)

## 3.0.1

### UPDATES
- Added some configuration to algoliaConfig JS object (#1097) 
- Update csp for proxy and update admin bundle (#1098) 

### FIXES
- Switch from mt_rand to random_int to meet marketplace expectations (#1095)
- Indexing queue grids fixes (#1096) 

## 3.0.0
This update will **break compatibility** if you're using the backend facets feature. Please read the [Magento 2.4 section](https://www.algolia.com/doc/integration/magento-2/getting-started/quick-start/#magento-24-compatibility) of our documentation to get more information about it. 

## New Features
- Compatibility with Magento 2.4

### UPDATES
- Remove less than IE9 condition from configuration template (#1068) 
- Add messaging for indexing queue and logs (#1070) 
- Remove IdentityInterface from job model class (#1071) 
- Convert condition to conditions formatting (#1072)
- Remove backend facets and Mysql Adapter (2.4 compatibility) (#1073) 
- Update PHP and magento framework versions (#1074) 
- Backport: Added algolia/algoliasearch-inventory-magento-2 to suggest (#1075) @vmalyk
- Remove PHP requirements from Composer (#1077) @vmalyk
- Set ACL resource titles are translatable. (#1080) @vmalyk
- If order not found fetch order from first order ID (#1081) 
- Exclude category facets from clearRefinement on category page (#1083)
- Update bundle with updated IS and autocomplete versions (#1084) 
- Add Customisation section to README.md (#1086) 

### FIXES
- Fix microdata on instantsearch (#1065) @flagbit
- Instantsearch Category Filter when category facet is not configured (#1069)
- Fix serialization issue with 2.4 (#1079) 
- Add image check to skip if placeholder for adaptive imgs (#1082)

### TOOLING
- Update CircleCi for Magento v2.3.5-2 and v2.4.0 (#1078)

## 2.0.2

### UPDATES
- Update setUserToken to cap character length (#1058) 
- Set forwardToReplicas for copy rules to false (#1059) 

- Use current store id to get settings for replicas (#1057) @flagbit
- Make sure original price range is saved for configurables (#1015) @flagbit

### FIXES
- Restore "search as you type" feature (#1061) 
- Fix error on URL during Pages indexing (#1012) @flagbit

## 2.0.1

### UPDATES
- Update the copyQueryRules method to use api client copyRules (#1029) 
- Removed obsolete trigger for catalog_product_entity_media_gallery from mview.xml (#1027) @vmalyk
- Add csp_whitelist for services (#1039) 
- Refactor getSalesData() method for optimisation (#1034) 
- Activate "filterPromotes" attribute for created Merchandising Rules (#1043)
- Add category_without_path only if categories is searchable (#969) @VincentMarmiesse

### FIXES
- Prevent division by zero in the Notice Helper when configuration is not set (#1026)
- Remove extra css import (#1013) @flagbit
- Bundle products collection to return getItems array (#1038) 
- Switch from priceRanges to input ranges widget for ISV4 (#1042) 
- Check the right storeId for moveIndex (#1016) @flagbit


### TOOLING
- Remove composer self-update from circleCI quality tools (#1032) 
- Update CircleCI quality tools to remove composer set and install (#1033) 

## 2.0.0
With the release of a new major version, we have decided to create minor and major version releases to allow those that want to continue on the minor version. This update will **break compatibility**. Please read the [upgrade guide](https://www.algolia.com/doc/integration/magento-2/getting-started/upgrading/#upgrading-from-v1-to-v2) for all of the file changes and updates included in this release. 

If you would like to stay on the minor version, please upgrade your composer to only accept versions less than version 2 like the example:

`"algolia/algoliasearch-magento-2": ">=1.13.1 <2.0"`

## New Features
- Algolia PHP Client v2 (from v1) (#848, #968, #984, #990) @DevinCodes  
- [Instantsearch v4](https://www.algolia.com/doc/guides/building-search-ui/upgrade-guides/js/) (from v2) (#838, #912) @tkrugg
- [Personalization](https://www.algolia.com/doc/integration/magento-2/how-it-works/personalization/) (#994, #998) 

## 1.13.1

### UPDATES
- Add warning after image cache is flushed (#983)

### FIXES
- Fix bundle product selections for subproducts (#982)
- Fixes visibility in B2B / Catalog Permissions raw SQL (#977)

## 1.13.0

## FEATURES
- Indexing Queue Log admin view (#929)

### UPDATES
- Add documentations links on top of the Indexing Queue page (#931)
- Archive logs cleaning (#928) 
- Admin notices refactoring (#921)
- Join 2 callbacks for autocomplete updated event (#926) @vmalyk
- Replace class names to ::class instead string names (#936) @vmalyk
- Added translation to ui components and source options (#938) @vmalyk
- Adminhtml improvements: XSS prevention, translations, etc (#939) @vmalyk
- Tests: improve class names usage and replace literal name to ::class (#940) @vmalyk
- Clean up adminhtml queue controllers (#968)

### FIXES
- Prevent type error for backend facet query (#911)
- B2B countable error in ProductDataArray class (#915)
- Hide out of stock for configurable products (#925) @vmalyk
- Remove "Replace categories" config dependency (#930)
- PHP 7.2 warning error fixes (#932)
- Remove Object manager and add factories to constructor (#937) @vmalyk
- Fix Landing Page Builder remove url rewrite when disabled (#944)
- Re-add forgotten indexOutOfStockOptions() method behaviour (#954)
- Use Guzzle to for version checking (#949)
- Fix configurable image condition (#964)

## 1.12.1

This release has been made possible thanks to the involvement of the community, with about half of the pull requests merged coming from the Magento ecosystem.

The Magento team at Algolia really wanted to thank our amazing community for its help.
For this release, a big shout out for:

- @DavidLambauer
- @JosephMaxwell
- @peterjaap
- @unicoder88
- @VincentMarmiesse
- @vmalyk

Thanks A LOT for your PRs, we really appreciate!

What this release brings:

### FEATURES
- Add extension notifier (#868)

### UPDATES
- Removed objectManager from ProductHelper (#814) (by @peterjaap)
- Removing the BaseAdminTemplate block (#822)
- Add config warnings for ES and MSI (#889)
- Remove catalog index price update by schedule subscription (#870) (by @unicoder88)
- Added alt attribute for img tags (#896) (by @vmalyk)
- Add "suggest" section modules in composer.json (#898) (by @vmalyk)
- Create replicas if Backend Facet Rendering is enabled (#902) (by @VincentMarmiesse)

### FIXES
- Fixed the dependency list (#843) (by @DavidLambauer)
- Pass set product website_id to load catalogrule prices with enabled customer groups (#853) (by @unicoder88)
- Clean scope code resolver when starting environment emulation (#857) (by @unicoder88)
- Fixing order of setting parameters (#859) (by @JosephMaxwell)
- Fixed Composer requirements and README.md (#884) (by @vmalyk)
- Fix Tier Price calculation (#887)
- Fix autocomplete additional sections link URL (#891)
- Fix errors in code instead ignore in PHPStan (#878) (by @vmalyk)
- Fix product image helper method to return set images (#899)
- Fix version to 1.12.1 for unsubscribe Mview migration (PR #870) (#910) (by @vmalyk)

### TOOLING
- Events tracking (#805)
- chore: fixes styleci configuration (#847)
- chore(ignores-phpstan-fixed-errors): sets reportUnmatchedIgnoredError (#877)
- ci: quality assurance tools  (#882)
- Ci/quality tools (#886)
- chore: increases phpstan level to 1  (#892)
- Make changes to pass new Marketplace test expectations (#906)

## 1.12.0

### FEATURES
-  Algolia's facets backend rendering for Mysql Engine (#802) 

### UPDATES
- The extension no longer supports Magento 2.1 **BC Break**
- B2B Feature : add condition for allow catalog browsing for enabling and add count check for list() (#820)
- Updated enabled logic to pull from the config helper class  (#820)
- Add ACL for Algolia Search configuration section (#829)
- Remove the isQueueActive() check for the product plugin (#830) 
- Update get product images (#823) 
- Remove Circle CI 2.1 check (#849) 
- Add facet query rules management + dashboard warnings (#844)
- Update video links in admin (#850) 
- Add new support page with tabs (#845) 
- Adjust the extension to be ready for upcoming MSI optional support that will come through another extension. (#841)
- Making PHPCompatibility assess no funky <7.1 PHP is used in our project
- Magento Cloud Development setup teardown (#860) 
- Add type checking tool configuration (#861) 
- Add notice when users have access to C&C Analytics but they haven't turned it on (#867)

### FIXES
- Add Store emulation for full category reindexing (#826) 
- Category Product Updates for Update on Schedule (#819) 
- Fix disabled autocomplete with active facet query rule) (#866)

## 1.11.3

### UPDATES
- Add compatibility with Magento 2.3.2 Search Adapter (#806)
- Batch size proccess of affected products after category update (#811) 

## 1.11.2

### UPDATES
- Fix setSettings on TMP index when settings were not properly merged (#785)
    * As well the settings are now set to the index immediately before the `move` operation so no settings are lost
- Update Plugins observers for Magento v2.1 compatibility (#783)
    * Use `after` and `before` plugin methods instead of `around` methods which increases DX and performance of the extension
- Update to Category Merchandising by adding notification for category display mode, 50 pins limit, and spacing update to Merchandising page (#795)
- Add price ranges widget to Landing Page Builder product grid (#779)
- Add storeID to getFacets for multi-store compatibility (#789)

## 1.11.1

- Fixed compatibility with PHP 5.6 (#776, #780) 
- Category plugin now uses "before" and "after" merhods instead of "around" methods (#775)
- Fetch "image" attribute for Product object during indexing (#772)

## 1.11.0

### FEATURES
- Tutorial videos inside the admin configuration (#704)
  * Added Youtube tutorial videos on top of each relevant configuration page of the extension.
- B2B Catalog Permissions (#695)
  * Added support for Magento Commerce (EE) edition features: Catalog Permissions and B2B Shared Catalog.
- Query merchandiser (#739) 
  * Feature to let you promote or demote products for a search. Based on Algolia's Query rules.

### UPDATES
- Refactor categories to be indexed by batches (#696)
- Translate HTML text in hit template (#702) 
- Refactored Queue mechanism (#698 #713 #740)
- Add native price facet handling (#700) 
- Branding Logo Upsell (#705)
- Better UX and copy on Analytics overview page (#712) 
- Use factory to create new AlgoliaSearch\Client (#722)
- Add an export button to the indexing queue grid for troubleshooting (#717)
- Update indexing queue grid collection to add status column for sortability (#718)
- Add "algoliaBundle" as parameter for instant search hooks (#725) 
- Encode search query sent to the backend from JS (#721) 
- "algolia_pages indexer" emulation restructure and added try/catch for debugging (#728)
- Show indexer warning when type mismatch between Algolia Products and Price Indexer (#734)
- Add afterAutocompleteStart hook (#747) 
- Add Max Record Size Limit (#746) 
- Change "let" for "var" in javascript files (#754)

### FIXES
- Keep ruleContexts when algoliaConfig.areCategoriesInFacets is false (#693)
- Fix Analytic Overview Update Action (#703)
- Prevents replicas to be created if InstantSearch Result Page is disabled (#694)
- Fix customer group prices on grouped products (#726) 
- Pull URLs of correct image types (#727)
- Fix SVG icons (#738) 
- Fix suggestions functionality when "All Departments" string is translated (#744)
- Fix Searchable attributes / Unretrieveable attributes configuration not saving correct scope (#750)

## 1.10.0

### FEATURES

- Landing Page Builder (#661, #687)
  * Feature to let you build dynamic merchandised landing pages based on Algolia results
- Products are reindex when catalog rule is applied (#666)
  * The extension is now subscribed to to changes in price index
- Extension's documentation was moved to [official Algolia documentation](https://www.algolia.com/doc/integration/magento-2/getting-started/quick-start/)
  * Links inside the extension was changed (#686)

### UPDATES

- Updated Reindex SKU form (#657)
  * Improved try/catches to allow some store views to continue when one of them doesn't qualify
  * Updated store name to show from which website/store group/store view
  * Updated global attributes to not include store since it is not necessary
- Updated minimal version of PHP API client in Composer.json to meet extension's dependencies (#671)
- Optimized fetch of child products during reindex of a configurable product (#664)
  * Improves performance - the indexing time of a configurable product dropped by 60%
- Optimized indexing queue settings (#665)
  * The biggest overhead is caused by SQL query to fetch products for a single job
  * We lowered the number of jobs to run and increased number of processed products, which reduces the overhead of SQL query
- Refactored `setSettings` method (#675) - **BC Break**
  * Set settings functionality was moved from `Helper\Data` class to newly created `Model\IndicesConfigurator` class
  * Added more information to logging to better understand what settings are pushed to Algolia
- Methods in `Helper\ConfigHelper` class now returns correct types from all its methods

### FIXES

- Fixed IE11 (ES6) compatibility of the extension (#670, #678, #683)
- Fixed displaying of product count in categories in autocomplete menu (#672)
- Fixed issue when it was not possible to select more than 2 attribute values for back-end filtering (#669)
- Fixed failing Visual Category Merchandising tool, when the name of the default store was different from `default` (#674)
- Fixed failing Prevent Backend Rendering feature, when no user-agent was specified in headers (#680)
- Fixed failing `count(null)` call in Category indexer on newer PHP versions (#681)


## 1.9.1

- Fixed `beforeAutocompleteSources` front-end hook to correct pass `sources` (#641)
- Removed legacy `isSearch()` function call from FiltersHelper (#649)
- Updated links to Algolia documentation (#652)
- New design and wording displayed when specific features are not enabled for used Algolia plan (#653)
- Fixed failing price calculation when no child products are assigned to a configurable product (#656)

## 1.9.0

### FEATURES
- Added new "Support page" to find and seek help with the extension (#606)
- Added new "Analytics overview" page to track business performance of the search (#620)
- SEO improvements: (#616)
    - Back-end of the extension now renders the same content as the front-end does on replaced category pages
    - Instant search pages URLs are SEO-friendly

### UPDATES
- The extension no longer supports Magento 2.0 (#588, #594) - **BC Break**
- No query rules are created by default configuration (#599)
- Prevented spoiling of attribute source model by checking if a product attribute uses source (#545)
- When a record is too big t be indexed in Algolia, SKUs of child attributes are truncated (#617)
- Removed "in_stock" condition to display "Add to cart" button on instant search page (#631)

### FIXES
- The Instant Search page and Autocomplete menu configurations are not wiped out when the feature is disabled (#593)
- Fixed price sorting on the front-end with customers group enabled (#625)
- Fixed HTML ID of facet template which was never used (#636)

## 1.8.4

- **Added compatibility with Magento 2.3** (#624)
- When searching for empty string, search results page displayed "__empty__" as searched query. Now it doesn't display anything (#586)
- Fixed failing configuration when query rules are not enabled on Algolia application (#591, #604)
- Removed categories from No results links in autocomplete menu when Categories are not set as attribute for faceting (#592)
- Fixed issue with serialized arrays when Autocomplete or Instant search features are turned off (#593)

## 1.8.3

* Removed the default facet query rule (attribute "color") (#600)

## 1.8.2

* Fixed error which showed Instant search components on checkout page (#572)
* Fixed administration categories and category merchandising on Magento 2.1 (#573)
* Fixed indexing queue page on Magento 2.1 (#575)
* Fixed configurable products' price calculation when parent product has zero price (#580)
* Fixed processed jobs removal from indexing queue (#582)

## 1.8.1

* Fixed PHP 5.5 support (#562)
* Fixed `archive` table creation (#566)
* Fixed PHP notice on not recognised product type (#566)

## 1.8.0

### FEATURES
- Possibility to [reindex specific SKUs](https://community.algolia.com/doc/m2/sku-reindexing-form/) (#536)
    - the form will give an option to reindex specific SKU(s)
    - if the product shouldn't be reindexed, the form shows the exact reason why the product is not indexed 
- Category visual merchandiser - Magento 2.1 and higher (#510)
    - the tool gives possibility to visually merchandise products on category pages powered by Algolia
    - it's placed in category detail in tab "Algolia Merchandising"
- Indexing queue page (#537)
    - The page shows the status and remaining jobs in indexing queue
    - It offers suggestions to improve performance of the queue to get the fastest indexing
- "Non-castable" attributes can now be specified in configuration (#507)
- Added support for tier prices (#558)

### UPDATES
- Configuration page was proofread and enhanced to provide better UX (#526, #529, #531)
- Values of `sku`s and `color`s are now correctly index within record of main configurable product
- Price in filter is correctly formatted (#539)
- Use correct column name (`row_id` vs. `entity_id`) based on staging module availability (#544)
- Improved `algolia_after_products_collection_build` event to pass all relevant parameters (#546)
- The extension has improved [Continuous Integration build](https://github.com/algolia/algoliasearch-magento-2/blob/master/.github/CONTRIBUTING.md) checking quality of code, coding standards and tests (#557)
- Refactored price calculation class (#558)

### FIXES
- Fixed incorrect replacement of "+" and "-" of toggle button of facet panel (#532)
- Fixed indexed URLs for CMS pages (#551)

## 1.7.2

Fixed JavaScript issue causing malfunctioning the extension in IE 11 (#538)

## 1.7.1

### UPDATES
- Algolia JS bundle were updated to it's latest version (#504)

### FIXES
- Fixed issue where configurable products were indexed with "0" prices (#527)
- The extension doesn't throw a fatal error when Algolia credentials are not provided (#505)
- Catalog rule's prices are now correctly indexed within configurable products (#506)
- Scope is correctly added to URLs (#509, #513)

## 1.7.0

### FEATURES
- [Click & Conversion analytics](https://www.algolia.com/doc/guides/analytics/click-analytics/) support (#435, #468, #486, #498) - [Documentation](https://community.algolia.com/magento/doc/m2/click-analytics/)
- Option to automatically create ["facet" query rules](https://www.algolia.com/doc/guides/query-rules/query-rules-overview/?language=php#dynamic-facets--filters) (#438)
- Extension now supports upcoming Algolia's A/B testing feature (#492)

### UPDATES
- Frontend event hooks mechanism was refactored to support multi event listeners (#437) - [Documentation](https://community.algolia.com/magento/doc/m2/frontend-events/)
- Refactoring of code to be more robust and reliable (#436)
- Product is updated in Algolia on it's stock status update (#443)
- Product thumbnail size is now configurable via `etc/view.xml` file (#448)
- `SKU`, `name`, `description` products' attributes are not casted from string (#483)
- Parent product of update child product is now always reindexed (#482)
- `EMPTY_QUEUE` constant name was replaced by more descriptive `PROCESS_FULL_QUEUE` name (#491)
- Refactored `CategoryHelper` to remove memory leak (#495)
- Expired special prices are now replaced by default prices even without reindex (#499)
- [InstantSearch.js library](https://community.algolia.com/instantsearch.js/) was updated to it's latest version bringing [routing feature](https://community.algolia.com/instantsearch.js/v2/guides/routing.html) to the extension (#500)
- Added link to Algolia configuration directly to "Stores" panel (#501)

### FIXES
- Extension now correctly removes disable products from Algolia (#447)
- Fixed the issue when some records weren't indexed because of too big previous record (#451)
- Fixed issue when product was not added to cart on first attempt after page load (#460)
- Removed filenames with asterisks which prevented the extension from being installed on Windows (#461)
- Fixed issue which fetched from DB not relevant sub products (#462)
- Fix issues with wrong category names (#467)
- Fixed issue when backend rendering was prevented not only on category pages (#471)
- Pages from disabled stores are not indexed anymore (#475)
- Fixed image types IDs to configure image sizes via `etc/view.xml` file (#478)
- Fixed exploding of line breaks on User Agents setting for Prevent backend rendering feature to work on Windows servers (#479)
- Correct default values for query suggestions (#484)
- TMP index is now not removed with not used replica indices (#488)
- Fixed documentation links (#490)
- Fixed issue which overrode instant search search parameters (#501)

## 1.6.0

### FEATURES
- New indexer which deletes all products which shouldn't be indexed in Algolia (#405)
- Facets now support [**search for facet values**](https://www.algolia.com/doc/api-reference/api-methods/search-for-facet-values/) feature (#408)
- The extension now displays the right image for a color variant depending on search query or selected color filter (#409)
- Experimental feature to prevent backend rendering of category and search results pages (#413)
    - Use very carefully and read [documentation](https://community.algolia.com/magento/doc/m2/prevent-backend-rendering/) before enabling it
- Infinite scrolling on instant search pages (#414)
- Replica indices are automatically deleted when removing sorting options in configuration (#430)

### UPDATES
- Code is now more readable - **BC Break**
    - shorter lines (#402)
    - lower cyclomatic complexity (#410)
- Price calculation was moved to separate class (#411) - **BC Break**
- Most of `protected` class members were changed to `private` ones (#415) - **BC Break**
- Ranking formula of replicas now contain `filters` rule (#419)
- It's now possible to remove autocomplete menu sections by specifying 0 results in configuration (#429)

### FIXES
- Fixed buggy behavior on iOS when scrolling in autocomplete was not possible (#401)
- Fixed magnifying glass icon next to query suggestions (#403)
- Fixed URL of image placeholders (#428)

## 1.5.0

### FEATURES
- Added option to index empty categories (#382)
- Travis CI now correctly runs builds from community pull requests (#383, #384)
- **BC Break** - Instant search page is now powered by InstantSearch.js v2 (#394)
    - Migration guide: https://community.algolia.com/instantsearch.js/v2/guides/migration.html
    - Magnifier glass and reset search icons are now added directly by ISv2 - old were removed
    - Some template variables were changed (see migration guide)
    - CSS for slider was refactored
- The extension code is checked by [PHPStan](https://github.com/phpstan/phpstan) (#396)

### UPDATES
- Products' and categories' collections now uses `distinct` to fetch only unique records (#371)
- SKUs, names and descriptions are not casted from string to numeric types (#375)
- Configurable product is hidden from search when all its variants are out of stock and out of stock products shouldn't be displayed (#378)
- Stock Qty is not fetched with inner query in collection, but with StockRegistry (#386)
- Indexing jobs for disabled stores are not added to queue anymore (#392)
- **BC Break** - `BaseHelper` class was completely removed (#388, #390)
    - Entity helpers are not dependent on any base class
    - Indexer names can be get from `Data` helper now

### FIXES
- Query suggestions are correctly escaped when displayed (#373)
- Fixed error when `in_stock` comes from `$defaultData` (#374)
- Grouped products now correctly display price ranges (#377)
- The extension now correctly deletes out of stock products from Algolia (#381)
- **BC Break** - Fixed fetching of group ID on frontend (#365)
- Original prices is now displayed correctly with customer groups enabled (#391, #398, #399)
- Cart icon is now clickable on mobile devices (#395, #397)

## 1.4.0

### FEATURES
- When a record is too big to be indexed in Algolia the description displays which attribute is the longest and why the record cannot be indexed (#367)

### UPDATES
- Algolia configuration menu was moved lower (#329)
- Optimized TravisCI (#335)
- More restricted search adapter (#357)
- Indexed product URLs now will never contain SID (#361)

### FIXES
- Fixed price calculations (#330)
- Fixed instant search page with no results - now it displays better "no results" message (#336)
- Fixed attributes to retrieve (#338)
- Fixed `unserialize` method for Magento 2.2 (#339)
- Fixed undefined array index `order` (#340)
- Fixed buggy hover on in autocomplete menu on iOS devices (#351)
- Fixed issue with mixed facets and sorts labels (#354)
- Fixed special prices for customer groups (#359)
- Fixed categories fetching (#366)

## 1.3.0

Since this release, the extension is **Enterprise Edition compliant**!

### FEATURES
- Support of **Magento 2.2** (#319)
- Processing of queue runner is now logged in `algoliasearch_queue_log` table (#310)
- Enabled selection of autocomplete items (#316)

### UPDATES
- Refactored ConfigHelper - removed unused methods (#317)

### FIXES
- API is not called on a non-product page (#311)
- Query rules are not erased on full reindex with queue enabled (#312)

## 1.2.1

- Added configuration option to turn on debug regime for autocomplete menu (#281)
- Fixed the infinite loop in queue processing when ran with `EMPTY_QUEUE=1` (#286)
- Fixed PHP notice on reindex / save settings when `categories` attribute was missing from attributes to index (#293)
- Products with visibility set to `catalog` only are still indexed to show them on category pages (#294)
- Fixed issue which indexed categories within products which shouldn't be displayed in menu (#295)
- Optimized `getPopularQueries` method (#297)
- Fixed issue with missing config default values on Magento 2.1.0 and higher (#300)

## 1.2.0

### FEATURES

- Analytics - the extension now uses Magento's GA to measure searches (#253)
    - [Documentation](https://community.algolia.com/magento/doc/m2/analytics/)
- Option to send an extra Algolia settings to Algolia indices (#245)
- The configuration page now displays information about the indexing queue and gives possibility to clear the queue (#262)
- In attribute select boxes (sorts, facets, ranking, ...) is now possible to choose from all attributes and not just those set as "attribute to indexing" (#257)
- Option to disable synonyms management in Magento (#260)
    - By default it's turned off - if you're using synonyms management in Magento, please turn it on after the upgrade
- Extension back-end events are now more granular (#266)
    - [Documentation](https://community.algolia.com/magento/doc/m2/backend/)

### UPDATES

- All CSS selectors were prefixed with Algolia containers and unused styles were removed (#246)
    - **BC break** - please check the look & feel of your results
- Algolia settings are now pushed to Algolia after the save of extra settings configuration page (#258)
- Added titles to configuration sections (#259)
- **BC Break** - Unused "deleteIndices" method were removed (#263)


### FIXES

- Fix the issue with Algolia error when more than 1000 products are supposed to be deleted (#249)
- Fixed the thumbnail URL when using `/pub/` directory as the root directory (#247)
    - [Documentation](https://community.algolia.com/magento/faq/#in-magento2-the-indexed-image-urls-have-pub-at-the-beginning)
- Fix the issue when backend was still enabled even though it was set as disabled in configuration (#256)
- Fix the issue when indexing was disabled, but the extension still performed some indexing operations (#261)
- Fix category fetching on Magento EE (#265)
- Fix the back button on category pages to not return all products from the store (#267)
- CMS pages are no longer index when the "Pages" section is removed from Addition sections (#271)

## 1.1.0

- Fixed products prices - now all prices (currencies, promos, ...) are correctly indexed (#233)
- Optimized the number of delete queries (#209)
- Image URLs are indexed without protocol (#211)
- Queue processing is now optimized and process always the right number of jobs (#208)
- Fixed the autocomplete menu on mobile (#215, #222)
- Fixed the replica creation with customers' groups enabled (#217)
- Fixed broken reference on Magento_Theme (#224)
- Fix for overloaded queued jobs (#229, #228)
- Fixed encoding of CMS pages (#227)
- Fixed image URLs with double slashes (#234)
- Fixed `attributesToRetrieve` to contain category attributes (#235)

**BC Breaks**
- Refactored `configuration.phtml` - all the logic moved to `Block` class (#238)
- Optimized CSS and assets - removed couple of images and CSS classes (#236)
- JS hooks - instantsearch.js file was completely refactored to create IS config object which can be manipulated via hook method (#240)

## 1.0.10

- Fix IS on replaced category page (#202)

## 1.0.9

- `algoliaBundle` is now loaded only via requireJS (#171)
- Fixed warning raised by nested emulation (#175)
- Fixed indexing of secured URLs (#174)
- Fixed the issue when some products were not indexed due to bad SQL query (#181)
- `categories` attribute is automatically set as an attribute for faceting when Replace categories is turned on (#184)
- Fixed set settings on TMP indices (#186)
- Settings now sends `searchableAttributes` instead of `attributesToIndex` (#187)
- Fixed IS page when using pagination and refreshing the page (#195)
- Fixed filters and pagination on category pages (#200)

## 1.0.8

- Fixed the requireJS issue introduced in 1.0.6, which ended up in administration's JavaScript not working (#168, #169)

## 1.0.6

- Fixed indexing of out-of-stock products (#142)
- Fixed CSS for showing products's ratings on instant search page (#143)
- The category refinement is now displayed in Current filters section and it's easy to remove on replaced category page (#144)
- Fixed indexing of prices with applied price rules (#145, #160)
- Formatted default original price attribute is now retrieved from Algolia by default (#151)
- Fixed showing of "Add to cart" button (#152)
- Exception is not thrown anymore from Algolia indexers when Algolia credentials are not filled in (#155)
    - Fixes the installation abortion when the extension was installed before Magento's installation
- Fixed the layout handle to load templates correctly to Ultimo theme (#156)
- Fixed admin JavaScript to load correctly and not conflict with other pages (#159, #162)
- `script` and `style` tags are now completely (with it's content) removed from CMS pages' indexed content (#163)
- New version of instantsearch.js and autocomplete.js libraries (#165)

## 1.0.5

- Official support of Magento >= 2.1 (#117)
- Fixed method signature for delete objects in Algolia (#120)
- Show all configuration options in website and store views (#133)
- Option "Make SEO Request" is enabled by default now (#134)
- CMS pages are now indexed correctly for specific stores (#135)
- Product's custom data now contains it's `type` in `algolia_subproducs_index` event (#136)
- Replica indices are now not created when Instant Search feature is not enabled (#137)
- New Algolia logo is used in autocomplete menu (#138)
- The extension now sends `replicas` index setting instead of `slaves` (#139)
- Products are now indexed correctly into all assigned stores (#140)

## 1.0.4

- Fixed User-Agent from Magento 1 to Magento 2 (#92)
- Fixed additional sections' links in autocomplete menu (#93)
- All searchable attributes are set as Unordered by default (#94)
- Fixed configHelper to use ProductMetadataInterface to get the correct dependecy (#97)
- Fixed indexing of categories when option "Show categories that are not included in the navigation menu" weren't taken into account (#100)
- Fixed backend Algolia adapter to correctly respect "Make SEO request" configuration (#101)
- Fixed images config paths (#104)
- Added specific HTML classes to refinement widget containers (#105)
- Fixed the issue when queue runner didn't process any job after specific settings changed. Now it process always at least one job (#106)
- Fixed the functionality of "Add To Cart" button (#107)
- Attribute `in_stock` is now exposed in Algolia configuration and can be used for custom ranking or sorting (#109)
- Add `algolia_get_retrievable_attributes` custom event to `getRetrievableAttributes` method to allow developers set custom retrievable  attributes for generated API keys (#112)
- Fixed queue issue when `store_id` parameter was not passed to `deleteObjects` categories' operation (#113)

## 1.0.3

- Fixed issue with indexing content on Magento 2.1 EE and higher (#87)
- Fixed page indexing to index pages only from active stores (#82)

## 1.0.2

- Fixed issue with merging JS files in administration - added new line at the end of [algoliaAdminBundle.min.js](https://github.com/algolia/algoliasearch-magento-2/blob/master/view/adminhtml/web/algoliaAdminBundle.min.js)

## 1.0.1

- Fixed issue with merging JS files - added new line at the end of [algoliaBundle.min.js](https://github.com/algolia/algoliasearch-magento-2/blob/master/view/frontend/web/internals/algoliaBundle.min.js)
- Fixed page indexing when some excluded pages were set
- Fixed data types of `enabled` variables in `algoliaConfig`
- Fixed few typos

## 1.0.0

- Release

## 0.9.1

- Remove `debug: true` from autocomplete menu

## 0.9.0

- Optimized front-end (#54) - **BC break!** 
    - Only necessary JS configuration is now rendered into HTML code, all other JS code is now loaded in within JS files
    - Templates were re-organized to make it's structure more readable
    - Layout's XML files were rewritten and optimized
    - Extension's assets were removed and replaced by SVGs
- Fixed CSS of autocomplete menu's footer (#55, #58)
- Instantsearch.js library was updated to it's latest version (#56)
- The extension officially supports only 2.0.X versions of Magento, however it's still possible and encouraged to use it on 2.1.0 (#53)
- Fixed some annotations in code (#52, #51)

## 0.8.4

- Always index categories' attribute `include_in_menu`
- Follow Magento 2 coding styles

## 0.8.3

- Add license information to `composer.json`

## 0.8.2

- Fix fatal error thrown on Algolia search Adapter on version ~2.0.0
- Fix version in `composer.json`

## 0.8.1

- Fix fatal error thrown when "Make SEO request" was turned on
- Follow the new Algolia's UA convention

## 0.8.0

Initial stable release
