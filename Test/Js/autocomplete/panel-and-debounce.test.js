import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createAutocompleteContext } from '../support/autocomplete-context.js';

describe('autocomplete › panel and debounce', () => {
    let component;

    // Module level constants (debounce delay, min chars) are read when the module is evaluated
    const init = async (overrides = {}) => {
        setConfig(overrides);
        ({ component } = await createAutocompleteContext());
    };

    beforeEach(async () => {
        document.body.innerHTML = '';
        await init();
    });

    afterEach(() => {
        vi.useRealTimers();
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
});
