import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { FACETS, createCommon, clearCookies } from '../support/common-context.js';
import { setConfig } from '../support/algolia-config.js';

describe('internals/common › utilities', () => {
    let common;

    beforeEach(async () => {
        setConfig({ facets: FACETS });
        common = await createCommon();
    });

    afterEach(() => {
        clearCookies();
    });

    describe('html special chars helpers', () => {
        const raw = `<a href="x" title='y'>Tom & Jerry</a>`;
        const encoded = '&lt;a href=&quot;x&quot; title=&#039;y&#039;&gt;Tom &amp; Jerry&lt;/a&gt;';

        test('htmlspecialcharsEncode escapes the special characters', () => {
            expect(common.htmlspecialcharsEncode(raw)).toBe(encoded);
        });

        test('htmlspecialcharsDecode reverses the encoding', () => {
            expect(common.htmlspecialcharsDecode(encoded)).toBe(raw);
        });
    });

    describe('utilities', () => {
        test('getCookie returns the value of an existing cookie', () => {
            document.cookie = 'other=1';
            document.cookie = 'form_key=abc123';

            expect(common.getCookie('form_key')).toBe('abc123');
        });

        test('getCookie returns an empty string for an unknown cookie', () => {
            expect(common.getCookie('missing')).toBe('');
        });

        test('isMobileUserAgent detects mobile user agents', () => {
            const userAgent = vi.spyOn(navigator, 'userAgent', 'get');

            userAgent.mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)');
            expect(common.isMobileUserAgent()).toBe(true);

            userAgent.mockReturnValue('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/120');
            expect(common.isMobileUserAgent()).toBe(false);
        });

        test('createISWidgetContainer builds a container named after the attribute', () => {
            const container = common.createISWidgetContainer('price.USD.default');

            expect(container.className).toBe('is-widget-container-price_USD_default');
            expect(container.dataset.attr).toBe('price.USD.default');
        });
    });
});
