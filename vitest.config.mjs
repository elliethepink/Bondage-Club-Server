import { defineConfig } from "vitest/config";

export default defineConfig({
	test: {
		reporters: ["default", ["html", { outputDir: ".vitest" }]],
		coverage: {
			enabled: true,
			provider: "v8",
			include: ["app.js"],
			reportsDirectory: ".vitest/coverage",
			reporter: ["text", "html", "lcovonly"],
			reportOnFailure: true
		}
	}
});
