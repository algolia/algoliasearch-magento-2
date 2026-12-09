import { loadModule } from './load-module.js';

export const FACETS = [
    { attribute: 'color', type: 'conjunctive' },
    { attribute: 'categories', type: 'conjunctive' },
    { attribute: 'price.USD.default', type: 'slider' },
];

// Minimal stand-ins for the `qs` module InstantSearch hands to the history router
export const qsModule = {
    parse: (queryString) => Object.fromEntries(new URLSearchParams(queryString)),
    stringify: (routeState) => new URLSearchParams(routeState).toString(),
};

export const fakeLocation = (overrides = {}) => ({
    protocol: 'https:',
    hostname: 'shop.test',
    port: '',
    pathname: '/catalogsearch/result/',
    search: '',
    hash: '',
    ...overrides,
});

// InstantSearch is replaced by a stub whose history router simply returns its options,
// so router.parseURL / router.createURL can be called directly
export const createCommon = () => loadModule('internals/common', {
    algoliaInstantSearchLib: { routers: { history: (options) => options } },
});

export const clearCookies = () => {
    document.cookie.split(';').forEach((cookie) => {
        document.cookie = `${cookie.split('=')[0].trim()}=; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
    });
};
