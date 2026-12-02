import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { loadModule } from './support/load-module.js';
import { setConfig } from './support/algolia-config.js';

describe('instantsearch', () => {
    let component;
    let common;
    let lib;
    let searchClient;
    let liteClient;
    let compositionClient;
    let priceUtils;

    const widgetMock = (name) => vi.fn((config) => ({ widget: name, config }));

    const createLib = () => Object.assign(vi.fn(() => ({})), {
        routers: { history: (options) => options },
        widgets: {
            panel: vi.fn((panelOptions) => (widget) => (config) => ({ panelled: true, panelOptions, widget, config })),
            dynamicWidgets: vi.fn((config) => ({ widget: 'dynamicWidgets', config })),
            refinementList: widgetMock('refinementList'),
            hierarchicalMenu: widgetMock('hierarchicalMenu'),
            rangeInput: widgetMock('rangeInput'),
            rangeSlider: widgetMock('rangeSlider'),
            hits: widgetMock('hits'),
        },
    });

    const loadComponent = async () => {
        lib = createLib();
        searchClient = { addAlgoliaAgent: vi.fn() };
        liteClient = vi.fn(() => searchClient);
        compositionClient = vi.fn(() => ({ kind: 'composition-client' }));
        priceUtils = { formatPrice: vi.fn((value, format) => `${format.symbol}${value}`) };
        common = await loadModule('internals/common', { algoliaInstantSearchLib: lib });

        component = await loadModule('instantsearch', {
            algoliaInstantSearchLib: lib,
            algoliaSearchLib: { liteClient },
            algoliaCompositionLib: { compositionClient },
            algoliaCommon: common,
            algoliaTemplateEngine: {},
            algoliaInsights: {},
            algoliaHooks: {},
            'Magento_Catalog/js/price-utils': priceUtils,
        });
    };

    beforeEach(async () => {
        setConfig();
        document.body.innerHTML = '';
        window.location.hash = '';
        await loadComponent();
    });

    afterEach(() => {
        vi.useRealTimers();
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

    describe('results widgets', () => {
        beforeEach(() => {
            vi.spyOn(component, 'getTemplateContentsFromDOM').mockReturnValue('<template/>');
        });

        test('getPaginationWidget uses the translated labels', () => {
            expect(component.getPaginationWidget()).toMatchObject({
                container: '#instant-search-pagination-container',
                templates: { previous: 'Previous', next: 'Next' },
            });
        });

        test.each([
            ['hits and pagination', false, ['hits', 'pagination'], 'infiniteHits'],
            ['infinite hits', true, ['infiniteHits'], 'hits'],
        ])('configureHits configures %s', (_label, infiniteScrollEnabled, expectedKeys, absentKey) => {
            setConfig({ instant: { infiniteScrollEnabled } });

            const configuration = component.configureHits({}, { helper: {} });

            expect(Object.keys(configuration)).toEqual(expectedKeys);
            expect(configuration).not.toHaveProperty(absentKey);
        });

        test('getHitsWidget transformItems decorates every hit', () => {
            setConfig({ instant: { isAddToCartEnabled: true } });
            const search = { helper: { lastResults: { index: 'idx_products' } } };
            const [item] = component.getHitsWidget(search).transformItems(
                [{ objectID: '1', url: 'https://shop.test/p.html', _highlightResult: {} }],
                { results: { nbPages: 3 } }
            );

            expect(item.__indexName).toBe('idx_products');
            expect(item.isAddToCartEnabled).toBe(true);
            expect(item.addToCart.action).toContain('/product/1/');
            expect(item.algoliaConfig).toBe(window.algoliaConfig);
        });

        test.each([
            [1, 'none'],
            [4, 'block'],
        ])('getHitsWidget hides the pagination for %i page(s) when hidePagination is on', (nbPages, display) => {
            setConfig({ instant: { hidePagination: true } });
            document.body.innerHTML = '<div id="instant-search-pagination-container"></div>';
            const search = { helper: { lastResults: { index: 'idx' } } };

            component.getHitsWidget(search).transformItems([], { results: { nbPages } });

            expect(document.getElementById('instant-search-pagination-container').style.display).toBe(display);
        });

        test('getInfiniteHitsWidget transformItems decorates every hit', () => {
            const search = { helper: { lastResults: { index: 'idx_products' } } };

            const [item] = component.getInfiniteHitsWidget(search).transformItems(
                [{ objectID: '1', url: 'https://shop.test/p.html', _highlightResult: {} }]
            );

            expect(item.__indexName).toBe('idx_products');
        });

        test('getSortByWidget exposes the sorting indices', () => {
            setConfig({ sortingIndices: [{ name: 'idx_price_asc', label: 'Price' }] });

            expect(component.getSortByWidget().items).toEqual([{ label: 'Price', value: 'idx_price_asc' }]);
        });

        test('getStatsWidget text computes the displayed range and delegates to the template processor', () => {
            const templateProcessor = { process: vi.fn(() => 'rendered') };

            const text = component.getStatsWidget(templateProcessor).templates.text({
                page: 1, hitsPerPage: 20, nbHits: 25, processingTimeMS: 12,
            });

            expect(text).toBe('rendered');
            expect(templateProcessor.process).toHaveBeenCalledWith('<template/>', expect.objectContaining({
                first: 21, last: 25, seconds: 0.012,
            }));
        });

        test('search box queryHook flags the interaction and updates the page title with the escaped query', () => {
            setConfig({ isSearchPage: true });
            document.body.innerHTML = '<div class="page-title-wrapper"><span class="base"></span></div>';
            const search = vi.fn((value) => `searched:${value}`);

            const result = component.getSearchBoxWidget().queryHook('<b>', search);

            expect(result).toBe('searched:<b>');
            expect(component.hasInteracted).toBe(true);
            expect(document.querySelector('.page-title-wrapper span.base').innerHTML)
                .toBe("Search results: '&lt;b&gt;'");
        });

        test('search box queryHook leaves the page title alone on a category page', () => {
            setConfig({ isSearchPage: true, request: { categoryId: '12', landingPageId: '' } });
            document.body.innerHTML = '<div class="page-title-wrapper"><span class="base">Men</span></div>';

            component.getSearchBoxWidget().queryHook('shoes', (value) => value);

            expect(document.querySelector('.page-title-wrapper span.base').innerHTML).toBe('Men');
        });
    });

    describe('facets', () => {
        const facet = (overrides = {}) => ({
            attribute: 'color',
            type: 'conjunctive',
            label: 'Color',
            wrapper: null,
            ...overrides,
        });

        beforeEach(() => {
            document.body.innerHTML = '<div id="instant-search-facets-container"></div>';
            vi.spyOn(component, 'getTemplateContentsFromDOM').mockReturnValue('<item/>');
        });

        test.each([
            ['priceRanges', 'rangeInput'],
            ['slider', 'rangeSlider'],
            ['conjunctive', 'refinementList'],
            ['disjunctive', 'refinementList'],
        ])('getFacetConfig builds a %s facet as a %s widget', (type, widgetType) => {
            const [name] = component.getFacetConfig(facet({ type, wrapper: document.body }));

            expect(name).toBe(widgetType);
        });

        test('getFacetConfig rejects unknown facet types', () => {
            expect(() => component.getFacetConfig(facet({ type: 'weird' }))).toThrow('Invalid facet widget type: weird');
        });

        test('getFacetWidget (deprecated) delegates to getFacetConfig', () => {
            const spy = vi.spyOn(component, 'getFacetConfig');
            const input = facet({ wrapper: document.body });

            component.getFacetWidget(input, {});

            expect(spy).toHaveBeenCalledWith(input);
        });

        test('getFacetContainer appends a dedicated container to the facets wrapper', () => {
            const wrapper = document.getElementById('instant-search-facets-container');

            const container = component.getFacetContainer(facet({ attribute: 'price.USD.default', wrapper }));

            expect(container.className).toBe('is-widget-container-price_USD_default');
            expect(wrapper.contains(container)).toBe(true);
        });

        test('getFacetContainer creates nothing when dynamic facets are enabled', () => {
            setConfig({ instant: { isDynamicFacetsEnabled: true } });
            const wrapper = document.getElementById('instant-search-facets-container');

            expect(component.getFacetContainer(facet({ wrapper }))).toBeNull();
            expect(wrapper.children).toHaveLength(0);
        });

        test.each([
            ['getConjunctiveFacetConfig', 'and', 'conjunctive'],
            ['getDisjunctiveFacetConfig', 'or', 'disjunctive'],
        ])('%s builds a refinement list with the %s operator', (method, operator, cssClass) => {
            const [, config] = component[method](facet({ wrapper: document.body }));

            expect(config).toMatchObject({ attribute: 'color', operator, limit: 10, cssClasses: { root: cssClass } });
            expect(config.sortBy).toEqual(['count:desc', 'name:asc']);
        });

        test('refinement lists are not sorted client side when dynamic facets are enabled', () => {
            setConfig({ instant: { isDynamicFacetsEnabled: true } });

            const [, config] = component.getConjunctiveFacetConfig(facet({ wrapper: document.body }));

            expect(config).not.toHaveProperty('sortBy');
            expect(config.container).toBeNull();
        });

        test('searchable facets get the search for facet values options', () => {
            const [, config] = component.getConjunctiveFacetConfig(facet({ wrapper: document.body, searchable: '1' }));

            expect(config.searchable).toBe(true);
            expect(config.searchablePlaceholder).toBe('Search for other…');
            expect(config.templates.searchableNoResults).toContain('No results');
        });

        test('non searchable facets are left untouched', () => {
            const [, config] = component.getConjunctiveFacetConfig(facet({ wrapper: document.body, searchable: '0' }));

            expect(config).not.toHaveProperty('searchable');
        });

        test.each([
            ['conjunctive', { facets: [{ name: 'color' }], disjunctiveFacets: [] }, false],
            ['conjunctive', { facets: [], disjunctiveFacets: [{ name: 'color' }] }, true],
            ['disjunctive', { facets: [], disjunctiveFacets: [{ name: 'color' }] }, false],
            ['disjunctive', { facets: [{ name: 'color' }], disjunctiveFacets: [] }, true],
        ])('the %s panel is hidden=%s given the results', (type, results, hidden) => {
            const options = component.getRefinementFacetPanelOptions(facet({ type }));

            expect(options.hidden({ results })).toBe(hidden);
        });

        test('a refinement panel is hidden while there are no results', () => {
            expect(component.getRefinementFacetPanelOptions(facet()).hidden({})).toBe(true);
        });

        test('the pricing panel is hidden when the range has a single value', () => {
            const { hidden } = component.getPricingFacetPanelOptions(facet({ attribute: 'price' }));

            expect(hidden({ range: { min: 10, max: 10 } })).toBe(true);
            expect(hidden({ range: { min: 10, max: 20 } })).toBe(false);
        });

        test('the panel header falls back to the attribute when the facet has no label', () => {
            expect(component.getDefaultFacetPanelTemplates(facet({ label: '' })).header).toBe('<div class="name">color</div>');
        });

        test('getRangeSliderFacetConfig formats price tooltips as prices', () => {
            setConfig({ priceFormat: { symbol: '$' } });

            const [, config] = component.getRangeSliderFacetConfig(facet({ attribute: 'price.USD.default', wrapper: document.body }));

            expect(config.tooltips.format(10)).toBe('$10');
            expect(priceUtils.formatPrice).toHaveBeenCalledWith(10, { symbol: '$' });
        });

        test('getRangeSliderFacetConfig formats other tooltips as integers', () => {
            const [, config] = component.getRangeSliderFacetConfig(facet({ attribute: 'rating', wrapper: document.body }));

            expect(config.tooltips.format('4.7')).toBe(4);
            expect(priceUtils.formatPrice).not.toHaveBeenCalled();
        });
    });

    describe('configureFacets', () => {
        beforeEach(() => {
            document.body.innerHTML = '<div id="instant-search-facets-container"></div>';
            vi.spyOn(component, 'getTemplateContentsFromDOM').mockReturnValue('<item/>');
        });

        test('groups the facet widget configs by widget type', () => {
            setConfig({
                facets: [
                    { attribute: 'color', type: 'conjunctive' },
                    { attribute: 'size', type: 'disjunctive' },
                    { attribute: 'categories', type: 'conjunctive' },
                ],
            });

            const configuration = component.configureFacets({});

            expect(configuration.refinementList.map((config) => config.attribute)).toEqual(['color', 'size']);
            expect(configuration.hierarchicalMenu).toHaveLength(1);
        });

        test('appends the price key to price facets', () => {
            setConfig({ facets: [{ attribute: 'price', type: 'slider' }] });

            const configuration = component.configureFacets({});

            expect(configuration.rangeSlider[0].attribute).toBe('price.USD.default');
        });

        test('keeps widgets that were already configured', () => {
            setConfig({ facets: [{ attribute: 'color', type: 'conjunctive' }] });

            const configuration = component.configureFacets({ refinementList: [{ attribute: 'existing' }] });

            expect(configuration.refinementList.map((config) => config.attribute)).toEqual(['existing', 'color']);
        });

        test('lets the beforeFacetInitialization hook provide a custom builder per attribute', () => {
            setConfig({ facets: [{ attribute: 'color', type: 'conjunctive' }] });
            common.registerHook('beforeFacetInitialization', (builders) => ({
                ...builders,
                color: () => ['rangeInput', { attribute: 'custom-color' }],
            }));

            const configuration = component.configureFacets({});

            expect(configuration.rangeInput).toEqual([{ attribute: 'custom-color' }]);
            expect(configuration).not.toHaveProperty('refinementList');
        });
    });

    describe('categories facet builder', () => {
        const buildCategoriesConfig = (facet = { attribute: 'categories', wrapper: document.body }) =>
            component.getCategoriesFacetConfigBuilder()(facet)[1];

        test('builds a hierarchical menu over 10 category levels', () => {
            const config = buildCategoriesConfig();

            expect(config.attributes).toHaveLength(10);
            expect(config.attributes[0]).toBe('categories.level0');
            expect(config.attributes[9]).toBe('categories.level9');
            expect(config.separator).toBe(' /// ');
            expect(config).not.toHaveProperty('rootPath');
        });

        test('roots the menu at the current category on a category page', () => {
            setConfig({ isCategoryPage: true, request: { path: 'Men' } });

            expect(buildCategoriesConfig().rootPath).toBe('Men');
        });

        test('transformItems leaves the items alone outside of category pages', () => {
            const items = [{ value: 'Men' }];

            expect(buildCategoriesConfig().transformItems(items)).toBe(items);
        });

        test('transformItems adds the category url on a category page with navigation enabled', () => {
            setConfig({
                isCategoryPage: true,
                instant: { isCategoryNavigationEnabled: true },
                request: { path: 'Men', childCategories: { 'Men /// Shoes': { url: 'https://shop.test/men/shoes.html' } } },
            });

            const [item] = buildCategoriesConfig().transformItems([{ value: 'Men /// Shoes' }]);

            expect(item.categoryUrl).toBe('https://shop.test/men/shoes.html');
        });

        test('transformItems uses an empty url when category navigation is disabled', () => {
            setConfig({ isCategoryPage: true, request: { path: 'Men' } });

            expect(buildCategoriesConfig().transformItems([{ value: 'Men' }])[0].categoryUrl).toBe('');
        });

        test('the panel is hidden when there are no items and is labelled after the facet', () => {
            const config = buildCategoriesConfig({ attribute: 'categories', label: 'Category', wrapper: document.body });

            expect(config.panelOptions.hidden({ items: [] })).toBe(true);
            expect(config.panelOptions.hidden({ items: [{}] })).toBe(false);
            expect(config.panelOptions.templates.header).toBe('<div class="name">Category</div>');
        });
    });

    describe('refinements', () => {
        test('getCurrentRefinementsAttributes maps the facets to refinement attributes', () => {
            setConfig({
                facets: [
                    { attribute: 'color', label: 'Colour' },
                    { attribute: 'categories' },
                    { attribute: 'price' },
                ],
            });

            expect(component.getCurrentRefinementsAttributes()).toEqual([
                { name: 'color', label: 'Colour' },
                { name: 'categories.level0', label: 'categories' },
                { name: 'price.USD.default', label: 'price' },
            ]);
        });

        test('configureRefinements adds the current and clear refinements widgets', () => {
            setConfig({ facets: [{ attribute: 'color' }] });

            const configuration = component.configureRefinements({});

            expect(configuration.currentRefinements.container).toBe('#current-refinements');
            expect(configuration.clearRefinements.container).toBe('#clear-refinements');
        });

        test('current refinements include every attribute outside of category pages', () => {
            const attributes = [{ name: 'color', label: 'Colour' }, { name: 'categories.level0', label: 'Cat' }];

            const widget = component.getCurrentRefinementsWidget(attributes);

            expect(widget.includedAttributes).toEqual(['color', 'categories.level0']);
        });

        test('current refinements leave a hole for the categories attribute on a category page', () => {
            setConfig({ isCategoryPage: true });
            const attributes = [{ name: 'color', label: 'Colour' }, { name: 'categories.level0', label: 'Cat' }];

            const widget = component.getCurrentRefinementsWidget(attributes);

            // CHARACTERIZATION: encodes current behavior, needs confirmation
            // map() returns undefined (not a filtered list) for the excluded categories attribute
            expect(widget.includedAttributes).toEqual(['color', undefined]);
        });

        test('transformItems relabels refinements and keeps only the last hierarchical level', () => {
            const attributes = [{ name: 'categories.level0', label: 'Category' }];
            const items = [{
                attribute: 'categories.level0',
                refinements: [{ type: 'hierarchical', label: 'Men /// Shoes', value: 'Men /// Shoes' }],
            }];

            const [item] = component.getCurrentRefinementsWidget(attributes).transformItems(items);

            expect(item.label).toBe('Category');
            expect(item.refinements[0].label).toBe('Shoes');
        });

        test('transformItems does not expose the category root on a category page', () => {
            setConfig({ isCategoryPage: true, request: { path: 'Men' } });
            const attributes = [{ name: 'categories.level0', label: 'Category' }];
            const items = [{ attribute: 'categories.level0', refinements: [{ type: 'hierarchical', label: 'Men', value: 'Men' }] }];

            expect(component.getCurrentRefinementsWidget(attributes).transformItems(items)).toEqual([]);
        });

        test('transformItems returns unknown attributes untouched', () => {
            const items = [{ attribute: 'other', refinements: [] }];

            expect(component.getCurrentRefinementsWidget([]).transformItems(items)).toEqual(items);
        });

        test('clear refinements exclude the categories attribute on a category page', () => {
            setConfig({ isCategoryPage: true });
            const attributes = [{ name: 'color', label: 'Colour' }, { name: 'categories.level0', label: 'Cat' }];

            expect(component.getClearRefinementsWidget(attributes).includedAttributes).toEqual(['color', undefined]);
        });

        test('clear refinements relabel the items', () => {
            const attributes = [{ name: 'color', label: 'Colour' }];

            const [item] = component.getClearRefinementsWidget(attributes).transformItems([{ attribute: 'color' }]);

            expect(item.label).toBe('Colour');
        });
    });

    describe('custom widgets', () => {
        test('always includes the initialize results widget', () => {
            expect(component.getCustomWidgets()).toHaveLength(1);
        });

        test('adds the suggestions widget when enabled for the no results page', () => {
            setConfig({ showSuggestionsOnNoResultsPage: true });

            expect(component.getCustomWidgets()).toHaveLength(2);
        });

        test('adds the redirect widget when instant redirects are enabled', () => {
            setConfig({ instant: { redirects: { enabled: true } } });

            const widgets = component.getCustomWidgets();

            expect(widgets).toHaveLength(2);
            expect(widgets[1]).toHaveProperty('render');
        });

        describe('initialize results widget', () => {
            const searchParameters = () => ({ setQuery: vi.fn((query) => ({ query })) });
            const helper = () => ({
                state: { page: 4 },
                toggleRefine: vi.fn(),
                addNumericRefinement: vi.fn(),
                setPage: vi.fn(),
            });

            test('sets the request query when the url has no hash', () => {
                setConfig({ request: { query: 'tom &amp; jerry' } });

                const result = component.getInitializeResultsWidget().getWidgetSearchParameters(searchParameters());

                expect(result).toEqual({ query: 'tom & jerry' });
            });

            test('leaves the search parameters alone when the url has a hash', () => {
                setConfig({ request: { query: 'shoes' } });
                window.location.hash = '#q=other';
                const parameters = searchParameters();

                expect(component.getInitializeResultsWidget().getWidgetSearchParameters(parameters)).toBe(parameters);
            });

            test('init restricts search results to catalog visibility on a search page and keeps the page', () => {
                const data = { helper: helper() };

                component.getInitializeResultsWidget().init(data);

                expect(data.helper.addNumericRefinement).toHaveBeenCalledWith('visibility_search', '=', 1);
                expect(data.helper.toggleRefine).not.toHaveBeenCalled();
                expect(data.helper.setPage).toHaveBeenCalledWith(4);
            });

            test('init applies the request refinement and catalog visibility on a category page', () => {
                setConfig({ isCategoryPage: true, request: { refinementKey: 'color', refinementValue: 'red' } });
                const data = { helper: helper() };

                component.getInitializeResultsWidget().init(data);

                expect(data.helper.toggleRefine).toHaveBeenCalledWith('color', 'red');
                expect(data.helper.addNumericRefinement).toHaveBeenCalledWith('visibility_catalog', '=', 1);
            });
        });

        describe('suggestions widget', () => {
            beforeEach(() => {
                setConfig({ popularQueries: ['shoes', 'boots', 'socks'] });
            });

            test('init builds links for at most the requested number of popular queries', () => {
                const widget = component.getSuggestionsWidget(2);

                widget.init();

                expect(widget.suggestions).toEqual([
                    '<a href="https://shop.test/catalogsearch/result/?q=shoes">shoes</a>',
                    '<a href="https://shop.test/catalogsearch/result/?q=boots">boots</a>',
                ]);
            });

            test('render shows the suggestions when there are no hits', () => {
                document.body.innerHTML = '<div id="instant-empty-results-container"></div>';
                const widget = component.getSuggestionsWidget(1);
                widget.init();

                widget.render({ results: { hits: [], query: '<x>' } });

                const html = document.querySelector('#instant-empty-results-container').innerHTML;
                expect(html).toContain('No products for "&lt;x&gt;"');
                expect(html).toContain('shoes');
            });

            test('render clears the container when there are hits', () => {
                document.body.innerHTML = '<div id="instant-empty-results-container">old</div>';

                component.getSuggestionsWidget(1).render({ results: { hits: [{}], query: 'shoes' } });

                expect(document.querySelector('#instant-empty-results-container').innerHTML).toBe('');
            });
        });

        describe('redirect widget', () => {
            test.each([
                ['page load before any interaction', { onPageLoad: true }, false, true],
                ['page load after an interaction', { onPageLoad: true }, true, false],
                ['search as you type after an interaction', { onSearchAsYouType: true }, true, true],
                ['search as you type before any interaction', { onSearchAsYouType: true }, false, false],
            ])('isAbleToRedirect for %s', (_label, redirects, hasInteracted, expected) => {
                setConfig({ instant: { redirects } });
                component.hasInteracted = hasInteracted;

                expect(component.isAbleToRedirect()).toBe(expected);
            });

            test('getSelectableRedirect opens in a new window when configured', () => {
                setConfig({ instant: { redirects: { openInNewWindow: true } } });
                const results = { query: 'shoes', renderingContent: { redirect: { url: 'https://shop.test/shoes' } } };

                const html = component.getSelectableRedirect(results);

                expect(html).toContain('href="https://shop.test/shoes"');
                expect(html).toContain('target="_blank"');
                expect(html).toContain('Go to "shoes"');
            });

            test('render shows the selectable redirect without navigating when redirects are not allowed', () => {
                setConfig({ instant: { redirects: { enabled: true, showSelectableRedirect: true } } });
                document.body.innerHTML = '<div id="instant-redirect-container"></div>';
                const results = { query: 'shoes', renderingContent: { redirect: { url: 'https://shop.test/shoes' } } };

                component.getRedirectWidget().render({ results });

                expect(document.querySelector('#instant-redirect-container').innerHTML).toContain('instant-redirect');
            });

            test('render empties the container when there is no redirect', () => {
                document.body.innerHTML = '<div id="instant-redirect-container">old</div>';

                component.getRedirectWidget().render({ results: { renderingContent: {} } });

                expect(document.querySelector('#instant-redirect-container').innerHTML).toBe('');
            });
        });
    });

    describe('widget initialization', () => {
        const search = () => ({ addWidgets: vi.fn(), addWidget: vi.fn() });

        test('addWidget adds custom widgets as is', () => {
            const instance = search();

            component.addWidget(instance, 'custom', { custom: true });

            expect(instance.addWidgets).toHaveBeenCalledWith([{ custom: true }]);
        });

        test('addWidget instantiates the matching InstantSearch widget', () => {
            const instance = search();

            component.addWidget(instance, 'hits', { container: '#c' });

            expect(lib.widgets.hits).toHaveBeenCalledWith({ container: '#c' });
            expect(instance.addWidgets).toHaveBeenCalledWith([{ widget: 'hits', config: { container: '#c' } }]);
        });

        test('addWidget defers eligible facet widgets when dynamic facets are enabled', () => {
            setConfig({ instant: { isDynamicFacetsEnabled: true } });
            const instance = search();

            component.addWidget(instance, 'refinementList', { attribute: 'color' });

            expect(instance.addWidgets).not.toHaveBeenCalled();
            expect(component.dynamicWidgets).toEqual([{ attribute: 'color', type: 'refinementList' }]);
        });

        test('addWidget still adds non facet widgets directly when dynamic facets are enabled', () => {
            setConfig({ instant: { isDynamicFacetsEnabled: true } });
            const instance = search();

            component.addWidget(instance, 'hits', {});

            expect(instance.addWidgets).toHaveBeenCalled();
            expect(component.dynamicWidgets).toEqual([]);
        });

        test.each([
            ['refinementList', true],
            ['hierarchicalMenu', true],
            ['rangeSlider', true],
            ['hits', false],
            ['pagination', false],
        ])('isDynamicFacetsEligible(%s) is %s', (type, expected) => {
            expect(component.isDynamicFacetsEligible(type)).toBe(expected);
        });

        test('getConfiguredWidget panelizes the widget and strips the panel options from its config', () => {
            const widget = vi.fn((config) => ({ widget: true, config }));

            const configured = component.getConfiguredWidget(widget, { attribute: 'color', panelOptions: { hidden: true } });

            expect(lib.widgets.panel).toHaveBeenCalledWith({ hidden: true });
            expect(configured.config).toEqual({ attribute: 'color' });
        });

        test('getConfiguredWidget does not panelize widgets without panel options', () => {
            const widget = vi.fn(() => 'plain');

            expect(component.getConfiguredWidget(widget, { attribute: 'color' })).toBe('plain');
            expect(lib.widgets.panel).not.toHaveBeenCalled();
        });

        test('initializeDynamicWidgets wraps the deferred widgets in a dynamicWidgets widget', () => {
            component.dynamicWidgets = [{ attribute: 'color', type: 'refinementList' }];
            const instance = search();

            component.initializeDynamicWidgets(instance);

            const { container, widgets } = lib.widgets.dynamicWidgets.mock.calls[0][0];
            expect(container).toBe('#instant-search-facets-container');
            expect(widgets[0]('#facet-container')).toEqual({
                widget: 'refinementList',
                config: { attribute: 'color', container: '#facet-container' },
            });
            expect(instance.addWidget).toHaveBeenCalled();
        });

        test('initializeWidgets lets the beforeWidgetInitialization hook alter the configuration', () => {
            const instance = search();
            common.registerHook('beforeWidgetInitialization', (configuration) => ({ ...configuration, hits: { container: '#hooked' } }));

            component.initializeWidgets(instance, { hits: { container: '#original' } });

            expect(lib.widgets.hits).toHaveBeenCalledWith({ container: '#hooked' });
        });

        test('initializeWidgets adds every widget of an array configuration', () => {
            const instance = search();

            component.initializeWidgets(instance, { refinementList: [{ attribute: 'a' }, { attribute: 'b' }] });

            expect(lib.widgets.refinementList).toHaveBeenCalledTimes(2);
        });

        test('initializeWidgets initializes the dynamic widgets once some have been deferred', () => {
            setConfig({ instant: { isDynamicFacetsEnabled: true } });
            const instance = search();

            component.initializeWidgets(instance, { refinementList: [{ attribute: 'a' }] });

            expect(lib.widgets.dynamicWidgets).toHaveBeenCalledTimes(1);
        });
    });

    describe('getAllWidgetConfiguration', () => {
        beforeEach(() => {
            vi.spyOn(component, 'getTemplateContentsFromDOM').mockReturnValue('<template/>');
            document.body.innerHTML = '<div id="instant-search-facets-container"></div>';
        });

        test('builds the base set of widgets', () => {
            const configuration = component.getAllWidgetConfiguration({ helper: {} }, { process: vi.fn() });

            expect(Object.keys(configuration)).toEqual(expect.arrayContaining([
                'configure', 'custom', 'stats', 'sortBy', 'queryRuleCustomData',
                'hits', 'pagination', 'currentRefinements', 'clearRefinements',
            ]));
            expect(configuration).not.toHaveProperty('searchBox');
            expect(configuration).not.toHaveProperty('analytics');
        });

        test('adds the search box and analytics widgets only when enabled', () => {
            setConfig({ instant: { isSearchBoxEnabled: true }, analytics: { enabled: true } });

            const configuration = component.getAllWidgetConfiguration({ helper: {} }, { process: vi.fn() });

            expect(configuration).toHaveProperty('searchBox');
            expect(configuration).toHaveProperty('analytics');
        });
    });

    describe('startInstantSearch', () => {
        test('runs the hooks around the start and flags the component as started', () => {
            const calls = [];
            const instance = { start: vi.fn(() => calls.push('start')) };
            common.registerHook('beforeInstantsearchStart', (search) => { calls.push('before'); return search; });
            common.registerHook('afterInstantsearchStart', (search) => { calls.push('after'); return search; });

            component.startInstantSearch(instance);

            expect(calls).toEqual(['before', 'start', 'after']);
            expect(component.isStarted).toBe(true);
        });

        test('does nothing once started', () => {
            const instance = { start: vi.fn() };

            component.startInstantSearch(instance);
            component.startInstantSearch(instance);

            expect(instance.start).toHaveBeenCalledTimes(1);
        });
    });

    describe('add to cart', () => {
        test('handleAddToCart writes the encoded redirect url into the submitted form', () => {
            setConfig({ request: { url: 'https://shop.test/catalogsearch/result/' } });
            document.body.innerHTML = `
                <form data-role="tocart-form"><input name="uenc" value=""></form>`;
            const search = { on: vi.fn((_event, callback) => callback()) };

            component.handleAddToCart(search);
            document.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));

            const value = document.querySelector('input[name="uenc"]').value;
            expect(search.on).toHaveBeenCalledWith('render', expect.any(Function));
            expect(value).not.toBe('');
        });
    });

    describe('mobile refinements toggle', () => {
        test('toggles the facets container and the label', () => {
            document.body.innerHTML = `
                <button id="refine-toggle">+ Refine</button>
                <div id="instant-search-facets-container" class="hidden-sm hidden-xs"></div>`;

            component.addMobileRefinementsToggle();
            document.getElementById('refine-toggle').click();

            expect(document.getElementById('refine-toggle').textContent).toBe('- Refine');
            expect(document.getElementById('instant-search-facets-container').classList.contains('hidden-sm')).toBe(false);

            document.getElementById('refine-toggle').click();

            expect(document.getElementById('refine-toggle').textContent).toBe('+ Refine');
        });
    });

    describe('analytics widget (deprecated)', () => {
        test('forwards the configured analytics options', () => {
            setConfig({ analytics: { enabled: true, delay: 100, triggerOnUiInteraction: 1, pushInitialSearch: 0 } });

            expect(component.getAnalyticsWidget()).toMatchObject({
                delay: 100, triggerOnUIInteraction: 1, pushInitialSearch: 0,
            });
        });

        test('pushFunction sends a page view through Universal Analytics when available', () => {
            window.ga = vi.fn();

            component.getAnalyticsWidget().pushFunction('q=shoes', { query: 'shoes' }, { nbHits: 5 });

            expect(window.ga).toHaveBeenCalledWith('set', 'page', '/catalogsearch/result/?q=shoes&q=shoes&numberOfHits=5');
            expect(window.ga).toHaveBeenCalledWith('send', 'pageView');
            delete window.ga;
        });

        test('pushFunction does nothing without Universal Analytics', () => {
            expect(() => component.getAnalyticsWidget().pushFunction('', { query: '' }, { nbHits: 0 })).not.toThrow();
        });
    });
});
