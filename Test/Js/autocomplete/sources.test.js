import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createAutocompleteContext, html } from '../support/autocomplete-context.js';

describe('autocomplete › sources', () => {
    let component, common, searchClient, autocompleteLib, templates;

    // Module level constants (debounce delay, min chars) are read when the module is evaluated
    const init = async (overrides = {}) => {
        setConfig(overrides);
        ({ component, common, searchClient, autocompleteLib, templates } = await createAutocompleteContext());
    };

    beforeEach(async () => {
        document.body.innerHTML = '';
        await init();
    });

    describe('transformSources', () => {
        test('drops the sources without an id and reports them', () => {
            const error = vi.spyOn(console, 'error').mockImplementation(() => {});

            const sources = component.transformSources(searchClient, [{ indexName: 'idx' }, { sourceId: 'ok', indexName: 'idx' }]);

            expect(sources.map((source) => source.sourceId)).toEqual(['ok']);
            expect(error).toHaveBeenCalledWith(expect.stringContaining('sourceId is required'));
        });

        test('getItems queries the source index with the typed query', () => {
            const [source] = component.transformSources(searchClient, [
                { sourceId: 'products', indexName: 'idx_products', options: { hitsPerPage: 3 } },
            ]);

            source.getItems({ query: 'shoes' });

            expect(autocompleteLib.getAlgoliaResults).toHaveBeenCalledWith({
                searchClient,
                queries: [{ indexName: 'idx_products', params: { hitsPerPage: 3, query: 'shoes' } }],
            });
        });

        test('getItems only passes transformResponse when the source defines one', () => {
            const transformResponse = vi.fn();
            const [source] = component.transformSources(searchClient, [{ sourceId: 'p', indexName: 'i', transformResponse }]);

            source.getItems({ query: 'x' });

            expect(autocompleteLib.getAlgoliaResults.mock.calls[0][0].transformResponse).toBe(transformResponse);
        });

        test('provides fallback templates that custom templates override', () => {
            const error = vi.spyOn(console, 'error').mockImplementation(() => {});
            const [source] = component.transformSources(searchClient, [
                { sourceId: 'custom', indexName: 'i', templates: { header: () => 'My header' } },
            ]);

            expect(source.templates.header()).toBe('My header');
            expect(source.templates.noResults()).toBe('No results');
            expect(source.templates.item({ item: {} })).toBe('[ITEM TEMPLATE MISSING]');
            expect(error).toHaveBeenCalledWith(expect.stringContaining('No template defined for source "custom"'));
        });

        test('only keeps getItemUrl when the source defines one', () => {
            const getItemUrl = vi.fn();
            const [withUrl, withoutUrl] = component.transformSources(searchClient, [
                { sourceId: 'a', indexName: 'i', getItemUrl },
                { sourceId: 'b', indexName: 'i' },
            ]);

            expect(withUrl.getItemUrl).toBe(getItemUrl);
            expect(withoutUrl).not.toHaveProperty('getItemUrl');
        });
    });

    describe('buildAutocompleteSources', () => {
        const sourceIds = () => component.buildAutocompleteSources(searchClient).map((source) => source.sourceId);

        test('has no source without any section', () => {
            expect(sourceIds()).toEqual([]);
        });

        test('puts products first, then categories, then the configured sections', () => {
            setConfig({
                autocomplete: {
                    nbOfProductsSuggestions: 4,
                    nbOfCategoriesSuggestions: 2,
                    sections: [{ name: 'pages', hitsPerPage: 3 }],
                },
            });

            expect(sourceIds()).toEqual(['products', 'categories', 'pages']);
        });

        test('sizes the products and categories sections from their configuration', () => {
            setConfig({ autocomplete: { nbOfProductsSuggestions: 4, nbOfCategoriesSuggestions: 2 } });

            const [products, categories] = component.buildAutocompleteSources(searchClient);

            expect(products.options.hitsPerPage).toBe(4);
            expect(categories.options.hitsPerPage).toBe(2);
        });

        test('lets the afterAutocompleteSources hook alter the sources', () => {
            setConfig({ autocomplete: { sections: [{ name: 'pages' }] } });
            common.registerHook('afterAutocompleteSources', (sources, client) => [...sources, { sourceId: 'hooked', client }]);

            const sources = component.buildAutocompleteSources(searchClient);

            expect(sources.map((source) => source.sourceId)).toEqual(['pages', 'hooked']);
            expect(sources[1].client).toBe(searchClient);
        });
    });

    describe('buildAutocompleteSource', () => {
        test('uses the section name for the id and the matching index', () => {
            const source = component.buildAutocompleteSource({ name: 'pages' }, searchClient);

            expect(source.sourceId).toBe('pages');
            expect(source.indexName).toBe('magento2_default_pages');
        });

        test('defaults to a small number of hits and enables click analytics', () => {
            const { options } = component.buildAutocompleteSource({ name: 'pages' }, searchClient);

            expect(options).toEqual({ hitsPerPage: 2, analyticsTags: 'autocomplete', clickAnalytics: true, distinct: true });
        });

        test('treats unknown sections as additional sections with their own index', () => {
            const source = component.buildAutocompleteSource({ name: 'brand' }, searchClient);

            expect(source.indexName).toBe('magento2_default_section_brand');
            source.templates.item({ item: {}, components: {}, html });
            expect(templates.additional.getItemHtml).toHaveBeenCalledWith(expect.objectContaining({ section: { name: 'brand' } }));
        });

        test('default getItemUrl follows the navigator setting', () => {
            const { getItemUrl } = component.buildAutocompleteSource({ name: 'pages' }, searchClient);

            expect(getItemUrl({ item: { url: 'https://shop.test/about' } })).toBe('https://shop.test/about');
        });

        test('default transformResponse adds the query and the 1 based position to every hit', () => {
            const { transformResponse } = component.buildAutocompleteSource({ name: 'pages' }, searchClient);

            expect(transformResponse({ results: [{ query: 'about' }], hits: [[{ id: 'a' }, { id: 'b' }]] })).toEqual([[
                { id: 'a', query: 'about', position: 1 },
                { id: 'b', query: 'about', position: 2 },
            ]]);
        });

        test('categories only include menu categories unless configured otherwise', () => {
            expect(component.buildAutocompleteSource({ name: 'categories' }, searchClient).options.numericFilters)
                .toBe('include_in_menu=1');

            setConfig({ showCatsNotIncludedInNavigation: true });
            expect(component.buildAutocompleteSource({ name: 'categories' }, searchClient).options)
                .not.toHaveProperty('numericFilters');
        });

        test.each([
            ['pages', 'pages'],
            ['categories', 'categories'],
        ])('the %s source renders through its template module', (name, key) => {
            const section = { name };
            const { templates: sourceTemplates } = component.buildAutocompleteSource(section, searchClient);

            sourceTemplates.noResults({ html });
            sourceTemplates.header({ html, items: [] });
            sourceTemplates.item({ item: { a: 1 }, components: {}, html });
            sourceTemplates.footer({ html, items: [] });

            expect(templates[key].getNoResultHtml).toHaveBeenCalledWith({ html });
            expect(templates[key].getHeaderHtml).toHaveBeenCalledWith({ section, html, items: [] });
            expect(templates[key].getItemHtml).toHaveBeenCalledWith({ item: { a: 1 }, components: {}, html });
            expect(templates[key].getFooterHtml).toHaveBeenCalledWith({ section, html, items: [] });
        });
    });
});
