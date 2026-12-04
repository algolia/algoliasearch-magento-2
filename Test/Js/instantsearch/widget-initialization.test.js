import { beforeEach, describe, expect, test, vi } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createInstantSearchContext } from '../support/instantsearch-context.js';

describe('instantsearch › widget initialization', () => {
    let component, common, lib;

    beforeEach(async () => {
        setConfig();
        document.body.innerHTML = '';
        window.location.hash = '';
        ({ component, common, lib } = await createInstantSearchContext());
    });

    describe('widget initialization', () => {
        const search = () => ({ addWidgets: vi.fn(), addWidget: vi.fn() });

        test('addWidget adds custom widgets as is', () => {
            const instance = search();

            component.addWidget(instance, 'custom', { custom: true });

            expect(instance.addWidgets).toHaveBeenCalledWith([{ custom: true }]);
        });

        test('addWidget instantiates the matching InstantSearch widget', () => {
            const instance = search();

            component.addWidget(instance, 'hits', { container: '#c' });

            expect(lib.widgets.hits).toHaveBeenCalledWith({ container: '#c' });
            expect(instance.addWidgets).toHaveBeenCalledWith([{ widget: 'hits', config: { container: '#c' } }]);
        });

        test('addWidget defers eligible facet widgets when dynamic facets are enabled', () => {
            setConfig({ instant: { isDynamicFacetsEnabled: true } });
            const instance = search();

            component.addWidget(instance, 'refinementList', { attribute: 'color' });

            expect(instance.addWidgets).not.toHaveBeenCalled();
            expect(component.dynamicWidgets).toEqual([{ attribute: 'color', type: 'refinementList' }]);
        });

        test('addWidget still adds non facet widgets directly when dynamic facets are enabled', () => {
            setConfig({ instant: { isDynamicFacetsEnabled: true } });
            const instance = search();

            component.addWidget(instance, 'hits', {});

            expect(instance.addWidgets).toHaveBeenCalled();
            expect(component.dynamicWidgets).toEqual([]);
        });

        test.each([
            ['refinementList', true],
            ['hierarchicalMenu', true],
            ['rangeSlider', true],
            ['hits', false],
            ['pagination', false],
        ])('isDynamicFacetsEligible(%s) is %s', (type, expected) => {
            expect(component.isDynamicFacetsEligible(type)).toBe(expected);
        });

        test('getConfiguredWidget panelizes the widget and strips the panel options from its config', () => {
            const widget = vi.fn((config) => ({ widget: true, config }));

            const configured = component.getConfiguredWidget(widget, { attribute: 'color', panelOptions: { hidden: true } });

            expect(lib.widgets.panel).toHaveBeenCalledWith({ hidden: true });
            expect(configured.config).toEqual({ attribute: 'color' });
        });

        test('getConfiguredWidget does not panelize widgets without panel options', () => {
            const widget = vi.fn(() => 'plain');

            expect(component.getConfiguredWidget(widget, { attribute: 'color' })).toBe('plain');
            expect(lib.widgets.panel).not.toHaveBeenCalled();
        });

        test('initializeDynamicWidgets wraps the deferred widgets in a dynamicWidgets widget', () => {
            component.dynamicWidgets = [{ attribute: 'color', type: 'refinementList' }];
            const instance = search();

            component.initializeDynamicWidgets(instance);

            const { container, widgets } = lib.widgets.dynamicWidgets.mock.calls[0][0];
            expect(container).toBe('#instant-search-facets-container');
            expect(widgets[0]('#facet-container')).toEqual({
                widget: 'refinementList',
                config: { attribute: 'color', container: '#facet-container' },
            });
            expect(instance.addWidget).toHaveBeenCalled();
        });

        test('initializeWidgets lets the beforeWidgetInitialization hook alter the configuration', () => {
            const instance = search();
            common.registerHook('beforeWidgetInitialization', (configuration) => ({ ...configuration, hits: { container: '#hooked' } }));

            component.initializeWidgets(instance, { hits: { container: '#original' } });

            expect(lib.widgets.hits).toHaveBeenCalledWith({ container: '#hooked' });
        });

        test('initializeWidgets adds every widget of an array configuration', () => {
            const instance = search();

            component.initializeWidgets(instance, { refinementList: [{ attribute: 'a' }, { attribute: 'b' }] });

            expect(lib.widgets.refinementList).toHaveBeenCalledTimes(2);
        });

        test('initializeWidgets initializes the dynamic widgets once some have been deferred', () => {
            setConfig({ instant: { isDynamicFacetsEnabled: true } });
            const instance = search();

            component.initializeWidgets(instance, { refinementList: [{ attribute: 'a' }] });

            expect(lib.widgets.dynamicWidgets).toHaveBeenCalledTimes(1);
        });
    });

    describe('getAllWidgetConfiguration', () => {
        beforeEach(() => {
            vi.spyOn(component, 'getTemplateContentsFromDOM').mockReturnValue('<template/>');
            document.body.innerHTML = '<div id="instant-search-facets-container"></div>';
        });

        test('builds the base set of widgets', () => {
            const configuration = component.getAllWidgetConfiguration({ helper: {} }, { process: vi.fn() });

            expect(Object.keys(configuration)).toEqual(expect.arrayContaining([
                'configure', 'custom', 'stats', 'sortBy', 'queryRuleCustomData',
                'hits', 'pagination', 'currentRefinements', 'clearRefinements',
            ]));
            expect(configuration).not.toHaveProperty('searchBox');
            expect(configuration).not.toHaveProperty('analytics');
        });

        test('adds the search box and analytics widgets only when enabled', () => {
            setConfig({ instant: { isSearchBoxEnabled: true }, analytics: { enabled: true } });

            const configuration = component.getAllWidgetConfiguration({ helper: {} }, { process: vi.fn() });

            expect(configuration).toHaveProperty('searchBox');
            expect(configuration).toHaveProperty('analytics');
        });
    });

    describe('startInstantSearch', () => {
        test('runs the hooks around the start and flags the component as started', () => {
            const calls = [];
            const instance = { start: vi.fn(() => calls.push('start')) };
            common.registerHook('beforeInstantsearchStart', (search) => { calls.push('before'); return search; });
            common.registerHook('afterInstantsearchStart', (search) => { calls.push('after'); return search; });

            component.startInstantSearch(instance);

            expect(calls).toEqual(['before', 'start', 'after']);
            expect(component.isStarted).toBe(true);
        });

        test('does nothing once started', () => {
            const instance = { start: vi.fn() };

            component.startInstantSearch(instance);
            component.startInstantSearch(instance);

            expect(instance.start).toHaveBeenCalledTimes(1);
        });
    });
});
