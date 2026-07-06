#!/usr/bin/env node
// Scripted check (M1 acceptance criterion): the compiled OpenAPI document's
// route list must exactly match the checked-in v0-routes.txt manifest — no
// v1+ route ever sneaks into the contract undetected.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const apiRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const openapiPath = path.join(apiRoot, "tsp-output", "openapi.json");
const manifestPath = path.join(apiRoot, "v0-routes.txt");

const doc = JSON.parse(readFileSync(openapiPath, "utf8"));
const actual = [];
for (const [routePath, methods] of Object.entries(doc.paths ?? {})) {
  for (const method of Object.keys(methods)) {
    actual.push(`${method.toUpperCase()} ${routePath}`);
  }
}
actual.sort();

const expected = readFileSync(manifestPath, "utf8")
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean)
  .sort();

const actualSet = new Set(actual);
const expectedSet = new Set(expected);

const missing = expected.filter((r) => !actualSet.has(r));
const unexpected = actual.filter((r) => !expectedSet.has(r));

if (missing.length || unexpected.length) {
  if (missing.length) {
    console.error("Routes in manifest but missing from compiled contract:");
    for (const r of missing) console.error(`  - ${r}`);
  }
  if (unexpected.length) {
    console.error("Routes in compiled contract but not in v0-routes.txt manifest:");
    for (const r of unexpected) console.error(`  + ${r}`);
  }
  process.exit(1);
}

console.log(`OK — ${actual.length} routes match the v0 manifest exactly.`);
