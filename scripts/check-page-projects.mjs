// Page Projects from store results (plan 3b): path parser, resource lookup, request
// keys, the API route, and the selection and plan rules.
// Read-only: loads modules with mocks; never touches Shopify or a database.
// Run: node --test scripts/check-page-projects.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import ts from "typescript";

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, "..");

// Transpiles an app file to CommonJS and runs it. Specifiers in `mocks` are
// replaced at every depth; other relative imports load the same way; packages
// load for real from node_modules.
function loadModule(file, mocks = {}) {
  const filename = path.resolve(root, file);
  const output = ts.transpileModule(readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;
  const mod = { exports: {} };
  const load = (id) => {
    if (id in mocks) return mocks[id];
    if (!id.startsWith(".")) return require(id);
    const base = path.resolve(path.dirname(filename), id);
    const target = [`${base}.ts`, `${base}.tsx`, base].find(existsSync);
    if (!target) throw new Error(`Cannot resolve ${id} from ${file}`);
    return loadModule(path.relative(root, target), mocks);
  };
  new Function("module", "exports", "require", output)(mod, mod.exports, load);
  return mod.exports;
}
const plain = (value) => JSON.parse(JSON.stringify(value));

const resource = loadModule("app/utils/page-resource.ts");

test("the shared parser keeps the classic report's path rules", () => {
  const resolve = (pagePath, pageType = null, resourceHandle = null) =>
    plain(resource.resolvePageResource({ pagePath, pageType, resourceHandle }));
  assert.deepEqual(resolve("/products/red-shoe"), { resourceType: "PRODUCT", resourceHandle: "red-shoe" });
  assert.deepEqual(resolve("/collections/winter/?page=2"), { resourceType: "COLLECTION", resourceHandle: "winter" });
  assert.deepEqual(resolve("/pages/caf%C3%A9"), { resourceType: "PAGE", resourceHandle: "café" });
  assert.deepEqual(resolve("/blogs/news/launch"), { resourceType: "BLOG", resourceHandle: "news/launch" });
  assert.deepEqual(resolve("/"), { resourceType: "HOMEPAGE", resourceHandle: "__homepage__" });
  assert.deepEqual(
    resolve("/anything", "PRODUCT", "stored-handle"),
    { resourceType: "PRODUCT", resourceHandle: "stored-handle" },
    "A recorded type and handle win",
  );
  assert.equal(resolve("/search"), null);
  assert.equal(resolve("/products/"), null);
  assert.equal(resource.inferResourceTypeFromPagePath("https://shop.example/pages/about#team"), "PAGE");
  assert.equal(resource.normalizeStorefrontPath(""), "/");
  assert.equal(resource.normalizeStorefrontPath("pages/about/"), "/pages/about");
});

test("a malformed escape is not a page, instead of an error", () => {
  assert.equal(resource.inferResourceHandleFromPagePath("/pages/%E0%A4%A", "PAGE"), null);
});

test("Page Projects accept only paths that name a store resource of the row's type", () => {
  const target = (pagePath, type) => plain(resource.pageProjectResource(pagePath, type));
  assert.deepEqual(target("/products/boot", "PRODUCT"), { resourceType: "PRODUCT", resourceHandle: "boot" });
  assert.deepEqual(
    target("/products/boot"),
    { resourceType: "PRODUCT", resourceHandle: "boot" },
    "The server passes no type and trusts only the path",
  );
  assert.deepEqual(target("/", "HOMEPAGE"), { resourceType: "HOMEPAGE", resourceHandle: "__homepage__" });
  assert.deepEqual(target("/blogs/news", "BLOG"), { resourceType: "BLOG", resourceHandle: "news" });
  assert.deepEqual(target("/blogs/news/launch", "BLOG"), { resourceType: "BLOG", resourceHandle: "news/launch" });
  assert.equal(target("/blogs/news/tagged/sale", "BLOG"), null, "Deeper blog paths are neither a blog nor an article");
  assert.equal(target("/products/boot", "COLLECTION"), null, "The row's recorded type must match its path");
  assert.equal(target("/private-page", null), null);
  assert.equal(target("/search", null), null);
  assert.equal(target("/cart", null), null);
  assert.equal(target("products/boot", "PRODUCT"), null, "Paths start with /");
});

test("the classic store report uses the shared parser instead of its own copy", () => {
  const source = readFileSync(path.resolve(root, "app/routes/app.store-snapshots.$id.tsx"), "utf8");
  assert.match(source, /from "\.\.\/utils\/page-resource"/);
  assert.doesNotMatch(
    source,
    /function (resolveFocusedSnapshotResource|inferResourceTypeFromPagePath|inferResourceHandleFromPagePath|normalizeStorefrontPath)\b/,
  );
});
