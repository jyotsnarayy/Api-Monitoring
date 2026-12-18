import { copyFile, mkdir } from "node:fs/promises";

await mkdir(new URL("./", import.meta.url), { recursive: true });
await copyFile(new URL("../../script/002-analytics.sql", import.meta.url), new URL("./002-analytics.sql", import.meta.url));
