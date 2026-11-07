import type { PageResource, PageResourceType } from "./page-resource";

type Admin = { graphql: (query: string, options?: any) => Promise<Response> };
export type FoundPageResource = { id: string; title: string; handle: string };

/** Shopify gave no answer at all; nothing may be created from a partial picture. */
export class PageResourceLookupError extends Error {
  status = 503;
  constructor() {
    super("Shopify could not look up these pages. Please retry.");
    this.name = "PageResourceLookupError";
  }
}

export const HOMEPAGE_RESOURCE: FoundPageResource = {
  id: "gid://shopify/Homepage/__homepage__",
  title: "Homepage",
  handle: "__homepage__",
};

// Shopify handles are letters, digits, "-" and "_". Anything else cannot match a
// resource, and keeping it out keeps the search strings below free of query syntax.
const HANDLE = /^[\p{L}\p{N}][\p{L}\p{N}_-]*$/u;

export function pageResourceKey(resource: PageResource): string {
  return `${resource.resourceType}:${resource.resourceHandle}`;
}

type Lookup = {
  key: string;
  alias: string;
  type: PageResourceType;
  handle: string;
  blog: string | null;
};
type Node = {
  id?: unknown;
  title?: unknown;
  handle?: unknown;
  blog?: { handle?: unknown } | null;
};

// Admin API 2026-01 has by-handle lookups for products and collections only. Pages,
// blogs and articles are searched by handle, and the handle is compared below because
// the search syntax does not promise an exact match.
function field(lookup: Lookup, variable: string): string {
  if (lookup.type === "PRODUCT")
    return `${lookup.alias}: productByIdentifier(identifier: { handle: ${variable} }) { id title handle }`;
  if (lookup.type === "COLLECTION")
    return `${lookup.alias}: collectionByIdentifier(identifier: { handle: ${variable} }) { id title handle }`;
  if (lookup.type === "PAGE")
    return `${lookup.alias}: pages(first: 5, query: ${variable}) { nodes { id title handle } }`;
  return lookup.blog
    ? `${lookup.alias}: articles(first: 10, query: ${variable}) { nodes { id title handle blog { handle } } }`
    : `${lookup.alias}: blogs(first: 5, query: ${variable}) { nodes { id title handle } }`;
}

const same = (value: unknown, handle: string) =>
  typeof value === "string" && value.toLowerCase() === handle;

function pick(lookup: Lookup, value: unknown): FoundPageResource | null {
  const nodes: Node[] =
    lookup.type === "PRODUCT" || lookup.type === "COLLECTION"
      ? value && typeof value === "object"
        ? [value as Node]
        : []
      : ((value as { nodes?: Node[] } | null)?.nodes ?? []);
  const node = nodes.find(
    (item) =>
      same(item.handle, lookup.handle) && (!lookup.blog || same(item.blog?.handle, lookup.blog)),
  );
  if (!node || typeof node.id !== "string" || typeof node.title !== "string") return null;
  const handle = String(node.handle);
  return {
    id: node.id,
    title: node.title,
    handle: lookup.blog ? `${String(node.blog?.handle)}/${handle}` : handle,
  };
}

/**
 * Shopify resources for storefront pages, in ONE Admin GraphQL request (spec 7.3).
 * Keys are pageResourceKey(resource); null means the store has no such page.
 */
export async function findPageResources(
  admin: Admin,
  resources: PageResource[],
): Promise<Map<string, FoundPageResource | null>> {
  const found = new Map<string, FoundPageResource | null>();
  const lookups: Lookup[] = [];
  for (const resource of resources) {
    const key = pageResourceKey(resource);
    if (found.has(key) || lookups.some((lookup) => lookup.key === key)) continue;
    if (resource.resourceType === "HOMEPAGE") {
      found.set(key, HOMEPAGE_RESOURCE);
      continue;
    }
    const parts = resource.resourceHandle.toLowerCase().split("/");
    const depth = resource.resourceType === "BLOG" ? 2 : 1;
    if (parts.length > depth || !parts.every((part) => HANDLE.test(part))) {
      found.set(key, null);
      continue;
    }
    const [first, second] = parts;
    lookups.push({
      key,
      alias: `r${lookups.length}`,
      type: resource.resourceType,
      handle: second ?? first,
      blog: second ? first : null,
    });
  }
  if (!lookups.length) return found;

  const declarations: string[] = [];
  const variables: Record<string, string> = {};
  const fields = lookups.map((lookup, index) => {
    declarations.push(`$h${index}: String!`);
    const searched = lookup.type !== "PRODUCT" && lookup.type !== "COLLECTION";
    variables[`h${index}`] = searched ? `handle:${lookup.handle}` : lookup.handle;
    return field(lookup, `$h${index}`);
  });
  let data: Record<string, unknown> | null = null;
  try {
    const response = await admin.graphql(
      `query PageProjectResources(${declarations.join(", ")}) { ${fields.join(" ")} }`,
      { variables },
    );
    const result = await response.json();
    data = response.ok && result?.data && typeof result.data === "object" ? result.data : null;
  } catch {
    data = null;
  }
  // Partial errors still come with data; only no data at all fails the lookup.
  if (!data) throw new PageResourceLookupError();
  for (const lookup of lookups) found.set(lookup.key, pick(lookup, data[lookup.alias]));
  return found;
}
