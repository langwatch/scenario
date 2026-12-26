import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/integrations/vitest/*.ts", "src/integrations/eve/index.ts"],
  format: ["cjs", "esm"],
  dts: true,
  clean: true,
  external: ["vitest", "@langwatch/scenario"],
  splitting: false,
  onSuccess:
    "node -e \"require('fs').cpSync('src/voice/assets', 'dist/voice/assets', { recursive: true })\"",
});
