import { defineConfig } from "tsdown";

export default defineConfig({
	entry: ["src/index.ts", "src/utils/funnel-steps.ts", "src/utils/timeout.ts"],
	format: ["esm"],
	dts: true,
	clean: true,
	outDir: "dist",
});
