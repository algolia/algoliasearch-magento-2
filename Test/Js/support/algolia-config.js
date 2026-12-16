// Realistic baseline for the `algoliaConfig` global that Block/Configuration.php renders on the storefront.
// Override only what a test cares about: makeConfig({smartGroups: {enabled: true, compositionId: 'comp1___idx'}})
const baseConfig = () => ({
    applicationId: 'APP_ID',
    apiKey: 'SEARCH_KEY',
    indexName: 'magento2_default',
    extensionVersion: '3.20.0',
    baseUrl: 'https://shop.test',
    resultPageUrl: 'https://shop.test/catalogsearch/result/',
    currencyCode: 'USD',
    priceKey: '.USD.default',
    now: 1700000000,
    hitsPerPage: 20,
    maxValuesPerFacet: 10,
    facets: [],
    isSearchPage: true,
    isCategoryPage: false,
    isLandingPage: false,
    areCategoriesInFacets: true,
    useAdaptiveImage: false,
    removeBranding: false,
    showCatsNotIncludedInNavigation: false,
    showSuggestionsOnNoResultsPage: false,
    popularQueries: [],
    request: {
        query: '',
        path: '',
        level: '',
        url: 'https://shop.test/catalogsearch/result/',
        categoryId: '',
        landingPageId: '',
        refinementKey: '',
        refinementValue: '',
        childCategories: {},
        ruleContexts: {
            facetFilters: 'magento_filters',
            merchCategoryPrefix: 'magento-category-',
            landingPagePrefix: 'magento-landingpage-',
        },
    },
    landingPage: { query: '', configuration: '' },
    smartGroups: { enabled: false, compositionId: '', sortings: [] },
    routing: {
        categoryRouteDelimiter: '~',
        sortingParameter: 'sortBy',
        pagingParameter: 'page',
        categoryParameter: 'categories',
        priceParameter: 'price.USD.default',
        priceRouteSeparator: ':',
    },
    instant: {
        enabled: true,
        selector: '.columns',
        categorySeparator: ' /// ',
        infiniteScrollEnabled: false,
        isSearchBoxEnabled: false,
        isAddToCartEnabled: false,
        isDynamicFacetsEnabled: false,
        isVisualMerchEnabled: false,
        isCategoryNavigationEnabled: false,
        categoryPageIdAttribute: 'categoryPageId',
        hidePagination: false,
        addToCartParams: { action: 'https://shop.test/checkout/cart/add/', redirectUrlParam: 'uenc', formKey: '' },
        redirects: {
            enabled: false,
            onPageLoad: false,
            onSearchAsYouType: false,
            showSelectableRedirect: false,
            openInNewWindow: false,
        },
    },
    autocomplete: {
        enabled: true,
        selector: '#search',
        debounceMilliseconds: 0,
        minimumCharacters: 3,
        isDebugEnabled: false,
        isNavigatorEnabled: true,
        areSuggestionsEnabled: false,
        showAlgoliaSuggestions: false,
        suggestionsIndexName: 'algolia_query_suggestions',
        nbOfQueriesSuggestions: 3,
        nbOfAlgoliaSuggestions: 5,
        nbOfProductsSuggestions: 0,
        nbOfCategoriesSuggestions: 0,
        sections: [],
        redirects: {
            enabled: false,
            showHitsWithRedirect: false,
            showSelectableRedirect: false,
            openInNewWindow: false,
        },
    },
    analytics: { enabled: false, delay: 3000, triggerOnUiInteraction: 0, pushInitialSearch: 0 },
    ccAnalytics: { enabled: false, conversionAnalyticsMode: 'disabled' },
    cookieConfiguration: { cookieRestrictionModeEnabled: false, consentCookieName: 'consent' },
    urls: { logo: 'https://shop.test/logo.svg' },
    sortingIndices: [],
    translations: {
        previousPage: 'Previous', nextPage: 'Next', showMore: 'Show more', searchFor: 'Search',
        searchTitle: 'Search results', relevance: 'Relevance', clearAll: 'Clear all', noResults: 'No results',
        noProducts: 'No products for', popularQueries: 'Popular searches', or: ' or ', seeAll: 'See all',
        redirectSearchPrompt: 'Go to', products: 'Products', categories: 'Categories', searchBy: 'Search by',
        placeholder: 'Search…', refine: 'Refine', searchForFacetValuesPlaceholder: 'Search for other…',
    },
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

const merge = (target, overrides) => {
    for (const [key, value] of Object.entries(overrides)) {
        target[key] = isPlainObject(value) && isPlainObject(target[key]) ? merge(target[key], value) : value;
    }
    return target;
};

export const makeConfig = (overrides = {}) => merge(baseConfig(), overrides);

export const setConfig = (overrides = {}) => {
    globalThis.algoliaConfig = makeConfig(overrides);
    return globalThis.algoliaConfig;
};
