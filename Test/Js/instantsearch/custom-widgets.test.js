import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createInstantSearchContext } from '../support/instantsearch-context.js';

describe('instantsearch › custom widgets', () => {
    let component;

    beforeEach(async () => {
        setConfig();
        document.body.innerHTML = '';
        window.location.hash = '';
        ({ component } = await createInstantSearchContext());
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
});
