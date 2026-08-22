// .cjs extension is required because package.json has "type": "module" —
// Jest itself loads its config as CommonJS regardless of that setting.
/** @type {import('jest').Config} */
module.exports = {
    testEnvironment: "node",
    // Tests compile to CommonJS on the fly, independent of the ESM/CJS
    // dual build that rollup produces for consumers. This keeps Jest on
    // the boring, well-supported CJS test runner path.
    transform: {
        // moduleResolution must move to "node10" alongside "commonjs" —
        // the base tsconfig's "bundler" resolution is only valid with an
        // ESM module setting, which the CJS test runner can't use.
        "^.+\\.ts$": ["ts-jest", { tsconfig: { module: "commonjs", moduleResolution: "node10" } }],
    },
};
