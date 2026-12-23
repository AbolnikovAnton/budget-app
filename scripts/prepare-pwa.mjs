import { readFile, writeFile, copyFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
const template = await readFile(new URL("./sw-template.js", import.meta.url), "utf8");
await writeFile(new URL("../public/sw.js", import.meta.url), template.replace("__BUILD__", randomBytes(12).toString("hex")));

await copyFile(new URL("../lib/sync-runtime.mjs", import.meta.url), new URL("../public/sync-runtime.mjs", import.meta.url));

await copyFile(new URL("../lib/validation.mjs", import.meta.url), new URL("../public/validation.mjs", import.meta.url));

await copyFile(new URL("../lib/web-compat.mjs", import.meta.url), new URL("../public/web-compat.mjs", import.meta.url));
