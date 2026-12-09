import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { FACETS, qsModule, fakeLocation, createCommon, clearCookies } from '../support/common-context.js';
import { setConfig } from '../support/algolia-config.js';

describe('internals/common › router', () => {
    let common;

    beforeEach(async () => {
        setConfig({ facets: FACETS });
        common = await createCommon();
    });

    afterEach(() => {
        clearCookies();
    });

    describe('routing.router', () => {
        test('parseURL reads the query string from location.search', () => {
            const location = fakeLocation({ search: '?q=shoes&page=2' });

            expect(common.routing.router.parseURL({ location, qsModule })).toEqual({ q: 'shoes', page: '2' });
        });

        test('parseURL prefers the hash when there is one', () => {
            const location = fakeLocation({ search: '?q=ignored', hash: '#q=from-hash' });

            expect(common.routing.router.parseURL({ location, qsModule })).toEqual({ q: 'from-hash' });
        });

        test.each([
            ['an empty route', {}, 'https://shop.test/catalogsearch/result/'],
            ['only the __empty__ query', { q: '__empty__' }, 'https://shop.test/catalogsearch/result/'],
            ['a real route', { q: 'shoes', page: '2' }, 'https://shop.test/catalogsearch/result/?q=shoes&page=2'],
        ])('createURL builds the expected URL for %s', (_label, routeState, expected) => {
            expect(common.routing.router.createURL({ qsModule, routeState, location: fakeLocation() })).toBe(expected);
        });

        test('createURL keeps a non default port', () => {
            const url = common.routing.router.createURL({
                qsModule,
                routeState: { q: 'shoes' },
                location: fakeLocation({ port: '8443' }),
            });

            expect(url).toBe('https://shop.test:8443/catalogsearch/result/?q=shoes');
        });
    });
});
