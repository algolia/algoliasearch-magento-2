import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jquery from 'jquery';

const MODULE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const JS_ROOT = path.join(MODULE_ROOT, 'view/frontend/web/js');
const MAGENTO_PREFIX = 'Algolia_AlgoliaSearch/js/';

// Same aliases Magento's RequireJS uses (view/frontend/requirejs-config.js), read from the real file.
const { map: { '*': aliases }, paths } = new Function(
    `${fs.readFileSync(path.join(MODULE_ROOT, 'view/frontend/requirejs-config.js'), 'utf8')}; return config;`
)();

// Magento / third party dependencies every module may need and no test cares about
const defaultMocks = () => ({
    jquery,
    uiComponent: { extend: (definition) => definition },
    'domReady!': undefined,
    'Magento_PageCache/js/form-key-provider': {},
    'Magento_Catalog/js/price-utils': {},
});

const resolveAlias = (name) => {
    let resolved = name;
    for (let i = 0; i < 5 && (aliases[resolved] || paths[resolved]); i++) {
        resolved = aliases[resolved] ?? paths[resolved];
    }
    return resolved;
};

const toFile = (target) =>
    target.startsWith(MAGENTO_PREFIX) ? path.join(JS_ROOT, `${target.slice(MAGENTO_PREFIX.length)}.js`) : null;

/**
 * Load one of the module's AMD files the way RequireJS would, with a fresh factory run on every call
 * (so module level state never leaks between tests).
 *
 * Dependencies resolve, in order, from: `mocks` (by the name used in the define() list), the default
 * Magento stubs, then the module's own real files through the RequireJS aliases. Anything else
 * (Algolia libs, Magento core) must be mocked explicitly.
 *
 * @param {string} modulePath path relative to view/frontend/web/js, without extension (e.g. 'internals/common')
 * @param {Record<string, any>} mocks
 */
export async function loadModule(modulePath, mocks = {}) {
    const registry = { ...defaultMocks(), ...mocks };
    const instances = new Map();

    const instantiate = async (file) => {
        if (instances.has(file)) {
            return instances.get(file);
        }
        const definition = (await import(/* @vite-ignore */ file)).default;
        if (!definition) {
            // Not an AMD module (e.g. hooks.js only contains comments): RequireJS would load it for its side effects
            instances.set(file, undefined);
            return undefined;
        }
        const { deps, factory } = definition;
        const args = await Promise.all(deps.map(resolveDependency));
        const instance = factory(...args);
        instances.set(file, instance);
        return instance;
    };

    const resolveDependency = async (name) => {
        if (name in registry) {
            return registry[name];
        }
        const file = toFile(resolveAlias(name));
        if (file && fs.existsSync(file) && !file.endsWith('.min.js')) {
            return instantiate(file);
        }
        throw new Error(`loadModule: dependency "${name}" is not available, please pass it in the mocks`);
    };

    return instantiate(path.join(JS_ROOT, `${modulePath}.js`));
}
