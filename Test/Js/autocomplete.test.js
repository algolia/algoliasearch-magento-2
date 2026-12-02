import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import $ from 'jquery';
import { loadModule } from './support/load-module.js';
import { setConfig } from './support/algolia-config.js';

describe('autocomplete', () => {
    let component;
    let common;
    let searchClient;
    let liteClient;
    let autocompleteLib;
    let querySuggestionsPlugin;
    let redirectUrlPlugin;
    let templates;
    let insights;

    // Tagged template stand-in for Autocomplete's `html`
    const html = (strings, ...values) => strings.reduce((out, chunk, i) => out + chunk + (values[i] ?? ''), '');

    const templateModule = () => ({
        getNoResultHtml: vi.fn(() => 'no-result'),
        getHeaderHtml: vi.fn(() => 'header'),
        getItemHtml: vi.fn(() => 'item'),
        getFooterHtml: vi.fn(() => 'footer'),
    });

    const loadComponent = async () => {
        searchClient = { addAlgoliaAgent: vi.fn(), search: vi.fn() };
        liteClient = vi.fn(() => searchClient);
        autocompleteLib = {
            autocomplete: vi.fn(() => ({ instance: true })),
            getAlgoliaResults: vi.fn((request) => ({ request })),
        };
        querySuggestionsPlugin = { createQuerySuggestionsPlugin: vi.fn((options) => ({ plugin: 'suggestions', options })) };
        redirectUrlPlugin = { createRedirectUrlPlugin: vi.fn((params) => ({ plugin: 'redirect', params })) };
        templates = {
            products: templateModule(),
            categories: templateModule(),
            pages: templateModule(),
            suggestions: templateModule(),
            additional: templateModule(),
        };
        insights = {
            initializeAnalytics: vi.fn(),
            buildEventData: vi.fn(() => ({ event: true })),
            trackClick: vi.fn(),
        };
        common = await loadModule('internals/common', { algoliaInstantSearchLib: { routers: { history: (o) => o } } });

        component = await loadModule('autocomplete', {
            algoliaSearchLib: { liteClient },
            algoliaAutocompleteLib: autocompleteLib,
            algoliaQuerySuggestionsPluginLib: querySuggestionsPlugin,
            algoliaRedirectUrlPluginLib: redirectUrlPlugin,
            algoliaCommon: common,
            algoliaAutocompleteProductsHtml: templates.products,
            algoliaAutocompleteCategoriesHtml: templates.categories,
            algoliaAutocompletePagesHtml: templates.pages,
            algoliaAutocompleteSuggestionsHtml: templates.suggestions,
            algoliaAutocompleteAdditionalHtml: templates.additional,
            algoliaInsights: insights,
            algoliaHooks: {},
        });
    };

    // Module level constants (debounce delay, min chars) are read when the module is evaluated
    const loadWithConfig = async (overrides = {}) => {
        setConfig(overrides);
        await loadComponent();
    };

    beforeEach(async () => {
        document.body.innerHTML = '';
        await loadWithConfig();
    });

    afterEach(() => {
        vi.useRealTimers();
        $(document).off('click');
    });

    describe('build', () => {
        test('does nothing when autocomplete is disabled', async () => {
            await loadWithConfig({ autocomplete: { enabled: false } });

            component.buildAutocomplete();

            expect(autocompleteLib.autocomplete).not.toHaveBeenCalled();
            expect(liteClient).not.toHaveBeenCalled();
        });

        test('starts autocomplete on the configured selector with the built sources and plugins', () => {
            setConfig({ autocomplete: { nbOfProductsSuggestions: 4, areSuggestionsEnabled: true } });

            component.buildAutocomplete();

            const options = autocompleteLib.autocomplete.mock.calls[0][0];
            expect(options.container).toBe('#search');
            expect(options.plugins).toHaveLength(1);
            expect(options.navigator).toBe(component.navigator);
        });

        test('initialize builds autocomplete', () => {
            component.initialize({}, document.body);

            expect(autocompleteLib.autocomplete).toHaveBeenCalledTimes(1);
        });

        test('startAutocomplete returns the instance after the afterAutocompleteStart hook', () => {
            common.registerHook('afterAutocompleteStart', (instance) => ({ ...instance, hooked: true }));

            expect(component.startAutocomplete({ container: '#search' })).toEqual({ instance: true, hooked: true });
        });
    });

    describe('search client', () => {
        test('is created with the application credentials and tagged with the extension agent', () => {
            const client = component.getSearchClient();

            expect(liteClient).toHaveBeenCalledWith('APP_ID', 'SEARCH_KEY');
            expect(client.addAlgoliaAgent).toHaveBeenCalledWith('Magento2 integration (3.20.0)');
        });
    });

    describe('search results navigation', () => {
        test('getSearchResultsUrl encodes the query', () => {
            expect(component.getSearchResultsUrl('tom & jerry')).toBe('https://shop.test/catalogsearch/result/?q=tom%20%26%20jerry');
        });

        test('handleAutocompleteSubmit navigates to the search results page', () => {
            const navigate = vi.spyOn(component.navigator, 'navigate').mockImplementation(() => {});

            component.handleAutocompleteSubmit({ state: { query: 'shoes' } });

            expect(navigate).toHaveBeenCalledWith({ itemUrl: 'https://shop.test/catalogsearch/result/?q=shoes' });
        });

        test.each([
            ['the query is empty', '', false],
            ['a redirect is pending', 'shoes', true],
        ])('handleAutocompleteSubmit does not navigate when %s', (_label, query, hasRedirect) => {
            const navigate = vi.spyOn(component.navigator, 'navigate').mockImplementation(() => {});
            component.state.hasRedirect = hasRedirect;

            component.handleAutocompleteSubmit({ state: { query } });

            expect(navigate).not.toHaveBeenCalled();
        });

        test('getNavigatorUrl only returns the url when the navigator is enabled', () => {
            expect(component.getNavigatorUrl('https://shop.test/p')).toBe('https://shop.test/p');

            setConfig({ autocomplete: { isNavigatorEnabled: false } });
            expect(component.getNavigatorUrl('https://shop.test/p')).toBeUndefined();
        });

        test.each([
            ['a click', () => new MouseEvent('click'), true],
            ['a form submit', () => new SubmitEvent('submit'), false],
            ['a key press', () => new KeyboardEvent('keydown'), false],
        ])('canRedirectToNewWindow for %s when configured is %s', (_label, createEvent, expected) => {
            setConfig({ autocomplete: { redirects: { openInNewWindow: true } } });

            expect(component.canRedirectToNewWindow(createEvent())).toBe(expected);
        });

        test('canRedirectToNewWindow is false when not configured', () => {
            expect(component.canRedirectToNewWindow(new MouseEvent('click'))).toBe(false);
        });
    });

    describe('buildAutocompleteOptions', () => {
        const build = (sources = [], plugins = []) => component.buildAutocompleteOptions(searchClient, sources, plugins);

        test('applies the base options', () => {
            const options = build([], ['plugin']);

            expect(options).toMatchObject({
                container: '#search',
                placeholder: 'Search…',
                detachedMediaQuery: 'none',
                plugins: ['plugin'],
                navigator: component.navigator,
            });
        });

        test.each([
            ['a desktop device', false],
            ['a mobile device', true],
        ])('debug mode follows the device (%s), not the configured debug flag', (_label, isMobile) => {
            setConfig({ autocomplete: { isDebugEnabled: false } });
            vi.spyOn(common, 'isMobile').mockReturnValue(isMobile);

            // CHARACTERIZATION: encodes current behavior, needs confirmation
            // `debug` is defined twice in the options literal: the second one (isMobile()) silently wins,
            // so algoliaConfig.autocomplete.isDebugEnabled never has any effect
            expect(build().debug).toBe(isMobile);
        });

        test('the configured debug flag is overridden by the device detection', () => {
            setConfig({ autocomplete: { isDebugEnabled: true } });
            vi.spyOn(common, 'isMobile').mockReturnValue(false);

            expect(build().debug).toBe(false);
        });

        test('lets the beforeAutocompleteOptions hook provide initial options', () => {
            common.registerHook('beforeAutocompleteOptions', (options) => ({ ...options, openOnFocus: true }));

            expect(build().openOnFocus).toBe(true);
        });

        test('lets the afterAutocompleteOptions hook have the last word', () => {
            common.registerHook('afterAutocompleteOptions', (options) => ({ ...options, placeholder: 'Hooked' }));

            expect(build().placeholder).toBe('Hooked');
        });

        test('shouldPanelOpen requires the minimum number of characters', () => {
            const { shouldPanelOpen } = build();

            expect(shouldPanelOpen({ state: { query: 'ab' } })).toBe(false);
            expect(shouldPanelOpen({ state: { query: 'abc' } })).toBe(true);
        });

        test('onSubmit delegates to handleAutocompleteSubmit', () => {
            const spy = vi.spyOn(component, 'handleAutocompleteSubmit').mockImplementation(() => {});
            const params = { state: { query: 'x' } };

            build().onSubmit(params);

            expect(spy).toHaveBeenCalledWith(params);
        });

        test('onStateChange delegates to handleAutocompleteStateChange', () => {
            const spy = vi.spyOn(component, 'handleAutocompleteStateChange').mockImplementation(() => {});

            build().onStateChange({ state: { isOpen: true } });

            expect(spy).toHaveBeenCalledWith({ isOpen: true });
        });

        test('getSources returns nothing for queries below the minimum length', () => {
            expect(build().getSources({ query: 'ab' })).toEqual([]);
        });

        test('getSources resolves the transformed sources once the debounce delay has passed', async () => {
            const sources = [{ sourceId: 'products', indexName: 'idx', options: {} }];

            const resolved = await build(sources).getSources({ query: 'shoes' });

            expect(resolved.map((source) => source.sourceId)).toEqual(['products']);
        });

        test('render delegates to renderAutocomplete', () => {
            const spy = vi.spyOn(component, 'renderAutocomplete').mockImplementation(() => {});
            const params = { sections: [], render: vi.fn(), html };

            build().render(params, document.body);

            expect(spy).toHaveBeenCalledWith(params, document.body);
        });
    });

    describe('renderAutocomplete', () => {
        const renderedClasses = (sections) => {
            const render = vi.fn();
            component.renderAutocomplete({ sections, render, html }, document.body);
            return render.mock.calls[0][0].match(/class="([^"]*)"/)[1].split(' ');
        };

        test('uses the scrollable panel layout', () => {
            expect(renderedClasses(['a'])).toEqual(['aa-PanelLayout', 'aa-Panel--scrollable']);
        });

        test('switches to the grid layout with several sections', () => {
            expect(renderedClasses(['a', 'b'])).toContain('with-grid');
        });

        test('flags the redirect display modes', () => {
            setConfig({ autocomplete: { redirects: { showHitsWithRedirect: true, showSelectableRedirect: true } } });

            expect(renderedClasses(['a'])).toEqual(expect.arrayContaining(['show-hits-with-redirect', 'show-selectable-redirect']));
        });
    });

    describe('transformSources', () => {
        test('drops the sources without an id and reports them', () => {
            const error = vi.spyOn(console, 'error').mockImplementation(() => {});

            const sources = component.transformSources(searchClient, [{ indexName: 'idx' }, { sourceId: 'ok', indexName: 'idx' }]);

            expect(sources.map((source) => source.sourceId)).toEqual(['ok']);
            expect(error).toHaveBeenCalledWith(expect.stringContaining('sourceId is required'));
        });

        test('getItems queries the source index with the typed query', () => {
            const [source] = component.transformSources(searchClient, [
                { sourceId: 'products', indexName: 'idx_products', options: { hitsPerPage: 3 } },
            ]);

            source.getItems({ query: 'shoes' });

            expect(autocompleteLib.getAlgoliaResults).toHaveBeenCalledWith({
                searchClient,
                queries: [{ indexName: 'idx_products', params: { hitsPerPage: 3, query: 'shoes' } }],
            });
        });

        test('getItems only passes transformResponse when the source defines one', () => {
            const transformResponse = vi.fn();
            const [source] = component.transformSources(searchClient, [{ sourceId: 'p', indexName: 'i', transformResponse }]);

            source.getItems({ query: 'x' });

            expect(autocompleteLib.getAlgoliaResults.mock.calls[0][0].transformResponse).toBe(transformResponse);
        });

        test('provides fallback templates that custom templates override', () => {
            const error = vi.spyOn(console, 'error').mockImplementation(() => {});
            const [source] = component.transformSources(searchClient, [
                { sourceId: 'custom', indexName: 'i', templates: { header: () => 'My header' } },
            ]);

            expect(source.templates.header()).toBe('My header');
            expect(source.templates.noResults()).toBe('No results');
            expect(source.templates.item({ item: {} })).toBe('[ITEM TEMPLATE MISSING]');
            expect(error).toHaveBeenCalledWith(expect.stringContaining('No template defined for source "custom"'));
        });

        test('only keeps getItemUrl when the source defines one', () => {
            const getItemUrl = vi.fn();
            const [withUrl, withoutUrl] = component.transformSources(searchClient, [
                { sourceId: 'a', indexName: 'i', getItemUrl },
                { sourceId: 'b', indexName: 'i' },
            ]);

            expect(withUrl.getItemUrl).toBe(getItemUrl);
            expect(withoutUrl).not.toHaveProperty('getItemUrl');
        });
    });

    describe('buildAutocompleteSources', () => {
        const sourceIds = () => component.buildAutocompleteSources(searchClient).map((source) => source.sourceId);

        test('has no source without any section', () => {
            expect(sourceIds()).toEqual([]);
        });

        test('puts products first, then categories, then the configured sections', () => {
            setConfig({
                autocomplete: {
                    nbOfProductsSuggestions: 4,
                    nbOfCategoriesSuggestions: 2,
                    sections: [{ name: 'pages', hitsPerPage: 3 }],
                },
            });

            expect(sourceIds()).toEqual(['products', 'categories', 'pages']);
        });

        test('sizes the products and categories sections from their configuration', () => {
            setConfig({ autocomplete: { nbOfProductsSuggestions: 4, nbOfCategoriesSuggestions: 2 } });

            const [products, categories] = component.buildAutocompleteSources(searchClient);

            expect(products.options.hitsPerPage).toBe(4);
            expect(categories.options.hitsPerPage).toBe(2);
        });

        test('lets the afterAutocompleteSources hook alter the sources', () => {
            setConfig({ autocomplete: { sections: [{ name: 'pages' }] } });
            common.registerHook('afterAutocompleteSources', (sources, client) => [...sources, { sourceId: 'hooked', client }]);

            const sources = component.buildAutocompleteSources(searchClient);

            expect(sources.map((source) => source.sourceId)).toEqual(['pages', 'hooked']);
            expect(sources[1].client).toBe(searchClient);
        });
    });

    describe('buildAutocompleteSource', () => {
        test('uses the section name for the id and the matching index', () => {
            const source = component.buildAutocompleteSource({ name: 'pages' }, searchClient);

            expect(source.sourceId).toBe('pages');
            expect(source.indexName).toBe('magento2_default_pages');
        });

        test('defaults to a small number of hits and enables click analytics', () => {
            const { options } = component.buildAutocompleteSource({ name: 'pages' }, searchClient);

            expect(options).toEqual({ hitsPerPage: 2, analyticsTags: 'autocomplete', clickAnalytics: true, distinct: true });
        });

        test('treats unknown sections as additional sections with their own index', () => {
            const source = component.buildAutocompleteSource({ name: 'brand' }, searchClient);

            expect(source.indexName).toBe('magento2_default_section_brand');
            source.templates.item({ item: {}, components: {}, html });
            expect(templates.additional.getItemHtml).toHaveBeenCalledWith(expect.objectContaining({ section: { name: 'brand' } }));
        });

        test('default getItemUrl follows the navigator setting', () => {
            const { getItemUrl } = component.buildAutocompleteSource({ name: 'pages' }, searchClient);

            expect(getItemUrl({ item: { url: 'https://shop.test/about' } })).toBe('https://shop.test/about');
        });

        test('default transformResponse adds the query and the 1 based position to every hit', () => {
            const { transformResponse } = component.buildAutocompleteSource({ name: 'pages' }, searchClient);

            expect(transformResponse({ results: [{ query: 'about' }], hits: [[{ id: 'a' }, { id: 'b' }]] })).toEqual([[
                { id: 'a', query: 'about', position: 1 },
                { id: 'b', query: 'about', position: 2 },
            ]]);
        });

        test('categories only include menu categories unless configured otherwise', () => {
            expect(component.buildAutocompleteSource({ name: 'categories' }, searchClient).options.numericFilters)
                .toBe('include_in_menu=1');

            setConfig({ showCatsNotIncludedInNavigation: true });
            expect(component.buildAutocompleteSource({ name: 'categories' }, searchClient).options)
                .not.toHaveProperty('numericFilters');
        });

        test.each([
            ['pages', 'pages'],
            ['categories', 'categories'],
        ])('the %s source renders through its template module', (name, key) => {
            const section = { name };
            const { templates: sourceTemplates } = component.buildAutocompleteSource(section, searchClient);

            sourceTemplates.noResults({ html });
            sourceTemplates.header({ html, items: [] });
            sourceTemplates.item({ item: { a: 1 }, components: {}, html });
            sourceTemplates.footer({ html, items: [] });

            expect(templates[key].getNoResultHtml).toHaveBeenCalledWith({ html });
            expect(templates[key].getHeaderHtml).toHaveBeenCalledWith({ section, html, items: [] });
            expect(templates[key].getItemHtml).toHaveBeenCalledWith({ item: { a: 1 }, components: {}, html });
            expect(templates[key].getFooterHtml).toHaveBeenCalledWith({ section, html, items: [] });
        });
    });

    describe('products source', () => {
        const productsSource = () => component.buildAutocompleteSource({ name: 'products', hitsPerPage: 5 }, searchClient);

        test('restricts the search to visible products with facets and rule contexts', () => {
            expect(productsSource().options).toMatchObject({
                hitsPerPage: 5,
                facets: ['categories.level0'],
                numericFilters: 'visibility_search=1',
                ruleContexts: ['magento_filters', ''],
            });
        });

        test('lets the product source option hooks alter the options', () => {
            common.registerHook('afterAutocompleteProductSourceOptions', (options) => ({ ...options, distinct: false }));

            expect(productsSource().options.distinct).toBe(false);
        });

        test('warns about the deprecated beforeAutocompleteProductSourceOptions hook', () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

            common.registerHook('beforeAutocompleteProductSourceOptions', (options) => options);

            expect(warn).toHaveBeenCalled();
        });

        describe('transformResponse', () => {
            const transform = (resDetail) => productsSource().transformResponse({
                results: [{ nbHits: 12, query: 'shoes', facets: { 'categories.level0': { Men: 8 } }, ...resDetail }],
                hits: [[{ objectID: '1' }]],
            });

            test('enriches the hits with the result details', () => {
                expect(transform()).toEqual([[{
                    objectID: '1', nbHits: 12, query: 'shoes', position: 1, allCategories: { Men: 8 },
                }]]);
            });

            test.each([
                ['a redirect', { renderingContent: { redirect: { url: 'https://shop.test/x' } } }, true],
                ['no redirect', {}, false],
            ])('flags the pending redirect state with %s', (_label, resDetail, expected) => {
                component.state.hasRedirect = !expected;

                transform(resDetail);

                expect(component.state.hasRedirect).toBe(expected);
            });
        });

        describe('footer', () => {
            const footerArgs = () => templates.products.getFooterHtml.mock.calls[0][0];
            const renderFooter = (items) => productsSource().templates.footer({ html, items });

            test('only reports the number of hits without items', () => {
                renderFooter([]);

                expect(footerArgs()).toEqual({ html, nbHits: 0 });
            });

            test('links to the search results page with the query', () => {
                setConfig({ facets: [] });

                renderFooter([{ query: 'tom & jerry', nbHits: 7 }]);

                expect(footerArgs()).toMatchObject({
                    allDepartmentsUrl: 'https://shop.test/catalogsearch/result/?q=tom%20%26%20jerry',
                    nbHits: 7,
                });
                expect(footerArgs()).not.toHaveProperty('allCategories');
            });

            test('lists the two most represented categories when categories are a facet', () => {
                setConfig({ facets: [{ attribute: 'categories' }] });

                renderFooter([{
                    query: 'shoes',
                    nbHits: 20,
                    allCategories: { Kids: 1, Men: 9, Women: 5 },
                }]);

                const { allCategories } = footerArgs();
                expect(allCategories.map((category) => category.name)).toEqual(['Men', 'Women']);
                expect(allCategories[0]).toEqual({
                    name: 'Men',
                    value: 9,
                    url: 'https://shop.test/catalogsearch/result/?q=shoes&categories=Men',
                });
            });

            test('has no categories when the results carry none', () => {
                setConfig({ facets: [{ attribute: 'categories' }] });

                renderFooter([{ query: 'shoes', nbHits: 1 }]);

                expect(footerArgs().allCategories).toEqual([]);
            });
        });

        test('item template transforms the hit before rendering it', () => {
            productsSource().templates.item({
                item: { objectID: '9', url: 'https://shop.test/p', categories: ['A', 'B'], _highlightResult: {} },
                components: {},
                html,
            });

            const { item } = templates.products.getItemHtml.mock.calls[0][0];
            expect(item.categories).toBe('A, B');
            expect(item.addToCart.action).toContain('/product/9/');
        });
    });

    describe('transformAutocompleteHit', () => {
        const hit = (overrides = {}) => ({
            objectID: '42',
            url: 'https://shop.test/p.html',
            _highlightResult: {},
            ...overrides,
        });

        test('joins the categories', () => {
            expect(component.transformAutocompleteHit(hit({ categories: ['Men', 'Shoes'] }), '.USD.default').categories)
                .toBe('Men, Shoes');
        });

        test('keeps only the highlighted colors, joined', () => {
            const result = component.transformAutocompleteHit(hit({
                color: ['red', 'blue', 'green'],
                _highlightResult: {
                    color: [
                        { value: '<em>red</em>', matchLevel: 'full' },
                        { value: 'blue', matchLevel: 'none' },
                        { value: '<em>green</em>', matchLevel: 'partial' },
                    ],
                },
            }), '.USD.default');

            expect(result._highlightResult.color).toEqual({ value: '<em>red</em>, <em>green</em>' });
        });

        test('blanks a single color that did not match', () => {
            const result = component.transformAutocompleteHit(
                hit({ _highlightResult: { color: { value: 'blue', matchLevel: 'none' } } }),
                '.USD.default'
            );

            expect(result._highlightResult.color).toEqual({ value: '' });
        });

        test('uses the first name highlight when it is a list', () => {
            const result = component.transformAutocompleteHit(
                hit({ _highlightResult: { name: [{ value: 'first' }, { value: 'second' }] } }),
                '.USD.default'
            );

            expect(result._highlightResult.name).toEqual({ value: 'first' });
        });

        test('picks the first price of the list', () => {
            const result = component.transformAutocompleteHit(hit({
                price: [{ USD: { default_formated: '$10' } }],
            }), '.USD.default');

            expect(result.price).toEqual({ USD: { default_formated: '$10' } });
        });

        test('exposes the original price for a non default price key', () => {
            const result = component.transformAutocompleteHit(hit({
                price: [{ USD: { default_formated: '$10', group_1_formated: '$8' } }],
            }), '.USD.group_1');

            // CHARACTERIZATION: encodes current behavior, needs confirmation
            // The lookup key is built from the whole price key (currency included), i.e. "USD.group_1_formated",
            // which never exists in the price data: the original price is therefore always exposed, under that same
            // currency prefixed name, whatever the group price is
            expect(result.price.USD['USD.group_1_original_formated']).toBe('$10');
        });

        test('falls back to the original price once the special price has expired', () => {
            const result = component.transformAutocompleteHit(hit({
                price: [{ USD: {
                    default_formated: '$8',
                    default_original_formated: '$10',
                    special_to_date: 1000,
                } }],
            }), '.USD.default');

            expect(result.price.USD.default_formated).toBe('$10');
            expect(result.price.USD.default_original_formated).toBe(false);
        });

        test('builds the add to cart parameters with the form key cookie', () => {
            document.cookie = 'form_key=KEY';

            const result = component.transformAutocompleteHit(hit(), '.USD.default');

            expect(result.addToCart).toMatchObject({
                action: 'https://shop.test/checkout/cart/add/product/42/',
                formKey: 'KEY',
            });
        });

        test.each([
            ['without conversion analytics', { ccAnalytics: { enabled: false } }, 'https://shop.test/p.html'],
            [
                'with conversion analytics',
                { ccAnalytics: { enabled: true, conversionAnalyticsMode: 'place_order' } },
                'https://shop.test/p.html?queryID=q1&objectID=42&indexName=idx',
            ],
        ])('insights url %s', (_label, overrides, expected) => {
            setConfig(overrides);

            const result = component.transformAutocompleteHit(
                hit({ __autocomplete_queryID: 'q1', __autocomplete_indexName: 'idx' }),
                '.USD.default'
            );

            expect(result.urlForInsights).toBe(expected);
        });

        test('appends the insights parameters to an url that already has a query string', () => {
            setConfig({ ccAnalytics: { enabled: true, conversionAnalyticsMode: 'place_order' } });

            const result = component.transformAutocompleteHit(
                hit({ url: 'https://shop.test/p.html?a=1', __autocomplete_queryID: 'q1', __autocomplete_indexName: 'idx' }),
                '.USD.default'
            );

            expect(result.urlForInsights).toBe('https://shop.test/p.html?a=1&queryID=q1&objectID=42&indexName=idx');
        });
    });

    describe('plugins', () => {
        test('has no plugin by default', () => {
            expect(component.buildAutocompletePlugins(searchClient)).toEqual([]);
        });

        test('adds the suggestions plugin and flags the suggestions section when enabled', () => {
            setConfig({ autocomplete: { areSuggestionsEnabled: true } });

            const plugins = component.buildAutocompletePlugins(searchClient);

            expect(plugins).toHaveLength(1);
            expect(plugins[0].plugin).toBe('suggestions');
            expect(component.state.hasSuggestionSection).toBe(true);
        });

        test('adds the redirect plugin when redirects are enabled', () => {
            setConfig({ autocomplete: { redirects: { enabled: true } } });

            expect(component.buildAutocompletePlugins(searchClient)[0].plugin).toBe('redirect');
        });

        test('lets the afterAutocompletePlugins hook alter the plugins', () => {
            common.registerHook('afterAutocompletePlugins', (plugins, client) => [...plugins, { plugin: 'hooked', client }]);

            const plugins = component.buildAutocompletePlugins(searchClient);

            expect(plugins).toEqual([{ plugin: 'hooked', client: searchClient }]);
        });
    });

    describe('suggestions', () => {
        test('uses the Magento suggestions index and query count by default', () => {
            expect(component.getSuggestionsIndexName()).toBe('magento2_default_suggestions');
            expect(component.getNumberOfSuggestions()).toBe(3);
        });

        test('uses the Algolia suggestions index and count when enabled', () => {
            setConfig({ autocomplete: { showAlgoliaSuggestions: true } });

            expect(component.getSuggestionsIndexName()).toBe('algolia_query_suggestions');
            expect(component.getNumberOfSuggestions()).toBe(5);
        });

        test('buildSuggestionsPlugin configures the plugin for the suggestions index', () => {
            component.buildSuggestionsPlugin(searchClient);

            const options = querySuggestionsPlugin.createQuerySuggestionsPlugin.mock.calls[0][0];
            expect(options.indexName).toBe('magento2_default_suggestions');
            expect(options.getSearchParams()).toEqual({ hitsPerPage: 3, clickAnalytics: true });
        });

        test('suggestion items link to the search results page', () => {
            component.buildSuggestionsPlugin(searchClient);
            const { transformSource } = querySuggestionsPlugin.createQuerySuggestionsPlugin.mock.calls[0][0];

            const source = transformSource({ source: { getItems: vi.fn(() => []) } });

            expect(source.getItemUrl({ item: { query: 'shoes' } })).toBe('https://shop.test/catalogsearch/result/?q=shoes');
        });

        describe('createSuggestionsSearchClient', () => {
            const create = () => component.createSuggestionsSearchClient(searchClient, 'idx_suggestions');

            test('passes the responses through', async () => {
                searchClient.search.mockResolvedValue({ results: ['ok'] });

                await expect(create().search([{ query: 'a' }])).resolves.toEqual({ results: ['ok'] });
            });

            test('answers with empty results when the suggestions index does not exist', async () => {
                const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
                searchClient.search.mockRejectedValue({ status: 404, message: 'Index idx_suggestions does not exist' });

                const response = await create().search([{ query: 'a' }, { query: 'b' }]);

                expect(response.results).toHaveLength(2);
                expect(response.results[1]).toMatchObject({ hits: [], nbHits: 0, query: 'b' });
                expect(warn).toHaveBeenCalledWith(expect.stringContaining('idx_suggestions'));
            });

            test.each([
                ['another status', { status: 500, message: 'idx_suggestions boom' }],
                ['another index', { status: 404, message: 'Index other does not exist' }],
            ])('rethrows errors for %s', async (_label, error) => {
                searchClient.search.mockRejectedValue(error);

                await expect(create().search([{ query: 'a' }])).rejects.toBe(error);
            });
        });
    });

    describe('redirect plugin', () => {
        const onRedirect = () => {
            component.buildRedirectPlugin();
            return redirectUrlPlugin.createRedirectUrlPlugin.mock.calls[0][0].onRedirect;
        };

        const redirects = [{ sourceId: 'products', urls: ['https://shop.test/redirected'] }];

        const navigator = () => ({ navigate: vi.fn(), navigateNewTab: vi.fn(), navigateNewWindow: vi.fn() });

        test('does nothing without a products redirect', () => {
            const nav = navigator();

            onRedirect()([{ sourceId: 'pages', urls: ['x'] }], { event: new MouseEvent('click'), navigator: nav, state: {} });

            expect(nav.navigate).not.toHaveBeenCalled();
        });

        test('navigates in the same window by default', () => {
            const nav = navigator();

            onRedirect()(redirects, { event: new MouseEvent('click'), navigator: nav, state: {} });

            expect(nav.navigate).toHaveBeenCalledWith(expect.objectContaining({ itemUrl: 'https://shop.test/redirected' }));
        });

        test.each([
            ['meta', { metaKey: true }],
            ['ctrl', { ctrlKey: true }],
        ])('opens a new tab with the %s key', (_label, init) => {
            const nav = navigator();

            onRedirect()(redirects, { event: new MouseEvent('click', init), navigator: nav, state: {} });

            expect(nav.navigateNewTab).toHaveBeenCalled();
            expect(nav.navigate).not.toHaveBeenCalled();
        });

        test('opens a new window with the shift key', () => {
            const nav = navigator();

            onRedirect()(redirects, { event: new MouseEvent('click', { shiftKey: true }), navigator: nav, state: {} });

            expect(nav.navigateNewWindow).toHaveBeenCalled();
        });

        test('opens a new window for clicks when configured, but not for key presses', () => {
            setConfig({ autocomplete: { redirects: { openInNewWindow: true } } });
            const handler = onRedirect();
            const click = navigator();
            const key = navigator();

            handler(redirects, { event: new MouseEvent('click'), navigator: click, state: {} });
            handler(redirects, { event: new KeyboardEvent('keydown'), navigator: key, state: {} });

            expect(click.navigateNewWindow).toHaveBeenCalled();
            expect(key.navigate).toHaveBeenCalled();
        });

        test('the selectable redirect item is only rendered when configured', () => {
            const { templates: pluginTemplates } = (component.buildRedirectPlugin(),
                redirectUrlPlugin.createRedirectUrlPlugin.mock.calls[0][0]);

            expect(pluginTemplates.item({ html, state: { query: 'shoes' } })).toBe('');

            setConfig({ autocomplete: { redirects: { showSelectableRedirect: true } } });
            expect(pluginTemplates.item({ html, state: { query: 'shoes' } })).toContain('shoes');
        });
    });

    describe('filterMinChars and debounce', () => {
        test.each([
            ['short', 'ab', []],
            ['long enough', 'abc', ['results']],
        ])('filterMinChars with a %s query', (_label, query, expected) => {
            expect(component.filterMinChars(query, ['results'])).toEqual(expected);
        });

        test('debounce only runs the function for the last call in the window', async () => {
            vi.useFakeTimers();
            const fn = vi.fn((value) => `done:${value}`);
            const debounced = component.debounce(fn, 100);

            debounced('first');
            const last = debounced('last');
            vi.advanceTimersByTime(100);

            await expect(last).resolves.toBe('done:last');
            expect(fn).toHaveBeenCalledTimes(1);
            expect(fn).toHaveBeenCalledWith('last');
        });

        test('debounce waits for the delay before running the function', () => {
            vi.useFakeTimers();
            const fn = vi.fn();

            component.debounce(fn, 100)('x');
            vi.advanceTimersByTime(99);

            expect(fn).not.toHaveBeenCalled();
        });
    });

    describe('panel', () => {
        test('handleAutocompleteStateChange observes the panel once, the first time it opens', () => {
            const spy = vi.spyOn(component, 'addPanelObserver').mockImplementation(() => {});

            component.handleAutocompleteStateChange({ isOpen: false });
            component.handleAutocompleteStateChange({ isOpen: true });
            component.handleAutocompleteStateChange({ isOpen: true });

            expect(spy).toHaveBeenCalledTimes(1);
            expect(component.state.hasRendered).toBe(true);
        });

        test('addFooter appends the Algolia branding', () => {
            const node = document.createElement('div');

            component.addFooter(node);

            expect(node.querySelector('#algoliaFooter img').getAttribute('src')).toBe('https://shop.test/logo.svg');
            expect(node.textContent).toContain('Search by');
        });

        test('addFooter does nothing when branding is removed', () => {
            setConfig({ removeBranding: true });
            const node = document.createElement('div');

            component.addFooter(node);

            expect(node.children).toHaveLength(0);
        });

        test('the panel observer initializes the first autocomplete panel that is added', async () => {
            const spy = vi.spyOn(component, 'initAutocompletePanel').mockImplementation(() => {});

            component.addPanelObserver();
            const panel = document.createElement('div');
            panel.classList.add('aa-PanelLayout');
            document.body.appendChild(panel);
            await new Promise((resolve) => setTimeout(resolve, 0));

            expect(spy).toHaveBeenCalledWith(panel);
        });

        test('addKeyboardNavigation styles the selected item when the navigator is enabled', () => {
            component.addKeyboardNavigation();

            expect(document.body.querySelector('style').textContent).toContain('aria-selected');
        });

        test('addKeyboardNavigation adds nothing when the navigator is disabled', () => {
            setConfig({ autocomplete: { isNavigatorEnabled: false } });

            component.addKeyboardNavigation();

            expect(document.body.querySelector('style')).toBeNull();
        });
    });

    describe('trackClicks', () => {
        const hitElement = () => {
            document.body.innerHTML = `<a class="algoliasearch-autocomplete-hit"
                data-objectId="42" data-index="idx" data-queryId="q1" data-position="2"></a>`;
            return document.querySelector('.algoliasearch-autocomplete-hit');
        };

        test('does not listen to clicks without conversion analytics', () => {
            component.trackClicks();

            hitElement().click();

            expect(insights.trackClick).not.toHaveBeenCalled();
        });

        test('tracks a click on a hit once', () => {
            setConfig({ ccAnalytics: { enabled: true } });
            component.trackClicks();
            const element = hitElement();

            element.click();
            element.click();

            expect(insights.initializeAnalytics).toHaveBeenCalledTimes(1);
            expect(insights.buildEventData).toHaveBeenCalledWith('Clicked', '42', 'idx', '2', 'q1');
            expect(insights.trackClick).toHaveBeenCalledTimes(1);
            expect(element.getAttribute('data-clicked')).toBe('true');
        });

        test('waits for the cookie consent before tracking when cookie restriction is on', () => {
            setConfig({ ccAnalytics: { enabled: true }, cookieConfiguration: { cookieRestrictionModeEnabled: true } });
            component.trackClicks();

            hitElement().click();

            expect(insights.trackClick).not.toHaveBeenCalled();

            document.cookie = 'consent=1';
            hitElement().click();

            expect(insights.trackClick).toHaveBeenCalledTimes(1);
        });
    });
});
