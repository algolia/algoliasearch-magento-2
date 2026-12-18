import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createInstantSearchContext } from '../support/instantsearch-context.js';

describe('instantsearch › results widgets', () => {
    let component;

    beforeEach(async () => {
        setConfig();
        document.body.innerHTML = '';
        window.location.hash = '';
        ({ component } = await createInstantSearchContext());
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

        test('getSortByWidget exposes the composition sortings as strategies when Smart Groups is enabled', () => {
            setConfig({
                sortingIndices: [{ name: 'idx_price_asc', label: 'Price' }],
                smartGroups: {
                    enabled: true,
                    compositionId: 'comp1___idx',
                    sortings: [
                        { label: 'Relevance', strategy: 'magento2_default_products' },
                        { label: 'Price asc', strategy: 'price_asc' },
                    ],
                },
            });

            expect(component.getSortByWidget().items).toEqual([
                { label: 'Relevance', strategy: 'Relevance' },
                { label: 'Price asc', strategy: 'Price asc' },
            ]);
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
});
