import typescript from "@rollup/plugin-typescript";

// axios is a runtime dependency, not bundled — consumers install it via
// npm and Node resolves it at import time.
export default {
    input: "src/index.ts",
    external: ["axios"],
    output: [
        // ".cjs" (not ".js") is required because package.json has
        // "type": "module" — a ".js" file is always parsed as ESM, and a
        // CommonJS bundle inside it would crash on `require()`/`module.exports`.
        { file: "dist/index.cjs", format: "cjs", exports: "named" },
        { file: "dist/index.js", format: "es" },
    ],
    plugins: [typescript()],
};
