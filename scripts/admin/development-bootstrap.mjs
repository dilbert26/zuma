// Preload privado del proceso local: Next no carga .env.local ni la base original.
import { createRequire } from "node:module";
import path from "node:path";
const projectRequire = createRequire(path.join(process.cwd(), "package.json"));
const filename = projectRequire.resolve("@next/env");
const original = projectRequire("@next/env");
projectRequire.cache[filename].exports = {
  ...original,
  loadEnvConfig: () => ({ combinedEnv: { ...process.env }, parsedEnv: {}, loadedEnvFiles: [] }),
};
