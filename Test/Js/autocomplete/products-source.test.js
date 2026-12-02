import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createAutocompleteContext, html } from '../support/autocomplete-context.js';

describe('autocomplete › products source and hits', () => {
    let component, common, searchClient, templates, insights;

    // Module level constants (debounce delay, min chars) are read when the module is evaluated
    const init = async (overrides = {}) => {
        setConfig(overrides);
        ({ component, common, searchClient, templates, insights } = await createAutocompleteContext());
    };

    beforeEach(async () => {
        document.body.innerHTML = '';
        await init();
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
});
