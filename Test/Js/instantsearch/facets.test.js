import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createInstantSearchContext } from '../support/instantsearch-context.js';

describe('instantsearch › facets', () => {
    let component, priceUtils;

    beforeEach(async () => {
        setConfig();
        document.body.innerHTML = '';
        window.location.hash = '';
        ({ component, priceUtils } = await createInstantSearchContext());
    });

    describe('facets', () => {
        const facet = (overrides = {}) => ({
            attribute: 'color',
            type: 'conjunctive',
            label: 'Color',
            wrapper: null,
            ...overrides,
        });

        beforeEach(() => {
            document.body.innerHTML = '<div id="instant-search-facets-container"></div>';
            vi.spyOn(component, 'getTemplateContentsFromDOM').mockReturnValue('<item/>');
        });

        test.each([
            ['priceRanges', 'rangeInput'],
            ['slider', 'rangeSlider'],
            ['conjunctive', 'refinementList'],
            ['disjunctive', 'refinementList'],
        ])('getFacetConfig builds a %s facet as a %s widget', (type, widgetType) => {
            const [name] = component.getFacetConfig(facet({ type, wrapper: document.body }));

            expect(name).toBe(widgetType);
        });

        test('getFacetConfig rejects unknown facet types', () => {
            expect(() => component.getFacetConfig(facet({ type: 'weird' }))).toThrow('Invalid facet widget type: weird');
        });

        test('getFacetWidget (deprecated) delegates to getFacetConfig', () => {
            const spy = vi.spyOn(component, 'getFacetConfig');
            const input = facet({ wrapper: document.body });

            component.getFacetWidget(input, {});

            expect(spy).toHaveBeenCalledWith(input);
        });

        test('getFacetContainer appends a dedicated container to the facets wrapper', () => {
            const wrapper = document.getElementById('instant-search-facets-container');

            const container = component.getFacetContainer(facet({ attribute: 'price.USD.default', wrapper }));

            expect(container.className).toBe('is-widget-container-price_USD_default');
            expect(wrapper.contains(container)).toBe(true);
        });

        test('getFacetContainer creates nothing when dynamic facets are enabled', () => {
            setConfig({ instant: { isDynamicFacetsEnabled: true } });
            const wrapper = document.getElementById('instant-search-facets-container');

            expect(component.getFacetContainer(facet({ wrapper }))).toBeNull();
            expect(wrapper.children).toHaveLength(0);
        });

        test.each([
            ['getConjunctiveFacetConfig', 'and', 'conjunctive'],
            ['getDisjunctiveFacetConfig', 'or', 'disjunctive'],
        ])('%s builds a refinement list with the %s operator', (method, operator, cssClass) => {
            const [, config] = component[method](facet({ wrapper: document.body }));

            expect(config).toMatchObject({ attribute: 'color', operator, limit: 10, cssClasses: { root: cssClass } });
            expect(config.sortBy).toEqual(['count:desc', 'name:asc']);
        });

        test('refinement lists are not sorted client side when dynamic facets are enabled', () => {
            setConfig({ instant: { isDynamicFacetsEnabled: true } });

            const [, config] = component.getConjunctiveFacetConfig(facet({ wrapper: document.body }));

            expect(config).not.toHaveProperty('sortBy');
            expect(config.container).toBeNull();
        });

        test('searchable facets get the search for facet values options', () => {
            const [, config] = component.getConjunctiveFacetConfig(facet({ wrapper: document.body, searchable: '1' }));

            expect(config.searchable).toBe(true);
            expect(config.searchablePlaceholder).toBe('Search for other…');
            expect(config.templates.searchableNoResults).toContain('No results');
        });

        test('non searchable facets are left untouched', () => {
            const [, config] = component.getConjunctiveFacetConfig(facet({ wrapper: document.body, searchable: '0' }));

            expect(config).not.toHaveProperty('searchable');
        });

        test.each([
            ['conjunctive', { facets: [{ name: 'color' }], disjunctiveFacets: [] }, false],
            ['conjunctive', { facets: [], disjunctiveFacets: [{ name: 'color' }] }, true],
            ['disjunctive', { facets: [], disjunctiveFacets: [{ name: 'color' }] }, false],
            ['disjunctive', { facets: [{ name: 'color' }], disjunctiveFacets: [] }, true],
        ])('the %s panel is hidden=%s given the results', (type, results, hidden) => {
            const options = component.getRefinementFacetPanelOptions(facet({ type }));

            expect(options.hidden({ results })).toBe(hidden);
        });

        test('a refinement panel is hidden while there are no results', () => {
            expect(component.getRefinementFacetPanelOptions(facet()).hidden({})).toBe(true);
        });

        test('the pricing panel is hidden when the range has a single value', () => {
            const { hidden } = component.getPricingFacetPanelOptions(facet({ attribute: 'price' }));

            expect(hidden({ range: { min: 10, max: 10 } })).toBe(true);
            expect(hidden({ range: { min: 10, max: 20 } })).toBe(false);
        });

        test('the panel header falls back to the attribute when the facet has no label', () => {
            expect(component.getDefaultFacetPanelTemplates(facet({ label: '' })).header).toBe('<div class="name">color</div>');
        });

        test('getRangeSliderFacetConfig formats price tooltips as prices', () => {
            setConfig({ priceFormat: { symbol: '$' } });

            const [, config] = component.getRangeSliderFacetConfig(facet({ attribute: 'price.USD.default', wrapper: document.body }));

            expect(config.tooltips.format(10)).toBe('$10');
            expect(priceUtils.formatPrice).toHaveBeenCalledWith(10, { symbol: '$' });
        });

        test('getRangeSliderFacetConfig formats other tooltips as integers', () => {
            const [, config] = component.getRangeSliderFacetConfig(facet({ attribute: 'rating', wrapper: document.body }));

            expect(config.tooltips.format('4.7')).toBe(4);
            expect(priceUtils.formatPrice).not.toHaveBeenCalled();
        });
    });
});
