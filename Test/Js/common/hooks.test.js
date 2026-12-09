import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FACETS, createCommon, clearCookies } from '../support/common-context.js';
import { setConfig } from '../support/algolia-config.js';

describe('internals/common › hooks', () => {
    let common;

    beforeEach(async () => {
        setConfig({ facets: FACETS });
        common = await createCommon();
    });

    afterEach(() => {
        clearCookies();
    });

    describe('hooks', () => {
        test('registerHook rejects unknown hook names and lists the allowed ones', () => {
            let thrown;
            try {
                common.registerHook('notAHook', () => {});
            } catch (error) {
                thrown = error;
            }

            expect(thrown).toContain('Hook "notAHook" cannot be defined');
            expect(thrown).toContain('beforeInstantsearchInit');
        });

        test('getRegisteredHooks rejects unknown hook names', () => {
            expect(() => common.getRegisteredHooks('notAHook')).toThrow();
        });

        test('getRegisteredHooks is empty for a hook nobody registered', () => {
            expect(common.getRegisteredHooks('afterInstantsearchStart')).toEqual([]);
        });

        test('registerHook warns when the hook is deprecated', () => {
            const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

            common.registerHook('beforeAutocompleteSources', (sources) => sources);

            expect(warn).toHaveBeenCalledWith(expect.stringContaining('beforeAutocompleteSources has been deprecated'));
        });

        test('triggerHooks returns the original data when no hook is registered', () => {
            const data = { a: 1 };

            expect(common.triggerHooks('beforeInstantsearchInit', data)).toBe(data);
        });

        test('triggerHooks pipes the data through every hook in registration order', () => {
            common.registerHook('beforeInstantsearchInit', (options) => ({ ...options, first: true }));
            common.registerHook('beforeInstantsearchInit', (options) => ({ ...options, second: options.first }));

            expect(common.triggerHooks('beforeInstantsearchInit', { base: 1 }))
                .toEqual({ base: 1, first: true, second: true });
        });

        test('triggerHooks forwards the extra arguments to each hook', () => {
            const hook = vi.fn((data) => data);
            common.registerHook('afterInstantsearchStart', hook);

            common.triggerHooks('afterInstantsearchStart', 'data', 'extra1', 'extra2');

            expect(hook).toHaveBeenCalledWith('data', 'extra1', 'extra2');
        });

        test('triggerHooks hands array data to the hook as a single argument', () => {
            const hook = vi.fn((sources) => sources);
            common.registerHook('afterAutocompleteSources', hook);

            common.triggerHooks('afterAutocompleteSources', ['a', 'b'], 'extra');

            expect(hook).toHaveBeenCalledWith(['a', 'b'], 'extra');
        });
    });
});
