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

// Task 4: one Admin GraphQL request turns handles into Shopify resources.
const lookup = loadModule("app/utils/page-resource.server.ts");
function fakeAdmin(reply) {
  const calls = [];
  return {
    calls,
    graphql: async (query, options) => {
      calls.push({ query, variables: options?.variables });
      return typeof reply === "function" ? reply() : reply;
    },
  };
}
const res = (resourceType, resourceHandle) => ({ resourceType, resourceHandle });

test("every page is looked up in one aliased Admin GraphQL request", async () => {
  const admin = fakeAdmin(
    Response.json({
      data: {
        r0: { id: "gid://shopify/Product/1", title: "Boot", handle: "boot" },
        r1: { id: "gid://shopify/Collection/2", title: "Winter", handle: "winter" },
        r2: {
          nodes: [
            { id: "gid://shopify/Page/4", title: "Old FAQ", handle: "faq-old" },
            { id: "gid://shopify/Page/3", title: "FAQ", handle: "faq" },
          ],
        },
        r3: { nodes: [{ id: "gid://shopify/Blog/5", title: "News", handle: "news" }] },
        r4: {
          nodes: [
            { id: "gid://shopify/Article/7", title: "Press launch", handle: "launch", blog: { handle: "press" } },
            { id: "gid://shopify/Article/6", title: "Launch", handle: "launch", blog: { handle: "news" } },
          ],
        },
      },
    }),
  );
  const found = await lookup.findPageResources(admin, [
    res("PRODUCT", "boot"),
    res("COLLECTION", "winter"),
    res("PAGE", "faq"),
    res("BLOG", "news"),
    res("BLOG", "news/launch"),
    res("HOMEPAGE", "__homepage__"),
    res("PRODUCT", "boot"),
  ]);
  assert.equal(admin.calls.length, 1);
  const { query, variables } = admin.calls[0];
  assert.match(query, /^query PageProjectResources\(\$h0: String!, \$h1: String!, \$h2: String!, \$h3: String!, \$h4: String!\)/);
  assert.match(query, /r0: productByIdentifier\(identifier: \{ handle: \$h0 \}\) \{ id title handle \}/);
  assert.match(query, /r1: collectionByIdentifier\(identifier: \{ handle: \$h1 \}\) \{ id title handle \}/);
  assert.match(query, /r2: pages\(first: 5, query: \$h2\) \{ nodes \{ id title handle \} \}/);
  assert.match(query, /r3: blogs\(first: 5, query: \$h3\) \{ nodes \{ id title handle \} \}/);
  assert.match(query, /r4: articles\(first: 10, query: \$h4\) \{ nodes \{ id title handle blog \{ handle \} \} \}/);
  assert.doesNotMatch(query, /r5:/, "The homepage and the repeated product need no lookup");
  assert.deepEqual(plain(variables), { h0: "boot", h1: "winter", h2: "handle:faq", h3: "handle:news", h4: "handle:launch" });
  assert.deepEqual(plain(Object.fromEntries(found)), {
    "PRODUCT:boot": { id: "gid://shopify/Product/1", title: "Boot", handle: "boot" },
    "COLLECTION:winter": { id: "gid://shopify/Collection/2", title: "Winter", handle: "winter" },
    "PAGE:faq": { id: "gid://shopify/Page/3", title: "FAQ", handle: "faq" },
    "BLOG:news": { id: "gid://shopify/Blog/5", title: "News", handle: "news" },
    "BLOG:news/launch": { id: "gid://shopify/Article/6", title: "Launch", handle: "news/launch" },
    "HOMEPAGE:__homepage__": { id: "gid://shopify/Homepage/__homepage__", title: "Homepage", handle: "__homepage__" },
  });
});

test("a handle Shopify does not have, or cannot have, is not found", async () => {
  const unsafe = 'x") { id } shop(';
  const admin = fakeAdmin(Response.json({ data: { r0: null, r1: { nodes: [] } } }));
  const found = await lookup.findPageResources(admin, [
    res("PRODUCT", "gone"),
    res("PAGE", "missing"),
    res("PAGE", "a b"),
    res("PRODUCT", unsafe),
    res("BLOG", "a/b/c"),
  ]);
  assert.equal(admin.calls.length, 1);
  assert.doesNotMatch(admin.calls[0].query, /r2:/, "Unsafe handles never reach the query");
  assert.deepEqual(plain(Object.fromEntries(found)), {
    "PRODUCT:gone": null,
    "PAGE:missing": null,
    "PAGE:a b": null,
    [`PRODUCT:${unsafe}`]: null,
    "BLOG:a/b/c": null,
  });
});

test("handles match without regard to case", async () => {
  const admin = fakeAdmin(Response.json({ data: { r0: { id: "gid://shopify/Product/1", title: "Boot", handle: "boot" } } }));
  const found = await lookup.findPageResources(admin, [res("PRODUCT", "Boot")]);
  assert.equal(plain(admin.calls[0].variables).h0, "boot");
  assert.equal(found.get("PRODUCT:Boot").id, "gid://shopify/Product/1");
});

test("no request when nothing needs Shopify", async () => {
  const admin = fakeAdmin(Response.json({ data: {} }));
  const found = await lookup.findPageResources(admin, [res("HOMEPAGE", "__homepage__")]);
  assert.equal(admin.calls.length, 0);
  assert.equal(found.get("HOMEPAGE:__homepage__").title, "Homepage");
});

test("Shopify failing to answer fails the whole lookup; partial errors keep the data", async () => {
  const failures = [
    new Response("down", { status: 502 }),
    Response.json({ errors: [{ message: "Throttled" }] }),
    () => {
      throw new Error("network");
    },
  ];
  for (const reply of failures)
    await assert.rejects(
      lookup.findPageResources(fakeAdmin(reply), [res("PRODUCT", "boot")]),
      (error) =>
        error.name === "PageResourceLookupError" &&
        error.status === 503 &&
        error.message === "Shopify could not look up these pages. Please retry.",
    );
  const partial = fakeAdmin(
    Response.json({
      data: { r0: null, r1: { id: "gid://shopify/Collection/2", title: "Winter", handle: "winter" } },
      errors: [{ message: "r0 failed" }],
    }),
  );
  const found = await lookup.findPageResources(partial, [res("PRODUCT", "boot"), res("COLLECTION", "winter")]);
  assert.equal(found.get("PRODUCT:boot"), null);
  assert.equal(found.get("COLLECTION:winter").title, "Winter");
});
