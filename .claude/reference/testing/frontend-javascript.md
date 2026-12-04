# Frontend JavaScript Testing Guide

Covers the storefront scripts in `view/frontend/web/js` (`internals/common.js`, `instantsearch.js`, `autocomplete.js`, ...).
PHP tests follow [core.md](core.md) and the type guides - nothing in them applies here, except the `CHARACTERIZATION` rule.

## Tech Stack
- Vitest (jsdom environment) - config in `vitest.config.js`, dependencies in `package.json`
- No Magento environment needed: tests run from this checkout (`npm install` once, then `npm test`)
- Commands: `npm test`, `npm run test:watch`, `npm run coverage`, `npx vitest run <file>`, `npx vitest run -t "<test name>"`
- CI: the `frontend-tests` job in `.circleci/config.yml`

## Layout
Tests live in `Test/Js`, one folder per source file, one file per logical area:

```
Test/Js/
  common/            internals/common.js        (smart-groups, state-mapping, router, hooks, utilities, transform-hit)
  instantsearch/     instantsearch.js           (configuration, results-widgets, facets, refinements, custom-widgets, ...)
  autocomplete/      autocomplete.js            (bootstrap, options, sources, products-source, plugins, ...)
  support/           shared helpers (see below)
```
- Name files after the area they cover (`facets.test.js`), not after a method. Keep files small enough to read in one go.
- Shared setup goes in `support/*-context.js`, never copy-pasted between test files.
- New source file => new folder named after it.

## How the AMD files are loaded
The sources are RequireJS modules (`define([...deps], factory)`). Nothing in them is changed for testing:
- `support/amd-plugin.js` rewrites the leading `define(` into an ES default export `{deps, factory}` (line numbers preserved, so coverage stays accurate).
- `support/load-module.js` exposes `loadModule(path, mocks)`: it resolves dependencies, runs the factory and returns the module.
  - Dependencies resolve from: the `mocks` argument (keyed by the name used in the `define` list), then default stubs (`jquery`, `uiComponent`, `domReady!`, a few Magento modules), then the module's **real** files through the aliases of `view/frontend/requirejs-config.js`.
  - Algolia libs (`algoliaSearchLib`, `algoliaInstantSearchLib`, ...) and Magento core are never loaded for real: mock them or the loader throws a clear error.
- **The factory runs again on every call**, so module level state never leaks between tests. Load in `beforeEach`, never at file level.

## Test setup
Use the context helpers - they return the loaded component and all of its mocks:

```js
import { setConfig } from '../support/algolia-config.js';
import { createInstantSearchContext } from '../support/instantsearch-context.js';

describe('instantsearch › facets', () => {
    let component, common;

    beforeEach(async () => {
        setConfig();                 // BEFORE loading: some modules read config while being evaluated
        document.body.innerHTML = '';
        window.location.hash = '';
        ({ component, common } = await createInstantSearchContext());
    });
    ...
```
- `support/algolia-config.js`: `setConfig(overrides)` replaces the `algoliaConfig` global with a realistic baseline (shape of `Block/Configuration.php`) deep-merged with your overrides. Override only what the test cares about. Keep the baseline in sync with the PHP block when keys are added.
- `support/common-context.js`, `instantsearch-context.js`, `autocomplete-context.js`: `createCommon()`, `createInstantSearchContext()`, `createAutocompleteContext()`.
- Components extend `uiComponent`, which is stubbed as `{extend: o => o}`: the component is the plain object, call its methods directly (`component.getFacetConfig(...)`).
- To test a hook, register it on the same `common` instance the component uses (`common.registerHook(...)`), which is why contexts return `common`.
- Mock only the boundaries (libs, DOM-heavy collaborators); keep real the module's own collaborators (`common.js`, `params-manager.js`, `base64.js`).

## What to test
- Configuration builders: the option objects handed to InstantSearch / Autocomplete for each config combination (Smart Groups on/off, category page, landing page, dynamic facets, ...).
- Callbacks inside those objects (`transformItems`, `hidden`, `queryHook`, `onRedirect`, ...) - call them with realistic input.
- Hook points: the right hook fires, with the right payload, and its return value is used.
- Routing / URL state: `stateToRoute`, `routeToState`, round trips, `createURL`, `parseURL`.
- Branches driven by `algoliaConfig` and by data (empty results, missing keys, expired special price, ...).

## What NOT to test
- InstantSearch / Autocomplete library behavior, or that a widget factory was called with *every* option verbatim when nothing branches.
- Real rendering, layout, CSS, the first network search: that needs a browser (Playwright), not Vitest.
- Template markup in `view/frontend/web/js/template/**`.
- Private details of the AMD plumbing (`support/*`).

## Conventions and pitfalls
- Same rules as PHP: stubs by default, `vi.fn()` assertions only when the call is the behavior; `// CHARACTERIZATION: encodes current behavior, needs confirmation` on any test that pins behavior that looks unintended, and surface it in the summary (see [core.md](core.md)).
- **`this` binding**: `routing.stateMapping.stateToRoute/routeToState` rely on `this` being `stateMapping`. Always call them as methods (`common.routing.stateMapping.stateToRoute(...)`), never detached.
- **Module level constants** (e.g. `DEBOUNCE_MS`, `MIN_SEARCH_LENGTH_CHARS` in `autocomplete.js`) are read when the factory runs: call `setConfig()` *before* `createXContext()` and reload to change them.
- **Global state to reset**: `document.body`, `window.location.hash`, cookies (`clearCookies()`), jQuery handlers bound on `document` (`$(document).off('click')`), fake timers (`vi.useRealTimers()`), `window.ga`. `restoreMocks` is on, so `vi.spyOn` is restored automatically.
- **jsdom quirks**: `isMobile()` is true in jsdom (touch events exist) - spy on `common.isMobile` when it matters. `window.location.assign` cannot be spied on: assert what happens *around* the navigation.
- **Never put DOM event objects in `test.each` tables** (Vitest crashes formatting the title at collection time): pass factories (`() => new MouseEvent('click')`).
- `test.each` titles: prefer plain labels as the first column.
- After writing a suite, break one condition in the source on purpose and check a test fails (then `git checkout` the source): a suite that cannot fail is worthless.
