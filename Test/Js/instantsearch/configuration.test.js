import { beforeEach, describe, expect, test } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createInstantSearchContext } from '../support/instantsearch-context.js';

describe('instantsearch › configuration', () => {
    let component, common, liteClient, compositionClient, searchClient;

    beforeEach(async () => {
        setConfig();
        document.body.innerHTML = '';
        window.location.hash = '';
        ({ component, common, liteClient, compositionClient, searchClient } = await createInstantSearchContext());
    });

    describe('client initialization', () => {
        test('uses the search client and the products index when Smart Groups is disabled', () => {
            const options = component.getClientOptions();

            expect(liteClient).toHaveBeenCalledWith('APP_ID', 'SEARCH_KEY');
            expect(compositionClient).not.toHaveBeenCalled();
            expect(options).toEqual({
                searchClient: searchClient,
                indexName: 'magento2_default_products',
                routing: common.routing,
            });
        });

        test('uses the composition client and the composition id when Smart Groups is enabled', () => {
            setConfig({ smartGroups: { enabled: true, compositionId: 'comp1___idx' } });

            const options = component.getClientOptions();

            expect(compositionClient).toHaveBeenCalledWith('APP_ID', 'SEARCH_KEY');
            expect(liteClient).not.toHaveBeenCalled();
            expect(options).toEqual({
                searchClient: { kind: 'composition-client' },
                compositionID: 'comp1___idx',
                routing: common.routing,
            });
            expect(options).not.toHaveProperty('indexName');
        });

        test('falls back to the search client when Smart Groups has no composition id', () => {
            setConfig({ smartGroups: { enabled: true, compositionId: '' } });

            expect(component.getClientOptions()).toHaveProperty('indexName', 'magento2_default_products');
        });

        test.each([
            ['search', {}],
            ['composition', { smartGroups: { enabled: true, compositionId: 'comp1___idx' } }],
        ])('lets the beforeInstantsearchInit hook alter the %s options', (_label, overrides) => {
            setConfig(overrides);
            common.registerHook('beforeInstantsearchInit', (options) => ({ ...options, searchFunction: 'custom' }));

            expect(component.getClientOptions().searchFunction).toBe('custom');
        });
    });

    describe('utilities', () => {
        test('getProductIndexName suffixes the main index', () => {
            expect(component.getProductIndexName()).toBe('magento2_default_products');
        });

        test('getAlgoliaAgent includes the extension version', () => {
            expect(component.getAlgoliaAgent()).toBe('Magento2 integration (3.20.0)');
        });

        test('prepareSortingIndices puts the relevance sort first', () => {
            setConfig({ sortingIndices: [{ name: 'idx_price_asc', label: 'Price' }] });

            component.prepareSortingIndices();

            expect(algoliaConfig.sortingIndices).toEqual([
                { name: 'magento2_default_products', label: 'Relevance' },
                { name: 'idx_price_asc', label: 'Price' },
            ]);
        });

        test('prepareSortingIndices also puts the main index as the relevance strategy first for Smart Groups', () => {
            setConfig({
                smartGroups: {
                    enabled: true,
                    compositionId: 'comp1___idx',
                    sortings: [{ label: 'Price', strategy: 'price_asc' }],
                },
            });

            component.prepareSortingIndices();

            expect(algoliaConfig.smartGroups.sortings).toEqual([
                { label: 'Relevance', strategy: 'magento2_default_products' },
                { label: 'Price', strategy: 'price_asc' },
            ]);
        });

        test('getTemplateContentsFromDOM returns the template markup', () => {
            document.body.innerHTML = '<script type="text/template" id="tpl"><b>{{name}}</b></script>';

            expect(component.getTemplateContentsFromDOM('#tpl')).toBe('<b>{{name}}</b>');
        });

        test('getTemplateContentsFromDOM throws for an unknown template', () => {
            expect(() => component.getTemplateContentsFromDOM('#nope')).toThrow('Invalid template selector: #nope');
        });
    });

    describe('checkInstantSearchEnablement', () => {
        beforeEach(() => {
            document.body.innerHTML = '<div class="columns"></div>';
        });

        test('is true when everything is in place', () => {
            expect(component.checkInstantSearchEnablement()).toBe(true);
        });

        test.each([
            ['instant search is disabled', { instant: { enabled: false } }],
            ['the page is not a search page', { isSearchPage: false }],
        ])('is false when %s', (_label, overrides) => {
            setConfig(overrides);

            expect(component.checkInstantSearchEnablement()).toBe(false);
        });

        test('throws when the instant selector matches nothing', () => {
            setConfig({ instant: { selector: '.missing' } });

            expect(() => component.checkInstantSearchEnablement()).toThrow('Invalid instant-search selector: .missing');
        });

        test('throws when the autocomplete input lives inside the instant selector', () => {
            document.body.innerHTML = '<div class="columns"><input id="search"></div>';

            expect(() => component.checkInstantSearchEnablement()).toThrow("can't have a search input");
        });

        test('allows the autocomplete input inside the instant selector when autocomplete is disabled', () => {
            document.body.innerHTML = '<div class="columns"><input id="search"></div>';
            setConfig({ autocomplete: { enabled: false } });

            expect(component.checkInstantSearchEnablement()).toBe(true);
        });
    });

    describe('getRuleContexts', () => {
        test('always contains the facet filters context and the empty legacy context', () => {
            expect(component.getRuleContexts()).toEqual(['magento_filters', '']);
        });

        test('adds the merchandising context on a category', () => {
            setConfig({ request: { categoryId: '12' } });

            expect(component.getRuleContexts()).toEqual(['magento_filters', '', 'magento-category-12']);
        });

        test('landing page context', () => {
            setConfig({ request: { landingPageId: '7' } });

            // CHARACTERIZATION: encodes current behavior, needs confirmation
            // The nested push() pushes the landing page prefix, then the array length concatenated with the id ("3" + "7"),
            // instead of a single "magento-landingpage-7" context
            expect(component.getRuleContexts()).toEqual(['magento_filters', '', 'magento-landingpage-', '37']);
        });
    });

    describe('getSearchParameters', () => {
        test('contains the page size and the rule contexts', () => {
            expect(component.getSearchParameters()).toEqual({
                hitsPerPage: 20,
                ruleContexts: ['magento_filters', ''],
            });
        });

        test('refines on the current category level when categories are not a facet', () => {
            setConfig({ areCategoriesInFacets: false, request: { path: 'Men /// Shoes', level: '1' } });

            expect(component.getSearchParameters().facetsRefinements).toEqual({
                'categories.level1': ['Men /// Shoes'],
            });
        });

        test('does not add the category refinement when it is already in the url hash', () => {
            setConfig({ areCategoriesInFacets: false, request: { path: 'Men', level: '0' } });
            window.location.hash = '#categories.level0=Men';

            expect(component.getSearchParameters()).not.toHaveProperty('facetsRefinements');
        });

        test('filters on the category page id attribute for visual merchandising', () => {
            setConfig({
                isCategoryPage: true,
                instant: { isVisualMerchEnabled: true, categoryPageIdAttribute: 'categoryPageId' },
                request: { path: 'Men "Sport"' },
            });

            expect(component.getSearchParameters().filters).toBe('categoryPageId:"Men \\"Sport\\""');
        });
    });
});
