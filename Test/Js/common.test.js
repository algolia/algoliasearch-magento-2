import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { loadModule } from './support/load-module.js';
import { setConfig } from './support/algolia-config.js';

const FACETS = [
    { attribute: 'color', type: 'conjunctive' },
    { attribute: 'categories', type: 'conjunctive' },
    { attribute: 'price.USD.default', type: 'slider' },
];

// Minimal stand-ins for the `qs` module InstantSearch hands to the history router
const qsModule = {
    parse: (queryString) => Object.fromEntries(new URLSearchParams(queryString)),
    stringify: (routeState) => new URLSearchParams(routeState).toString(),
};

const fakeLocation = (overrides = {}) => ({
    protocol: 'https:',
    hostname: 'shop.test',
    port: '',
    pathname: '/catalogsearch/result/',
    search: '',
    hash: '',
    ...overrides,
});

describe('internals/common', () => {
    let common;

    // InstantSearch is replaced by a stub whose history router simply returns its options,
    // so router.parseURL / router.createURL can be called directly
    const loadCommon = () => loadModule('internals/common', {
        algoliaInstantSearchLib: { routers: { history: (options) => options } },
    });

    beforeEach(async () => {
        setConfig({ facets: FACETS });
        common = await loadCommon();
    });

    afterEach(() => {
        document.cookie.split(';').forEach((cookie) => {
            document.cookie = `${cookie.split('=')[0].trim()}=; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
        });
    });

    describe('smartGroups', () => {
        test.each([
            ['enabled with a composition id', { enabled: true, compositionId: 'comp1___idx' }, true],
            ['enabled without a composition id', { enabled: true, compositionId: '' }, false],
            ['enabled with a null composition id', { enabled: true, compositionId: null }, false],
            ['disabled with a composition id', { enabled: false, compositionId: 'comp1___idx' }, false],
        ])('isEnabled is correct when %s', (_label, smartGroups, expected) => {
            setConfig({ smartGroups });

            expect(common.smartGroups.isEnabled()).toBe(expected);
        });

        test('isEnabled is false when the smartGroups config block is missing', () => {
            delete globalThis.algoliaConfig.smartGroups;

            expect(common.smartGroups.isEnabled()).toBe(false);
        });

        test('getCompositionId returns the configured composition id', () => {
            setConfig({ smartGroups: { enabled: true, compositionId: 'comp1___idx' } });

            expect(common.smartGroups.getCompositionId()).toBe('comp1___idx');
        });
    });

    describe('routing.stateMapping.getUiStateIndexKey', () => {
        test('is the products index when Smart Groups is disabled', () => {
            expect(common.routing.stateMapping.getUiStateIndexKey()).toBe('magento2_default_products');
        });

        test('is the composition id when Smart Groups is enabled', () => {
            setConfig({ smartGroups: { enabled: true, compositionId: 'comp1___idx' } });

            expect(common.routing.stateMapping.getUiStateIndexKey()).toBe('comp1___idx');
        });

        test('falls back to the products index when Smart Groups has no composition id', () => {
            setConfig({ smartGroups: { enabled: true, compositionId: '' } });

            expect(common.routing.stateMapping.getUiStateIndexKey()).toBe('magento2_default_products');
        });
    });

    describe('routing.stateMapping.stateToRoute', () => {
        const stateToRoute = (uiState) => common.routing.stateMapping.stateToRoute(uiState);

        test('serialises query, refinements, categories, range, sorting and paging', () => {
            const route = stateToRoute({
                magento2_default_products: {
                    query: 'shoes',
                    refinementList: { color: ['red', 'blue'] },
                    hierarchicalMenu: { 'categories.level0': ['Men', 'Shoes'] },
                    range: { 'price.USD.default': '10:50' },
                    sortBy: 'magento2_default_products_price_asc',
                    page: 3,
                },
            });

            expect(route).toEqual({
                q: 'shoes',
                color: 'red~blue',
                categories: 'Men~Shoes',
                'price.USD.default': '10:50',
                sortBy: 'magento2_default_products_price_asc',
                page: 3,
            });
        });

        test('uses the request query, then __empty__, when the ui state has no query', () => {
            expect(stateToRoute({ magento2_default_products: {} }).q).toBe('__empty__');

            setConfig({ facets: FACETS, request: { query: 'from-request', path: '' } });
            expect(stateToRoute({ magento2_default_products: {} }).q).toBe('from-request');
        });

        test('uses the landing page query before the request query on a landing page', () => {
            setConfig({ isLandingPage: true, landingPage: { query: 'landing' }, request: { query: 'req' } });

            expect(stateToRoute({ magento2_default_products: {} }).q).toBe('landing');
        });

        test('does not serialise the categories facet on a category page', () => {
            setConfig({ facets: FACETS, isCategoryPage: true });

            const route = stateToRoute({
                magento2_default_products: { query: 'x', hierarchicalMenu: { 'categories.level0': ['Men'] } },
            });

            expect(route).not.toHaveProperty('categories');
        });

        test('reads the ui state under the composition id when Smart Groups is enabled', () => {
            setConfig({ facets: FACETS, smartGroups: { enabled: true, compositionId: 'comp1___idx' } });

            const route = stateToRoute({
                comp1___idx: { query: 'boots', page: 2 },
                magento2_default_products: { query: 'ignored' },
            });

            expect(route.q).toBe('boots');
            expect(route.page).toBe(2);
        });
    });

    describe('routing.stateMapping.routeToState', () => {
        const routeToState = (route) => common.routing.stateMapping.routeToState(route);

        test('parses query, refinements, categories, range, sorting and paging', () => {
            const state = routeToState({
                q: 'shoes',
                color: 'red~blue',
                categories: 'Men~Shoes',
                'price.USD.default': '10:50',
                sortBy: 'magento2_default_products_price_asc',
                page: '3',
            }).magento2_default_products;

            expect(state.query).toBe('shoes');
            expect(state.refinementList.color).toEqual(['red', 'blue']);
            expect(state.hierarchicalMenu['categories.level0']).toEqual(['Men', 'Shoes']);
            expect(state.range['price.USD.default']).toBe('10:50');
            expect(state.sortBy).toBe('magento2_default_products_price_asc');
            expect(state.page).toBe('3');
        });

        test('turns the __empty__ placeholder back into an empty query', () => {
            expect(routeToState({ q: '__empty__' }).magento2_default_products.query).toBe('');
        });

        test('forces the current category as the hierarchical menu root on a category page', () => {
            setConfig({ facets: FACETS, isCategoryPage: true, request: { path: 'Men /// Shoes' } });

            const state = routeToState({ q: '' }).magento2_default_products;

            expect(state.hierarchicalMenu['categories.level0']).toEqual(['Men /// Shoes']);
        });

        test('falls back to the landing page configuration when the route has no value', () => {
            setConfig({
                facets: FACETS,
                isLandingPage: true,
                landingPage: {
                    query: 'landing',
                    configuration: JSON.stringify({
                        color: 'green~black',
                        'categories.level0': 'Men /// Shoes',
                        'price.USD.default': { '>=': ['10'], '<=': ['40'] },
                    }),
                },
            });

            const state = routeToState({}).magento2_default_products;

            expect(state.query).toBe('landing');
            expect(state.refinementList.color).toEqual(['green', 'black']);
            expect(state.hierarchicalMenu['categories.level0']).toEqual(['Men', 'Shoes']);
            expect(state.range['price.USD.default']).toBe('10:40');
        });

        test('keys the ui state by composition id when Smart Groups is enabled', () => {
            setConfig({ facets: FACETS, smartGroups: { enabled: true, compositionId: 'comp1___idx' } });

            const state = routeToState({ q: 'boots' });

            expect(Object.keys(state)).toEqual(['comp1___idx']);
            expect(state.comp1___idx.query).toBe('boots');
        });

        test('ignores slider facets named after Object.prototype members', () => {
            setConfig({ facets: [{ attribute: 'toString', type: 'slider' }] });

            const state = routeToState({ toString: '1:2' }).magento2_default_products;

            expect(Object.hasOwn(state.range, 'toString')).toBe(false);
        });
    });

    describe('routing.stateMapping round trip', () => {
        test.each([
            ['Smart Groups disabled', {}],
            ['Smart Groups enabled', { smartGroups: { enabled: true, compositionId: 'comp1___idx' } }],
        ])('route -> state -> route is stable with %s', async (_label, overrides) => {
            setConfig({ facets: FACETS, ...overrides });
            const route = {
                q: 'shoes',
                color: 'red~blue',
                categories: 'Men~Shoes',
                'price.USD.default': '10:50',
                sortBy: 'some_index',
                page: '2',
            };
            const { stateMapping } = common.routing;

            expect(stateMapping.stateToRoute(stateMapping.routeToState(route))).toEqual(route);
        });
    });

    describe('routing.router', () => {
        test('parseURL reads the query string from location.search', () => {
            const location = fakeLocation({ search: '?q=shoes&page=2' });

            expect(common.routing.router.parseURL({ location, qsModule })).toEqual({ q: 'shoes', page: '2' });
        });

        test('parseURL prefers the hash when there is one', () => {
            const location = fakeLocation({ search: '?q=ignored', hash: '#q=from-hash' });

            expect(common.routing.router.parseURL({ location, qsModule })).toEqual({ q: 'from-hash' });
        });

        test.each([
            ['an empty route', {}, 'https://shop.test/catalogsearch/result/'],
            ['only the __empty__ query', { q: '__empty__' }, 'https://shop.test/catalogsearch/result/'],
            ['a real route', { q: 'shoes', page: '2' }, 'https://shop.test/catalogsearch/result/?q=shoes&page=2'],
        ])('createURL builds the expected URL for %s', (_label, routeState, expected) => {
            expect(common.routing.router.createURL({ qsModule, routeState, location: fakeLocation() })).toBe(expected);
        });

        test('createURL keeps a non default port', () => {
            const url = common.routing.router.createURL({
                qsModule,
                routeState: { q: 'shoes' },
                location: fakeLocation({ port: '8443' }),
            });

            expect(url).toBe('https://shop.test:8443/catalogsearch/result/?q=shoes');
        });
    });

    describe('hooks', () => {
        test('registerHook rejects unknown hook names and lists the allowed ones', () => {
            let thrown;
            try {
                common.registerHook('notAHook', () => {});
            } catch (error) {
                thrown = error;
            }

            expect(thrown).toContain('Hook "notAHook" cannot be defined');
            expect(thrown).toContain('beforeInstantsearchInit');
        });

        test('getRegisteredHooks rejects unknown hook names', () => {
            expect(() => common.getRegisteredHooks('notAHook')).toThrow();
        });

        test('getRegisteredHooks is empty for a hook nobody registered', () => {
            expect(common.getRegisteredHooks('afterInstantsearchStart')).toEqual([]);
        });

        test('registerHook warns when the hook is deprecated', () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

            common.registerHook('beforeAutocompleteSources', (sources) => sources);

            expect(warn).toHaveBeenCalledWith(expect.stringContaining('beforeAutocompleteSources has been deprecated'));
        });

        test('triggerHooks returns the original data when no hook is registered', () => {
            const data = { a: 1 };

            expect(common.triggerHooks('beforeInstantsearchInit', data)).toBe(data);
        });

        test('triggerHooks pipes the data through every hook in registration order', () => {
            common.registerHook('beforeInstantsearchInit', (options) => ({ ...options, first: true }));
            common.registerHook('beforeInstantsearchInit', (options) => ({ ...options, second: options.first }));

            expect(common.triggerHooks('beforeInstantsearchInit', { base: 1 }))
                .toEqual({ base: 1, first: true, second: true });
        });

        test('triggerHooks forwards the extra arguments to each hook', () => {
            const hook = vi.fn((data) => data);
            common.registerHook('afterInstantsearchStart', hook);

            common.triggerHooks('afterInstantsearchStart', 'data', 'extra1', 'extra2');

            expect(hook).toHaveBeenCalledWith('data', 'extra1', 'extra2');
        });

        test('triggerHooks hands array data to the hook as a single argument', () => {
            const hook = vi.fn((sources) => sources);
            common.registerHook('afterAutocompleteSources', hook);

            common.triggerHooks('afterAutocompleteSources', ['a', 'b'], 'extra');

            expect(hook).toHaveBeenCalledWith(['a', 'b'], 'extra');
        });
    });

    describe('html special chars helpers', () => {
        const raw = `<a href="x" title='y'>Tom & Jerry</a>`;
        const encoded = '&lt;a href=&quot;x&quot; title=&#039;y&#039;&gt;Tom &amp; Jerry&lt;/a&gt;';

        test('htmlspecialcharsEncode escapes the special characters', () => {
            expect(common.htmlspecialcharsEncode(raw)).toBe(encoded);
        });

        test('htmlspecialcharsDecode reverses the encoding', () => {
            expect(common.htmlspecialcharsDecode(encoded)).toBe(raw);
        });
    });

    describe('utilities', () => {
        test('getCookie returns the value of an existing cookie', () => {
            document.cookie = 'other=1';
            document.cookie = 'form_key=abc123';

            expect(common.getCookie('form_key')).toBe('abc123');
        });

        test('getCookie returns an empty string for an unknown cookie', () => {
            expect(common.getCookie('missing')).toBe('');
        });

        test('isMobileUserAgent detects mobile user agents', () => {
            const userAgent = vi.spyOn(navigator, 'userAgent', 'get');

            userAgent.mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)');
            expect(common.isMobileUserAgent()).toBe(true);

            userAgent.mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120');
            expect(common.isMobileUserAgent()).toBe(false);
        });

        test('createISWidgetContainer builds a container named after the attribute', () => {
            const container = common.createISWidgetContainer('price.USD.default');

            expect(container.className).toBe('is-widget-container-price_USD_default');
            expect(container.dataset.attr).toBe('price.USD.default');
        });
    });

    describe('transformHit (deprecated)', () => {
        const hit = (overrides = {}) => ({
            objectID: '42',
            url: 'https://shop.test/p.html',
            categories: ['Men', 'Shoes'],
            _highlightResult: {},
            ...overrides,
        });

        test('joins the categories and builds the add to cart parameters', () => {
            document.cookie = 'form_key=KEY';

            const result = common.transformHit(hit(), '.USD.default');

            expect(result.categories).toBe('Men, Shoes');
            expect(result.addToCart).toMatchObject({
                action: 'https://shop.test/checkout/cart/add/product/42/',
                redirectUrlParam: 'uenc',
                formKey: 'KEY',
            });
        });

        test('appends the insights parameters to the url when conversion analytics is enabled', () => {
            setConfig({ ccAnalytics: { enabled: true, conversionAnalyticsMode: 'place_order' } });

            const result = common.transformHit(
                hit({ __queryID: 'q1', __indexName: 'idx' }),
                '.USD.default'
            );

            expect(result.urlForInsights).toBe('https://shop.test/p.html?queryID=q1&objectID=42&indexName=idx');
        });

        test('keeps the original url for insights when conversion analytics is disabled', () => {
            const result = common.transformHit(hit({ __queryID: 'q1' }), '.USD.default');

            expect(result.urlForInsights).toBe('https://shop.test/p.html');
        });
    });
});
