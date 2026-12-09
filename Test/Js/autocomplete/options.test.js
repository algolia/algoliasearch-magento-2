import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createAutocompleteContext, html } from '../support/autocomplete-context.js';

describe('autocomplete › options and rendering', () => {
    let component, common, searchClient;

    // Module level constants (debounce delay, min chars) are read when the module is evaluated
    const init = async (overrides = {}) => {
        setConfig(overrides);
        ({ component, common, searchClient } = await createAutocompleteContext());
    };

    beforeEach(async () => {
        document.body.innerHTML = '';
        await init();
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
});
