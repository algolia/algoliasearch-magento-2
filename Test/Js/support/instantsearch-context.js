import { vi } from 'vitest';
import { loadModule } from './load-module.js';

const widgetMock = (name) => vi.fn((config) => ({ widget: name, config }));

const createLib = () => Object.assign(vi.fn(() => ({})), {
    routers: { history: (options) => options },
    widgets: {
        panel: vi.fn((panelOptions) => (widget) => (config) => ({ panelled: true, panelOptions, widget, config })),
        dynamicWidgets: vi.fn((config) => ({ widget: 'dynamicWidgets', config })),
        refinementList: widgetMock('refinementList'),
        hierarchicalMenu: widgetMock('hierarchicalMenu'),
        rangeInput: widgetMock('rangeInput'),
        rangeSlider: widgetMock('rangeSlider'),
        hits: widgetMock('hits'),
    },
});

/**
 * Loads instantsearch.js (and the real common.js it depends on) with its libraries stubbed.
 * Call after setConfig(): module level state is rebuilt on every call.
 */
export async function createInstantSearchContext() {
    const lib = createLib();
    const searchClient = { addAlgoliaAgent: vi.fn() };
    const liteClient = vi.fn(() => searchClient);
    const compositionClient = vi.fn(() => ({ kind: 'composition-client' }));
    const priceUtils = { formatPrice: vi.fn((value, format) => `${format.symbol}${value}`) };
    const common = await loadModule('internals/common', { algoliaInstantSearchLib: lib });

    const component = await loadModule('instantsearch', {
        algoliaInstantSearchLib: lib,
        algoliaSearchLib: { liteClient },
        algoliaCompositionLib: { compositionClient },
        algoliaCommon: common,
        algoliaTemplateEngine: {},
        algoliaInsights: {},
        algoliaHooks: {},
        'Magento_Catalog/js/price-utils': priceUtils,
    });

    return { component, common, lib, searchClient, liteClient, compositionClient, priceUtils };
}
