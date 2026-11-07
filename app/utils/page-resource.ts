// Storefront path → resource type and handle (spec 7.3). Browser-safe: the Results
// sheet decides which Sessions by page rows can become Page Projects, and the server
// resolves the same paths to Shopify resources (page-resource.server.ts).
// Moved from the classic store report's private resolveFocusedSnapshotResource.

export type PageResourceType = "PRODUCT" | "COLLECTION" | "PAGE" | "BLOG" | "HOMEPAGE";
export type PageResource = { resourceType: PageResourceType; resourceHandle: string };

export const HOMEPAGE_HANDLE = "__homepage__";
/** Sessions by page groups account, checkout and order links under this path. */
export const PRIVATE_PAGE_PATH = "/private-page";

export function normalizeStorefrontPath(value: string | null | undefined): string {
  if (!value) return "/";

  try {
    const url = new URL(value, "https://example.com");
    const path = url.pathname || "/";
    return path.length > 1 ? path.replace(/\/+$/, "") : "/";
  } catch {
    const path = value.split("?")[0].split("#")[0] || "/";
    return path.startsWith("/")
      ? path.replace(/\/+$/, "") || "/"
      : `/${path.replace(/\/+$/, "")}`;
  }
}

export function inferResourceTypeFromPagePath(path: string): PageResourceType | null {
  const normalized = normalizeStorefrontPath(path);
  if (normalized === "/") return "HOMEPAGE";
  if (normalized.startsWith("/products/")) return "PRODUCT";
  if (normalized.startsWith("/collections/")) return "COLLECTION";
  if (normalized.startsWith("/pages/")) return "PAGE";
  if (normalized.startsWith("/blogs/")) return "BLOG";
  return null;
}

// A malformed escape is not a page; it must not throw inside a render or a request.
function decode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

export function inferResourceHandleFromPagePath(
  path: string,
  resourceType: PageResourceType | null,
): string | null {
  const normalized = normalizeStorefrontPath(path);
  if (resourceType === "HOMEPAGE") return HOMEPAGE_HANDLE;

  const matchers: Partial<Record<PageResourceType, RegExp>> = {
    PRODUCT: /^\/products\/([^/?#]+)/,
    COLLECTION: /^\/collections\/([^/?#]+)/,
    PAGE: /^\/pages\/([^/?#]+)/,
    BLOG: /^\/blogs\/(.+)$/,
  };
  const matcher = resourceType ? matchers[resourceType] : null;
  const match = matcher ? normalized.match(matcher) : null;
  return match ? decode(match[1]) : null;
}

/** The classic report's rule: a recorded type and handle win over the path. */
export function resolvePageResource({
  pagePath,
  pageType,
  resourceHandle,
}: {
  pagePath: string;
  pageType: PageResourceType | null;
  resourceHandle: string | null;
}): PageResource | null {
  const resourceType = pageType || inferResourceTypeFromPagePath(pagePath);
  const resolvedHandle =
    resourceHandle || inferResourceHandleFromPagePath(pagePath, resourceType);

  if (!resourceType || !resolvedHandle) return null;
  return { resourceType, resourceHandle: resolvedHandle };
}

/**
 * The page a Sessions by page row can become a Page Project for (Ruling 12): the
 * path must name a store resource, and a recorded type must match it. The server
 * calls it without a type, so it trusts only the path.
 */
export function pageProjectResource(path: string, type?: string | null): PageResource | null {
  if (!path.startsWith("/") || normalizeStorefrontPath(path) === PRIVATE_PAGE_PATH) return null;
  const resourceType = inferResourceTypeFromPagePath(path);
  if (!resourceType || (type != null && type !== resourceType)) return null;
  const resourceHandle = inferResourceHandleFromPagePath(path, resourceType);
  // A blog is /blogs/<blog>, an article /blogs/<blog>/<article>; deeper paths are lists.
  if (!resourceHandle || (resourceType === "BLOG" && resourceHandle.split("/").length > 2))
    return null;
  return { resourceType, resourceHandle };
}
