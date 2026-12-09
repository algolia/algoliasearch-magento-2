// Turns the module's AMD files (`define([...deps], factory)`) into ES modules whose default export is
// `{deps, factory}`, so Vitest can import them (and measure their coverage) without touching the sources.
// Replacement is done in place to keep line numbers intact.
const AMD_SOURCE = /\/view\/frontend\/web\/js\/(?!lib\/)[^?]+\.js$/;
const LEADING_DEFINE = /^(\s*)define\(/;

export function amdPlugin() {
    return {
        name: 'algolia-amd',
        enforce: 'pre',
        transform(code, id) {
            const file = id.split('?')[0];
            if (!AMD_SOURCE.test(file) || file.endsWith('.min.js') || !LEADING_DEFINE.test(code)) {
                return null;
            }
            return {
                code: code.replace(LEADING_DEFINE, '$1export default globalThis.__amd('),
                map: null,
            };
        },
    };
}
