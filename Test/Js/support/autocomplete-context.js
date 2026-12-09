import { vi } from 'vitest';
import { loadModule } from './load-module.js';

// Tagged template stand-in for Autocomplete's `html`
export const html = (strings, ...values) => strings.reduce((out, chunk, i) => out + chunk + (values[i] ?? ''), '');

const templateModule = () => ({
    getNoResultHtml: vi.fn(() => 'no-result'),
    getHeaderHtml: vi.fn(() => 'header'),
    getItemHtml: vi.fn(() => 'item'),
    getFooterHtml: vi.fn(() => 'footer'),
});

/**
 * Loads autocomplete.js (and the real common.js it depends on) with its libraries stubbed.
 * Call after setConfig(): module level constants (debounce delay, min chars) are read when the module is evaluated.
 */
export async function createAutocompleteContext() {
    const searchClient = { addAlgoliaAgent: vi.fn(), search: vi.fn() };
    const liteClient = vi.fn(() => searchClient);
    const autocompleteLib = {
        autocomplete: vi.fn(() => ({ instance: true })),
        getAlgoliaResults: vi.fn((request) => ({ request })),
    };
    const querySuggestionsPlugin = {
        createQuerySuggestionsPlugin: vi.fn((options) => ({ plugin: 'suggestions', options })),
    };
    const redirectUrlPlugin = { createRedirectUrlPlugin: vi.fn((params) => ({ plugin: 'redirect', params })) };
    const templates = {
        products: templateModule(),
        categories: templateModule(),
        pages: templateModule(),
        suggestions: templateModule(),
        additional: templateModule(),
    };
    const insights = {
        initializeAnalytics: vi.fn(),
        buildEventData: vi.fn(() => ({ event: true })),
        trackClick: vi.fn(),
    };
    const common = await loadModule('internals/common', { algoliaInstantSearchLib: { routers: { history: (o) => o } } });

    const component = await loadModule('autocomplete', {
        algoliaSearchLib: { liteClient },
        algoliaAutocompleteLib: autocompleteLib,
        algoliaQuerySuggestionsPluginLib: querySuggestionsPlugin,
        algoliaRedirectUrlPluginLib: redirectUrlPlugin,
        algoliaCommon: common,
        algoliaAutocompleteProductsHtml: templates.products,
        algoliaAutocompleteCategoriesHtml: templates.categories,
        algoliaAutocompletePagesHtml: templates.pages,
        algoliaAutocompleteSuggestionsHtml: templates.suggestions,
        algoliaAutocompleteAdditionalHtml: templates.additional,
        algoliaInsights: insights,
        algoliaHooks: {},
    });

    return {
        component, common, searchClient, liteClient, autocompleteLib,
        querySuggestionsPlugin, redirectUrlPlugin, templates, insights,
    };
}
