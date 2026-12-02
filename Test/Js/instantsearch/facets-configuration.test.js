import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createInstantSearchContext } from '../support/instantsearch-context.js';

describe('instantsearch › facets configuration', () => {
    let component, common;

    beforeEach(async () => {
        setConfig();
        document.body.innerHTML = '';
        window.location.hash = '';
        ({ component, common } = await createInstantSearchContext());
    });

    describe('configureFacets', () => {
        beforeEach(() => {
            document.body.innerHTML = '<div id="instant-search-facets-container"></div>';
            vi.spyOn(component, 'getTemplateContentsFromDOM').mockReturnValue('<item/>');
        });

        test('groups the facet widget configs by widget type', () => {
            setConfig({
                facets: [
                    { attribute: 'color', type: 'conjunctive' },
                    { attribute: 'size', type: 'disjunctive' },
                    { attribute: 'categories', type: 'conjunctive' },
                ],
            });

            const configuration = component.configureFacets({});

            expect(configuration.refinementList.map((config) => config.attribute)).toEqual(['color', 'size']);
            expect(configuration.hierarchicalMenu).toHaveLength(1);
        });

        test('appends the price key to price facets', () => {
            setConfig({ facets: [{ attribute: 'price', type: 'slider' }] });

            const configuration = component.configureFacets({});

            expect(configuration.rangeSlider[0].attribute).toBe('price.USD.default');
        });

        test('keeps widgets that were already configured', () => {
            setConfig({ facets: [{ attribute: 'color', type: 'conjunctive' }] });

            const configuration = component.configureFacets({ refinementList: [{ attribute: 'existing' }] });

            expect(configuration.refinementList.map((config) => config.attribute)).toEqual(['existing', 'color']);
        });

        test('lets the beforeFacetInitialization hook provide a custom builder per attribute', () => {
            setConfig({ facets: [{ attribute: 'color', type: 'conjunctive' }] });
            common.registerHook('beforeFacetInitialization', (builders) => ({
                ...builders,
                color: () => ['rangeInput', { attribute: 'custom-color' }],
            }));

            const configuration = component.configureFacets({});

            expect(configuration.rangeInput).toEqual([{ attribute: 'custom-color' }]);
            expect(configuration).not.toHaveProperty('refinementList');
        });
    });

    describe('categories facet builder', () => {
        const buildCategoriesConfig = (facet = { attribute: 'categories', wrapper: document.body }) =>
            component.getCategoriesFacetConfigBuilder()(facet)[1];

        test('builds a hierarchical menu over 10 category levels', () => {
            const config = buildCategoriesConfig();

            expect(config.attributes).toHaveLength(10);
            expect(config.attributes[0]).toBe('categories.level0');
            expect(config.attributes[9]).toBe('categories.level9');
            expect(config.separator).toBe(' /// ');
            expect(config).not.toHaveProperty('rootPath');
        });

        test('roots the menu at the current category on a category page', () => {
            setConfig({ isCategoryPage: true, request: { path: 'Men' } });

            expect(buildCategoriesConfig().rootPath).toBe('Men');
        });

        test('transformItems leaves the items alone outside of category pages', () => {
            const items = [{ value: 'Men' }];

            expect(buildCategoriesConfig().transformItems(items)).toBe(items);
        });

        test('transformItems adds the category url on a category page with navigation enabled', () => {
            setConfig({
                isCategoryPage: true,
                instant: { isCategoryNavigationEnabled: true },
                request: { path: 'Men', childCategories: { 'Men /// Shoes': { url: 'https://shop.test/men/shoes.html' } } },
            });

            const [item] = buildCategoriesConfig().transformItems([{ value: 'Men /// Shoes' }]);

            expect(item.categoryUrl).toBe('https://shop.test/men/shoes.html');
        });

        test('transformItems uses an empty url when category navigation is disabled', () => {
            setConfig({ isCategoryPage: true, request: { path: 'Men' } });

            expect(buildCategoriesConfig().transformItems([{ value: 'Men' }])[0].categoryUrl).toBe('');
        });

        test('the panel is hidden when there are no items and is labelled after the facet', () => {
            const config = buildCategoriesConfig({ attribute: 'categories', label: 'Category', wrapper: document.body });

            expect(config.panelOptions.hidden({ items: [] })).toBe(true);
            expect(config.panelOptions.hidden({ items: [{}] })).toBe(false);
            expect(config.panelOptions.templates.header).toBe('<div class="name">Category</div>');
        });
    });
});
