define(['jquery', 'algoliaInstantSearchLib', 'algoliaBase64', 'Algolia_AlgoliaSearch/js/internals/params-manager', 'Magento_PageCache/js/form-key-provider'], function ($, instantsearch, algoliaBase64, algoliaParamsManager) {
    const USE_GLOBALS = true;

    // Character maps supplied for more performant Regex ops
    const SPECIAL_CHAR_ENCODE_MAP = {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#039;'
    };

    /// Reverse key / value pair
    const SPECIAL_CHAR_DECODE_MAP = Object.entries(SPECIAL_CHAR_ENCODE_MAP).reduce((acc, [key, value]) => {
        acc[value] = key;
        return acc;
    }, {});

    const algolia = {
        deprecatedHooks: [
            'beforeAutocompleteProductSourceOptions',
            'beforeAutocompleteSources'
        ],
        allowedHooks: [
            'beforeAutocompleteSources', // Older implementations incompatible with v1 API
            'afterAutocompleteSources',
            'afterAutocompletePlugins',
            'beforeAutocompleteOptions',
            'afterAutocompleteOptions',
            'afterAutocompleteStart',
            'beforeAutocompleteProductSourceOptions',
            'afterAutocompleteProductSourceOptions',
            'beforeInstantsearchInit',
            'beforeWidgetInitialization',
            'beforeFacetInitialization',
            'beforeInstantsearchStart',
            'afterInstantsearchStart',
            'afterInsightsBindEvents'
        ],
        registeredHooks: [],
        registerHook: function (hookName, callback) {
            if (this.allowedHooks.indexOf(hookName) === -1) {
                throw 'Hook "' + hookName + '" cannot be defined. Please use one of ' + this.allowedHooks.join(', ');
            }

            if (this.deprecatedHooks.indexOf(hookName) > -1) {
                console.warn(`Algolia Autocomplete: ${hookName} has been deprecated and may not be supported in a future release.`);
            }

            if (!this.registeredHooks[hookName]) {
                this.registeredHooks[hookName] = [callback];
            } else {
                this.registeredHooks[hookName].push(callback);
            }
        },
        getRegisteredHooks: function (hookName) {
            if (this.allowedHooks.indexOf(hookName) === -1) {
                throw 'Hook "' + hookName + '" cannot be defined. Please use one of ' + this.allowedHooks.join(', ');
            }

            if (!this.registeredHooks[hookName]) {
                return [];
            }

            return this.registeredHooks[hookName];
        },
        triggerHooks: function () {
            var hookName = arguments[0],
                originalData = arguments[1],
                hookArguments = Array.prototype.slice.call(arguments, 2);

            var data = this.getRegisteredHooks(hookName).reduce(function (currentData, hook) {
                if (Array.isArray(currentData)) {
                    currentData = [currentData];
                }
                var allParameters = [].concat(currentData).concat(hookArguments);
                return hook.apply(null, allParameters);
            }, originalData);

            return data;
        },
        htmlspecialcharsDecode: string => {
            const regex = new RegExp(Object.keys(SPECIAL_CHAR_DECODE_MAP).join('|'), 'g');
            return string.replace(regex, m => SPECIAL_CHAR_DECODE_MAP[m]);
        },
        htmlspecialcharsEncode: string => {
            const regex = new RegExp(`[${Object.keys(SPECIAL_CHAR_ENCODE_MAP).join('')}]`, 'g');
            return string.replace(regex, (m) => SPECIAL_CHAR_ENCODE_MAP[m]);
        }
    };

    const smartGroups = {
        isEnabled: () =>
            algoliaConfig.smartGroups?.enabled === true && !!algoliaConfig.smartGroups?.compositionId,

        getCompositionId: () => algoliaConfig.smartGroups.compositionId,

        getIndexBySorting: (sorting) => {
            let index = algoliaConfig.indexName + '_products';
            $.each(algoliaConfig.smartGroups.sortings, function (i, configSorting) {
                if (configSorting.label === sorting) {
                    index = configSorting.strategy;
                }
            });

            return index;
        },

        getSortingByIndex: (index) => {
            let sorting = algoliaConfig.translations.relevance;
            $.each(algoliaConfig.smartGroups.sortings, function (i, configSorting) {
                if (configSorting.strategy === index) {
                    sorting = configSorting.label;
                }
            });

            return sorting;
        },
    };

    // The url is now rendered as follows : http://website.com?q=searchquery&facet1=value&facet2=value1~value2
    // "?" and "&" are used to be fetched easily inside Magento for the backend rendering
    // Multivalued facets use "~" as separator
    // Targeted index is defined by sortBy parameter
    const routing = {
        router: instantsearch.routers.history({
            parseURL: function (qsObject) {
                var location = qsObject.location,
                    qsModule = qsObject.qsModule;
                const queryString = location.hash ? location.hash : location.search;
                return qsModule.parse(queryString.slice(1))
            },
            createURL: function (qsObject) {
                var qsModule = qsObject.qsModule,
                    routeState = qsObject.routeState,
                    location = qsObject.location;
                const protocol = location.protocol,
                    hostname = location.hostname,
                    port = location.port ? location.port : '',
                    pathname = location.pathname,
                    hash = location.hash;

                const queryString = qsModule.stringify(routeState);
                const portWithPrefix = port === '' ? '' : ':' + port;
                // IE <= 11 has no location.origin or buggy. Therefore we don't rely on it
                if (!routeState || Object.keys(routeState).length === 0) {
                    return protocol + '//' + hostname + portWithPrefix + pathname;
                } else {
                    if (queryString && queryString != 'q=__empty__') {
                        return protocol + '//' + hostname + portWithPrefix + pathname + '?' + queryString;
                    } else {
                        return protocol + '//' + hostname + portWithPrefix + pathname;
                    }
                }
            },
        }),
        stateMapping: {
            // Reference refreshed at call time by instantsearch.js:getRoutingConfig() to support mixins
            smartGroups,

            fetchSortingValueFromUiState: function(uiStateProductIndex) {
                return algoliaConfig.smartGroups.enabled ?
                    smartGroups.getIndexBySorting(algoliaParamsManager.getSortingValueFromUiState(uiStateProductIndex)):
                    algoliaParamsManager.getSortingValueFromUiState(uiStateProductIndex);
            },

            fetchSortingFromRoute: function(routeParameters) {
                return algoliaConfig.smartGroups.enabled ?
                    smartGroups.getSortingByIndex(algoliaParamsManager.getSortingFromRoute(routeParameters)):
                    algoliaParamsManager.getSortingFromRoute(routeParameters);
            },

            // Key under which InstantSearch stores the product results in uiState
            getUiStateIndexKey: function () {
                return this.smartGroups.isEnabled()
                    ? this.smartGroups.getCompositionId()
                    : algoliaConfig.indexName + '_products';
            },
            stateToRoute: function (uiState) {
                var productIndexName = this.getUiStateIndexKey();
                var uiStateProductIndex = uiState[productIndexName] || {};
                var routeParameters = {};
                if (algoliaConfig.isCategoryPage) {
                    routeParameters['q'] = uiState[productIndexName].query;
                } else if (algoliaConfig.isLandingPage) {
                    routeParameters['q'] = uiState[productIndexName].query || algoliaConfig.landingPage.query || '__empty__';
                } else {
                    routeParameters['q'] = uiState[productIndexName].query || algoliaConfig.request.query || '__empty__';
                }
                if (algoliaConfig.facets) {
                    for (var i = 0; i < algoliaConfig.facets.length; i++) {
                        var currentFacet = algoliaConfig.facets[i];
                        // Handle refinement facets
                        if (currentFacet.attribute != 'categories' && (currentFacet.type == 'conjunctive' || currentFacet.type == 'disjunctive')) {
                            routeParameters[currentFacet.attribute] = (uiStateProductIndex.refinementList &&
                                uiStateProductIndex.refinementList[currentFacet.attribute] &&
                                uiStateProductIndex.refinementList[currentFacet.attribute].join('~'));
                        }
                        // Handle categories
                        if (currentFacet.attribute == 'categories' && !algoliaConfig.isCategoryPage) {
                            routeParameters[algoliaParamsManager.getCategoryParam()] =
                                uiStateProductIndex.hierarchicalMenu?.[currentFacet.attribute + '.level0']?.join('~');
                        }
                        // Handle sliders
                        if (currentFacet.type == 'slider' || currentFacet.type == 'priceRanges') {
                            // InstantSearch always updates the original routing parameter (ex: price.USD.default)
                            routeParameters[currentFacet.attribute] = uiStateProductIndex?.range?.[currentFacet.attribute];
                        }
                    }
                }

                routeParameters[algoliaParamsManager.getSortingParam()] =
                    this.fetchSortingValueFromUiState(uiStateProductIndex) !==  algoliaConfig.indexName + '_products'?
                        this.fetchSortingValueFromUiState(uiStateProductIndex) :
                        '';

                routeParameters[algoliaParamsManager.getPagingParam()] = uiStateProductIndex.page;

                return routeParameters;
            },
            routeToState: function (routeParameters) {
                var productIndexName = this.getUiStateIndexKey();
                var uiStateProductIndex = {}

                uiStateProductIndex['query'] = routeParameters.q == '__empty__' ? '' : routeParameters.q;
                if (algoliaConfig.isLandingPage && typeof uiStateProductIndex['query'] === 'undefined' && algoliaConfig.landingPage.query != '') {
                    uiStateProductIndex['query'] = algoliaConfig.landingPage.query;
                }

                var landingPageConfig = algoliaConfig.isLandingPage && algoliaConfig.landingPage.configuration ?
                    JSON.parse(algoliaConfig.landingPage.configuration) :
                    {};

                uiStateProductIndex['refinementList'] = {};
                uiStateProductIndex['hierarchicalMenu'] = {};
                uiStateProductIndex['range'] = {};
                if (algoliaConfig.facets) {
                    for (var i = 0; i < algoliaConfig.facets.length; i++) {
                        var currentFacet = algoliaConfig.facets[i];
                        // Handle refinement facets
                        if (currentFacet.attribute != 'categories' && (currentFacet.type == 'conjunctive' || currentFacet.type == 'disjunctive')) {
                            uiStateProductIndex['refinementList'][currentFacet.attribute] = routeParameters[currentFacet.attribute] && routeParameters[currentFacet.attribute].split('~');
                            if (algoliaConfig.isLandingPage &&
                                typeof uiStateProductIndex['refinementList'][currentFacet.attribute] === 'undefined' &&
                                currentFacet.attribute in landingPageConfig) {
                                uiStateProductIndex['refinementList'][currentFacet.attribute] = landingPageConfig[currentFacet.attribute].split('~');
                            }
                        }
                        // Handle categories facet
                        if (currentFacet.attribute == 'categories' && !algoliaConfig.isCategoryPage) {
                            uiStateProductIndex['hierarchicalMenu']['categories.level0'] = routeParameters[algoliaParamsManager.getCategoryParam()]?.split(algoliaConfig.routing.categoryRouteDelimiter);
                            if (algoliaConfig.isLandingPage &&
                                typeof uiStateProductIndex['hierarchicalMenu']['categories.level0'] === 'undefined' &&
                                'categories.level0' in landingPageConfig) {
                                uiStateProductIndex['hierarchicalMenu']['categories.level0'] = landingPageConfig['categories.level0'].split(algoliaConfig.instant.categorySeparator);
                            }
                        }
                        if (currentFacet.attribute == 'categories' && algoliaConfig.isCategoryPage) {
                            uiStateProductIndex['hierarchicalMenu']['categories.level0'] = [algoliaConfig.request.path];
                        }
                        // Handle sliders
                        if (currentFacet.type == 'slider' || currentFacet.type == 'priceRanges') {
                            var currentFacetAttribute = currentFacet.attribute;

                            // Guard against prototype pollution
                            if (Object.hasOwn(Object.prototype, currentFacetAttribute)) {
                                continue;
                            }

                            // eslint-disable-next-line security/detect-object-injection
                            uiStateProductIndex['range'][currentFacetAttribute] =
                                algoliaParamsManager.getPriceParamValue(currentFacetAttribute, routeParameters);

                            if (algoliaConfig.isLandingPage &&
                                typeof uiStateProductIndex['range'][currentFacetAttribute] === 'undefined' &&
                                currentFacetAttribute in landingPageConfig) {

                                var facetValue = '';
                                if (typeof landingPageConfig[currentFacetAttribute]['>='] !== "undefined") {
                                    facetValue = landingPageConfig[currentFacetAttribute]['>='][0];
                                }
                                facetValue += algoliaParamsManager.getPriceSeparator();
                                if (typeof landingPageConfig[currentFacetAttribute]['<='] !== "undefined") {
                                    facetValue += landingPageConfig[currentFacetAttribute]['<='][0];
                                }
                                uiStateProductIndex['range'][currentFacetAttribute] = facetValue;
                            }
                        }
                    }

                }

                uiStateProductIndex['sortBy'] = this.fetchSortingFromRoute(routeParameters);
                uiStateProductIndex['page'] = routeParameters[algoliaParamsManager.getPagingParam()];

                var uiState = {};
                uiState[productIndexName] = uiStateProductIndex;
                return uiState;
            }
        }
    };

    const utils = {
        isMobileUserAgent: () => {
            const mobileRegex = /android|webos|iphone|ipad|ipod|blackberry|iemobile|opera mini|mobile/i;
            return mobileRegex.test(navigator.userAgent);
        },

        isTouchDevice: () => {
            return 'ontouchstart' in window || navigator.maxTouchPoints > 0;
        },

    };

    const legacyGlobalFunctions = {
        isMobile: () => {
            return utils.isMobileUserAgent() || utils.isTouchDevice();
        },

        getCookie: (name) => {
            let cookie, i;

            const cookieName = name + "=",
                cookieArr = document.cookie.split(';');

            for (i = 0; i < cookieArr.length; i++) {
                cookie = cookieArr[i];

                while (cookie.charAt(0) === ' ') {
                    cookie = cookie.substring(1, cookie.length);
                }

                if (cookie.indexOf(cookieName) === 0) {
                    return cookie.substring(cookieName.length, cookie.length);
                }
            }

            return "";
        },

        // @deprecated This function will be removed from this module in v3.17
        // This global function is highly specific to InstantSearch and has never been used for anything else
        // It will be relocated to the algoliaInstantSearch lib
        transformHit: (hit, price_key, helper) => {
            if (Array.isArray(hit.categories))
                hit.categories = hit.categories.join(', ');

            if (hit._highlightResult.categories_without_path && Array.isArray(hit.categories_without_path)) {
                hit.categories_without_path = $.map(hit._highlightResult.categories_without_path, function (category) {
                    return category.value;
                });

                hit.categories_without_path = hit.categories_without_path.join(', ');
            }

            var matchedColors = [];

            if (helper && algoliaConfig.useAdaptiveImage === true) {
                if (hit.images_data && helper.state.facetsRefinements.color) {
                    matchedColors = helper.state.facetsRefinements.color.slice(0); // slice to clone
                }

                if (hit.images_data && helper.state.disjunctiveFacetsRefinements.color) {
                    matchedColors = helper.state.disjunctiveFacetsRefinements.color.slice(0); // slice to clone
                }
            }

            if (Array.isArray(hit.color)) {
                var colors = [];

                $.each(hit._highlightResult.color, function (i, color) {
                    if (color.matchLevel === undefined || color.matchLevel === 'none') {
                        return;
                    }

                    colors.push(color);

                    if (algoliaConfig.useAdaptiveImage === true) {
                        var matchedColor = color.matchedWords.join(' ');
                        if (hit.images_data && color.fullyHighlighted && color.fullyHighlighted === true) {
                            matchedColors.push(matchedColor);
                        }
                    }
                });

                hit._highlightResult.color = colors;
            } else {
                if (hit._highlightResult.color && hit._highlightResult.color.matchLevel === 'none') {
                    hit._highlightResult.color = {value: ''};
                }
            }

            if (algoliaConfig.useAdaptiveImage === true) {
                $.each(matchedColors, function (i, color) {
                    color = color.toLowerCase();

                    if (hit.images_data[color]) {
                        hit.image_url = hit.images_data[color];
                        hit.thumbnail_url = hit.images_data[color];

                        return false;
                    }
                });
            }

            if (hit._highlightResult.color && hit._highlightResult.color.value && hit.categories_without_path) {
                if (hit.categories_without_path.indexOf('<em>') === -1 && hit._highlightResult.color.value.indexOf('<em>') !== -1) {
                    hit.categories_without_path = '';
                }
            }

            if (Array.isArray(hit._highlightResult.name))
                hit._highlightResult.name = hit._highlightResult.name[0];

            if (Array.isArray(hit.price)) {
                hit.price = hit.price[0];
                if (hit['price'] !== undefined && price_key !== '.' + algoliaConfig.currencyCode + '.default' && hit['price'][algoliaConfig.currencyCode][price_key.substr(1) + '_formated'] !== hit['price'][algoliaConfig.currencyCode]['default_formated']) {
                    hit['price'][algoliaConfig.currencyCode][price_key.substr(1) + '_original_formated'] = hit['price'][algoliaConfig.currencyCode]['default_formated'];
                }

                if (hit['price'][algoliaConfig.currencyCode]['default_original_formated']
                    && hit['price'][algoliaConfig.currencyCode]['special_to_date']) {
                    var priceExpiration = hit['price'][algoliaConfig.currencyCode]['special_to_date'];

                    if (algoliaConfig.now > priceExpiration + 1) {
                        hit['price'][algoliaConfig.currencyCode]['default_formated'] = hit['price'][algoliaConfig.currencyCode]['default_original_formated'];
                        hit['price'][algoliaConfig.currencyCode]['default_original_formated'] = false;
                    }
                }
            }

            /* Added code to bind default bundle options for add to cart */
            if (hit.default_bundle_options) {
                var default_bundle_option = [];
                for (const property in hit.default_bundle_options) {
                    const optionsData = {
                        optionId: property,
                        selectionId : hit.default_bundle_options[property]
                    }
                    default_bundle_option.push(optionsData);
                }
                hit._highlightResult.default_bundle_options = default_bundle_option;
            }

            // Add to cart parameters
            var action = algoliaConfig.instant.addToCartParams.action + 'product/' + hit.objectID + '/';

            algoliaConfig.instant.addToCartParams.formKey = getCookie('form_key');

            hit.addToCart = {
                'action': action,
                'redirectUrlParam': algoliaConfig.instant.addToCartParams.redirectUrlParam,
                'uenc': algoliaBase64.mageEncode(action),
                'formKey': algoliaConfig.instant.addToCartParams.formKey
            };

            if (hit.__queryID) {

                hit.urlForInsights = hit.url;

                if (algoliaConfig.ccAnalytics.enabled
                    && algoliaConfig.ccAnalytics.conversionAnalyticsMode !== 'disabled') {
                    var insightsDataUrlString = $.param({
                        queryID: hit.__queryID,
                        objectID: hit.objectID,
                        indexName: hit.__indexName
                    });
                    if (hit.url.indexOf('?') > -1) {
                        hit.urlForInsights += '&' + insightsDataUrlString;
                    } else {
                        hit.urlForInsights += '?' + insightsDataUrlString;
                    }
                }
            }

            return hit;
        },

        createISWidgetContainer: (attributeName) => {
            const div = document.createElement('div');
            div.className = 'is-widget-container-' + attributeName.split('.').join('_');
            div.dataset.attr = attributeName;
            return div;
        }
    };

    if (USE_GLOBALS) {
        Object.assign(
            window,
            {
                algolia,
                routing
            },
            legacyGlobalFunctions
        );
    }

    return {
        ...algolia,
        routing,
        smartGroups,
        ...utils,
        ...legacyGlobalFunctions
    };

});
