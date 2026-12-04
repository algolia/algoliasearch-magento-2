import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { FACETS, createCommon, clearCookies } from '../support/common-context.js';
import { setConfig } from '../support/algolia-config.js';

describe('internals/common › transformHit', () => {
    let common;

    beforeEach(async () => {
        setConfig({ facets: FACETS });
        common = await createCommon();
    });

    afterEach(() => {
        clearCookies();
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
