import { beforeEach, describe, expect, test } from 'vitest';
import { setConfig } from '../support/algolia-config.js';
import { createInstantSearchContext } from '../support/instantsearch-context.js';

describe('instantsearch › refinements', () => {
    let component;

    beforeEach(async () => {
        setConfig();
        document.body.innerHTML = '';
        window.location.hash = '';
        ({ component } = await createInstantSearchContext());
    });

    describe('refinements', () => {
        test('getCurrentRefinementsAttributes maps the facets to refinement attributes', () => {
            setConfig({
                facets: [
                    { attribute: 'color', label: 'Colour' },
                    { attribute: 'categories' },
                    { attribute: 'price' },
                ],
            });

            expect(component.getCurrentRefinementsAttributes()).toEqual([
                { name: 'color', label: 'Colour' },
                { name: 'categories.level0', label: 'categories' },
                { name: 'price.USD.default', label: 'price' },
            ]);
        });

        test('configureRefinements adds the current and clear refinements widgets', () => {
            setConfig({ facets: [{ attribute: 'color' }] });

            const configuration = component.configureRefinements({});

            expect(configuration.currentRefinements.container).toBe('#current-refinements');
            expect(configuration.clearRefinements.container).toBe('#clear-refinements');
        });

        test('current refinements include every attribute outside of category pages', () => {
            const attributes = [{ name: 'color', label: 'Colour' }, { name: 'categories.level0', label: 'Cat' }];

            const widget = component.getCurrentRefinementsWidget(attributes);

            expect(widget.includedAttributes).toEqual(['color', 'categories.level0']);
        });

        test('current refinements leave a hole for the categories attribute on a category page', () => {
            setConfig({ isCategoryPage: true });
            const attributes = [{ name: 'color', label: 'Colour' }, { name: 'categories.level0', label: 'Cat' }];

            const widget = component.getCurrentRefinementsWidget(attributes);

            // CHARACTERIZATION: encodes current behavior, needs confirmation
            // map() returns undefined (not a filtered list) for the excluded categories attribute
            expect(widget.includedAttributes).toEqual(['color', undefined]);
        });

        test('transformItems relabels refinements and keeps only the last hierarchical level', () => {
            const attributes = [{ name: 'categories.level0', label: 'Category' }];
            const items = [{
                attribute: 'categories.level0',
                refinements: [{ type: 'hierarchical', label: 'Men /// Shoes', value: 'Men /// Shoes' }],
            }];

            const [item] = component.getCurrentRefinementsWidget(attributes).transformItems(items);

            expect(item.label).toBe('Category');
            expect(item.refinements[0].label).toBe('Shoes');
        });

        test('transformItems does not expose the category root on a category page', () => {
            setConfig({ isCategoryPage: true, request: { path: 'Men' } });
            const attributes = [{ name: 'categories.level0', label: 'Category' }];
            const items = [{ attribute: 'categories.level0', refinements: [{ type: 'hierarchical', label: 'Men', value: 'Men' }] }];

            expect(component.getCurrentRefinementsWidget(attributes).transformItems(items)).toEqual([]);
        });

        test('transformItems returns unknown attributes untouched', () => {
            const items = [{ attribute: 'other', refinements: [] }];

            expect(component.getCurrentRefinementsWidget([]).transformItems(items)).toEqual(items);
        });

        test('clear refinements exclude the categories attribute on a category page', () => {
            setConfig({ isCategoryPage: true });
            const attributes = [{ name: 'color', label: 'Colour' }, { name: 'categories.level0', label: 'Cat' }];

            expect(component.getClearRefinementsWidget(attributes).includedAttributes).toEqual(['color', undefined]);
        });

        test('clear refinements relabel the items', () => {
            const attributes = [{ name: 'color', label: 'Colour' }];

            const [item] = component.getClearRefinementsWidget(attributes).transformItems([{ attribute: 'color' }]);

            expect(item.label).toBe('Colour');
        });
    });
});
