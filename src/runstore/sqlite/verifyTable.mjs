import { workerData } from "node:worker_threads";
import Database from "better-sqlite3";

const db = new Database(workerData, { readonly: true, fileMustExist: true });
try {
  if (db.pragma("quick_check", { simple: true }) !== "ok") throw new Error("Table database failed quick_check.");
  db.prepare("SELECT name, columns_json FROM tables LIMIT 0");
  db.prepare("SELECT name, key, data FROM records LIMIT 0");
} finally {
  db.close();
}
