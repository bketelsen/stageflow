import { copyFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
for (const file of ["update/detachedUpdater.mjs", "runstore/sqlite/verifyTable.mjs"]) {
  const dest = path.join(root, "dist", file);
  mkdirSync(path.dirname(dest), { recursive: true });
  copyFileSync(path.join(root, "src", file), dest);
}
