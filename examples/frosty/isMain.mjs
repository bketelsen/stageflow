import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

export function isMain(meta) {
  if (meta.main !== undefined) return meta.main;
  // Older Node versions resolve module URLs through symlinks but leave argv untouched.
  const entry = process.argv[1];
  if (!entry) return false;
  if (pathToFileURL(entry).href === meta.url) return true;
  try {
    return pathToFileURL(realpathSync(entry)).href === meta.url;
  } catch {
    return false;
  }
}
