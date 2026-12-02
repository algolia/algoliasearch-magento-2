import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import $ from 'jquery';
import { setConfig } from '../support/algolia-config.js';
import { createAutocompleteContext } from '../support/autocomplete-context.js';

describe('autocomplete › click tracking', () => {
    let component, insights;

    // Module level constants (debounce delay, min chars) are read when the module is evaluated
    const init = async (overrides = {}) => {
        setConfig(overrides);
        ({ component, insights } = await createAutocompleteContext());
    };

    beforeEach(async () => {
        document.body.innerHTML = '';
        await init();
    });

    afterEach(() => {
        $(document).off('click');
    });

    describe('trackClicks', () => {
        const hitElement = () => {
            document.body.innerHTML = `<a class="algoliasearch-autocomplete-hit"
                data-objectId="42" data-index="idx" data-queryId="q1" data-position="2"></a>`;
            return document.querySelector('.algoliasearch-autocomplete-hit');
        };

        test('does not listen to clicks without conversion analytics', () => {
            component.trackClicks();

            hitElement().click();

            expect(insights.trackClick).not.toHaveBeenCalled();
        });

        test('tracks a click on a hit once', () => {
            setConfig({ ccAnalytics: { enabled: true } });
            component.trackClicks();
            const element = hitElement();

            element.click();
            element.click();

            expect(insights.initializeAnalytics).toHaveBeenCalledTimes(1);
            expect(insights.buildEventData).toHaveBeenCalledWith('Clicked', '42', 'idx', '2', 'q1');
            expect(insights.trackClick).toHaveBeenCalledTimes(1);
            expect(element.getAttribute('data-clicked')).toBe('true');
        });

        test('waits for the cookie consent before tracking when cookie restriction is on', () => {
            setConfig({ ccAnalytics: { enabled: true }, cookieConfiguration: { cookieRestrictionModeEnabled: true } });
            component.trackClicks();

            hitElement().click();

            expect(insights.trackClick).not.toHaveBeenCalled();

            document.cookie = 'consent=1';
            hitElement().click();

            expect(insights.trackClick).toHaveBeenCalledTimes(1);
        });
    });
});
