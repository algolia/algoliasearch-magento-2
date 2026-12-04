import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createInstantSearchContext } from '../support/instantsearch-context.js';

describe('instantsearch › ui behaviors and analytics', () => {
    let component;

    beforeEach(async () => {
        setConfig();
        document.body.innerHTML = '';
        window.location.hash = '';
        ({ component } = await createInstantSearchContext());
    });

    describe('add to cart', () => {
        test('handleAddToCart writes the encoded redirect url into the submitted form', () => {
            setConfig({ request: { url: 'https://shop.test/catalogsearch/result/' } });
            document.body.innerHTML = `
                <form data-role="tocart-form"><input name="uenc" value=""></form>`;
            const search = { on: vi.fn((_event, callback) => callback()) };

            component.handleAddToCart(search);
            document.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));

            const value = document.querySelector('input[name="uenc"]').value;
            expect(search.on).toHaveBeenCalledWith('render', expect.any(Function));
            expect(value).not.toBe('');
        });
    });

    describe('mobile refinements toggle', () => {
        test('toggles the facets container and the label', () => {
            document.body.innerHTML = `
                <button id="refine-toggle">+ Refine</button>
                <div id="instant-search-facets-container" class="hidden-sm hidden-xs"></div>`;

            component.addMobileRefinementsToggle();
            document.getElementById('refine-toggle').click();

            expect(document.getElementById('refine-toggle').textContent).toBe('- Refine');
            expect(document.getElementById('instant-search-facets-container').classList.contains('hidden-sm')).toBe(false);

            document.getElementById('refine-toggle').click();

            expect(document.getElementById('refine-toggle').textContent).toBe('+ Refine');
        });
    });

    describe('analytics widget (deprecated)', () => {
        test('forwards the configured analytics options', () => {
            setConfig({ analytics: { enabled: true, delay: 100, triggerOnUiInteraction: 1, pushInitialSearch: 0 } });

            expect(component.getAnalyticsWidget()).toMatchObject({
                delay: 100, triggerOnUIInteraction: 1, pushInitialSearch: 0,
            });
        });

        test('pushFunction sends a page view through Universal Analytics when available', () => {
            window.ga = vi.fn();

            component.getAnalyticsWidget().pushFunction('q=shoes', { query: 'shoes' }, { nbHits: 5 });

            expect(window.ga).toHaveBeenCalledWith('set', 'page', '/catalogsearch/result/?q=shoes&q=shoes&numberOfHits=5');
            expect(window.ga).toHaveBeenCalledWith('send', 'pageView');
            delete window.ga;
        });

        test('pushFunction does nothing without Universal Analytics', () => {
            expect(() => component.getAnalyticsWidget().pushFunction('', { query: '' }, { nbHits: 0 })).not.toThrow();
        });
    });
});
