import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { FACETS, createCommon, clearCookies } from '../support/common-context.js';
import { setConfig } from '../support/algolia-config.js';

describe('internals/common › state mapping', () => {
    let common;

    beforeEach(async () => {
        setConfig({ facets: FACETS });
        common = await createCommon();
    });

    afterEach(() => {
        clearCookies();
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

    describe('routing.stateMapping sorting with Smart Groups', () => {
        const SORTINGS = [
            { label: 'Relevance', strategy: 'magento2_default_products' },
            { label: 'Price asc', strategy: 'comp1_price_asc' },
        ];
        const { stateToRoute, routeToState } = {
            stateToRoute: (uiState) => common.routing.stateMapping.stateToRoute(uiState),
            routeToState: (route) => common.routing.stateMapping.routeToState(route),
        };

        beforeEach(async () => {
            setConfig({
                facets: FACETS,
                smartGroups: { enabled: true, compositionId: 'comp1___idx', sortings: SORTINGS },
            });
            common = await createCommon();
        });

        test('stateToRoute writes the strategy of the selected sorting label', () => {
            const route = stateToRoute({ comp1___idx: { sortBy: 'Price asc' } });

            expect(route.sortBy).toBe('comp1_price_asc');
        });

        test('stateToRoute leaves the sorting empty for relevance', () => {
            expect(stateToRoute({ comp1___idx: { sortBy: 'Relevance' } }).sortBy).toBe('');
            expect(stateToRoute({ comp1___idx: {} }).sortBy).toBe('');
        });

        test('routeToState turns the strategy back into the sorting label', () => {
            expect(routeToState({ sortBy: 'comp1_price_asc' }).comp1___idx.sortBy).toBe('Price asc');
        });

        test('routeToState falls back to relevance for an empty or unknown strategy', () => {
            expect(routeToState({}).comp1___idx.sortBy).toBe('Relevance');
            expect(routeToState({ sortBy: 'unknown' }).comp1___idx.sortBy).toBe('Relevance');
        });
    });

    describe('routing.stateMapping sorting with Smart Groups misconfigured', () => {
        test('uses the plain sorting when there is no composition id', async () => {
            setConfig({ facets: FACETS, smartGroups: { enabled: true, compositionId: '', sortings: [] } });
            common = await createCommon();

            const route = common.routing.stateMapping.stateToRoute({
                magento2_default_products: { sortBy: 'magento2_default_products_price_asc' },
            });

            expect(route.sortBy).toBe('magento2_default_products_price_asc');
        });

        test('does not throw when sortings is missing', async () => {
            setConfig({ facets: FACETS, smartGroups: { enabled: true, compositionId: 'comp1___idx' } });
            common = await createCommon();

            expect(common.routing.stateMapping.routeToState({ sortBy: 'x' }).comp1___idx.sortBy).toBe('Relevance');
        });
    });

    describe('routing.stateMapping sorting without Smart Groups', () => {
        // CHARACTERIZATION: encodes current behavior, needs confirmation
        test('stateToRoute now blanks the main index sort instead of writing it in the url', () => {
            const route = common.routing.stateMapping.stateToRoute({
                magento2_default_products: { sortBy: 'magento2_default_products' },
            });

            expect(route.sortBy).toBe('');
        });
    });

    describe('routing.stateMapping round trip', () => {
        test.each([
            ['Smart Groups disabled', {}],
            [
                'Smart Groups enabled',
                {
                    smartGroups: {
                        enabled: true,
                        compositionId: 'comp1___idx',
                        sortings: [{ label: 'Price asc', strategy: 'some_index' }],
                    },
                },
            ],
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
});
