import { defineConfig } from "tsdown";

export default defineConfig({
    entry: ["src/index.ts"],
    format: ["esm", "cjs"],
    dts: true,
    platform: "node",
    target: "node22",
    deps: {
        alwaysBundle: ["@visorhq/contract"],
    },
});
