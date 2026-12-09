// Runtime counterpart of amd-plugin.js: normalises both `define(factory)` and `define(deps, factory)`.
globalThis.__amd = (depsOrFactory, maybeFactory) =>
    typeof depsOrFactory === 'function'
        ? { deps: [], factory: depsOrFactory }
        : { deps: depsOrFactory, factory: maybeFactory };
