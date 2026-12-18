import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL(".", import.meta.url));
const nextConfig = {
  output: "standalone",
  outputFileTracingRoot: root,
  turbopack: { root },
  poweredByHeader: false,
};
export default nextConfig;
