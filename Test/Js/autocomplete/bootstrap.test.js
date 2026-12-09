import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createAutocompleteContext } from '../support/autocomplete-context.js';

describe('autocomplete › bootstrap', () => {
    let component, common, liteClient, autocompleteLib;

    // Module level constants (debounce delay, min chars) are read when the module is evaluated
    const init = async (overrides = {}) => {
        setConfig(overrides);
        ({ component, common, liteClient, autocompleteLib } = await createAutocompleteContext());
    };

    beforeEach(async () => {
        document.body.innerHTML = '';
        await init();
    });

    describe('build', () => {
        test('does nothing when autocomplete is disabled', async () => {
            await init({ autocomplete: { enabled: false } });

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
});
