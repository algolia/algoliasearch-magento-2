import { defineConfig } from 'vitest/config';
import { amdPlugin } from './Test/Js/support/amd-plugin.js';

export default defineConfig({
    plugins: [amdPlugin()],
    test: {
        environment: 'jsdom',
        include: ['Test/Js/**/*.test.js'],
        setupFiles: ['Test/Js/support/setup.js'],
        restoreMocks: true,
        coverage: {
            provider: 'v8',
            include: [
                'view/frontend/web/js/*.js',
                'view/frontend/web/js/internals/*.js',
            ],
            exclude: ['**/*.min.js'],
        },
    },
});
