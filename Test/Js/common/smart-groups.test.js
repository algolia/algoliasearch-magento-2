import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { FACETS, createCommon, clearCookies } from '../support/common-context.js';
import { setConfig } from '../support/algolia-config.js';

describe('internals/common › smart groups', () => {
    let common;

    beforeEach(async () => {
        setConfig({ facets: FACETS });
        common = await createCommon();
    });

    afterEach(() => {
        clearCookies();
    });

    describe('smartGroups', () => {
        test.each([
            ['enabled with a composition id', { enabled: true, compositionId: 'comp1___idx' }, true],
            ['enabled without a composition id', { enabled: true, compositionId: '' }, false],
            ['enabled with a null composition id', { enabled: true, compositionId: null }, false],
            ['disabled with a composition id', { enabled: false, compositionId: 'comp1___idx' }, false],
        ])('isEnabled is correct when %s', (_label, smartGroups, expected) => {
            setConfig({ smartGroups });

            expect(common.smartGroups.isEnabled()).toBe(expected);
        });

        test('isEnabled is false when the smartGroups config block is missing', () => {
            delete globalThis.algoliaConfig.smartGroups;

            expect(common.smartGroups.isEnabled()).toBe(false);
        });

        test('getCompositionId returns the configured composition id', () => {
            setConfig({ smartGroups: { enabled: true, compositionId: 'comp1___idx' } });

            expect(common.smartGroups.getCompositionId()).toBe('comp1___idx');
        });
    });

    describe('routing.stateMapping.getUiStateIndexKey', () => {
        test('is the products index when Smart Groups is disabled', () => {
            expect(common.routing.stateMapping.getUiStateIndexKey()).toBe('magento2_default_products');
        });

        test('is the composition id when Smart Groups is enabled', () => {
            setConfig({ smartGroups: { enabled: true, compositionId: 'comp1___idx' } });

            expect(common.routing.stateMapping.getUiStateIndexKey()).toBe('comp1___idx');
        });

        test('falls back to the products index when Smart Groups has no composition id', () => {
            setConfig({ smartGroups: { enabled: true, compositionId: '' } });

            expect(common.routing.stateMapping.getUiStateIndexKey()).toBe('magento2_default_products');
        });
    });
});
