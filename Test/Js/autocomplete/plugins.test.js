import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createAutocompleteContext, html } from '../support/autocomplete-context.js';

describe('autocomplete › plugins', () => {
    let component, common, searchClient, querySuggestionsPlugin, redirectUrlPlugin, templates;

    // Module level constants (debounce delay, min chars) are read when the module is evaluated
    const init = async (overrides = {}) => {
        setConfig(overrides);
        ({ component, common, searchClient, querySuggestionsPlugin, redirectUrlPlugin, templates } = await createAutocompleteContext());
    };

    beforeEach(async () => {
        document.body.innerHTML = '';
        await init();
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
});
