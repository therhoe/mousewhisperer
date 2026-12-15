type ShopifyAdminClient = {
  graphql: (query: string, options?: any) => Promise<Response>;
};

export type WebPixelSetupResult =
  | { ready: true; pixelId: string; changed: boolean }
  | {
      ready: false;
      reason: "invalid_shop" | "invalid_endpoint" | "setup_failed";
      message: string;
    };

type WebPixel = { id: string; settings: unknown };
type PixelMutation = {
  userErrors?: Array<{ code?: string; message?: string }>;
  webPixel?: WebPixel | null;
};

type SetupStep = "lookup" | "create" | "update";

// A failed setup step with Shopify's own wording, for the server log only.
// Merchants still see the generic message in WebPixelSetupResult.
class PixelSetupError extends Error {
  constructor(
    readonly step: SetupStep | "unknown",
    readonly detail: string,
  ) {
    super(`Web pixel ${step} failed: ${detail}`);
    this.name = "PixelSetupError";
  }
}

const MAX_DETAIL_LENGTH = 500;

// Collects error text from our own errors, from GraphQL error lists in a
// response body, and from the GraphqlQueryError that admin.graphql throws
// (its graphQLErrors sit in body.errors.graphQLErrors). Never reads headers,
// variables or settings, so no token or endpoint reaches the log.
function errorMessages(error: unknown): string[] {
  if (!error || typeof error !== "object") return [String(error)];
  const value = error as Record<string, any>;
  const messages: string[] = [];
  if (typeof value.message === "string" && value.message)
    messages.push(value.message);
  if (typeof value.status === "number" && !value.message)
    messages.push(`HTTP ${value.status}`);
  const lists = [value.graphqlErrors, value.body?.errors?.graphQLErrors];
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      const message = typeof item?.message === "string" ? item.message : "";
      const code = item?.extensions?.code;
      if (message || code)
        messages.push(
          typeof code === "string" && code ? `${message} (${code})` : message,
        );
    }
  }
  return [...new Set(messages)];
}

function errorDetail(error: unknown) {
  const detail = errorMessages(error).join("; ") || "unknown error";
  return detail.length > MAX_DETAIL_LENGTH
    ? `${detail.slice(0, MAX_DETAIL_LENGTH)}…`
    : detail;
}

// Asked without an id, webPixel answers a store with no pixel for this app
// (never created, or removed under Settings → Customer events) with this
// GraphQL error rather than null. Shopify documents no code for it, so the
// wording is the only signal. Any other error is still a failure.
function isNoPixelError(error: unknown) {
  return errorMessages(error).some((message) =>
    /no web pixel was found/i.test(message),
  );
}

async function setupStep<T>(step: SetupStep, run: () => Promise<T>) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PixelSetupError) throw error;
    throw new PixelSetupError(step, errorDetail(error));
  }
}

const CACHE_TTL_MS = 5 * 60 * 1000;
const ensuredPixelShops = new Map<
  string,
  { pixelId: string; checkedAt: number }
>();
const pendingPixelShops = new Map<string, Promise<WebPixelSetupResult>>();

const WEB_PIXEL_QUERY = `#graphql
  query CurrentAppWebPixel {
    webPixel { id settings }
  }
`;

const WEB_PIXEL_CREATE = `#graphql
  mutation ConfigureAppWebPixelCreate($webPixel: WebPixelInput!) {
    webPixelCreate(webPixel: $webPixel) {
      userErrors { code field message }
      webPixel { id settings }
    }
  }
`;

const WEB_PIXEL_UPDATE = `#graphql
  mutation ConfigureAppWebPixelUpdate($id: ID!, $webPixel: WebPixelInput!) {
    webPixelUpdate(id: $id, webPixel: $webPixel) {
      userErrors { code field message }
      webPixel { id settings }
    }
  }
`;

function readSettings(value: unknown): Record<string, unknown> | null {
  try {
    const settings = typeof value === "string" ? JSON.parse(value) : value;
    return settings && typeof settings === "object" && !Array.isArray(settings)
      ? (settings as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function graphqlData(
  admin: ShopifyAdminClient,
  query: string,
  variables?: Record<string, unknown>,
): Promise<Record<string, any>> {
  const response = await admin.graphql(
    query,
    variables ? { variables } : undefined,
  );
  if (!response.ok)
    throw new Error(`Web pixel API request failed (HTTP ${response.status})`);
  const payload = await response.json();
  if (payload?.errors?.length) {
    throw Object.assign(new Error("Web pixel API returned errors"), {
      graphqlErrors: payload.errors,
    });
  }
  if (!payload || !payload.data || typeof payload.data !== "object") {
    throw new Error("Web pixel API returned no data");
  }
  return payload.data;
}

async function currentPixel(
  admin: ShopifyAdminClient,
): Promise<WebPixel | null> {
  // Omitting id queries this app's own pixel, not another app's pixel on the shop.
  let data: Record<string, any>;
  try {
    data = await graphqlData(admin, WEB_PIXEL_QUERY);
  } catch (error) {
    if (isNoPixelError(error)) return null;
    throw error;
  }
  if (data.webPixel === null) return null;
  if (typeof data.webPixel?.id !== "string" || !data.webPixel.id) {
    throw new Error("Web pixel lookup returned an invalid record");
  }
  return data.webPixel;
}

function verifiedPixel(payload: PixelMutation | undefined, endpoint: string) {
  if (!payload || !Array.isArray(payload.userErrors))
    throw new Error("Mutation returned no payload");
  if (payload.userErrors.length) {
    const errors = payload.userErrors
      .map((error) =>
        [error?.code, error?.message].filter(Boolean).join(" ") || "unknown",
      )
      .join("; ");
    throw new Error(`userErrors: ${errors}`);
  }
  if (typeof payload.webPixel?.id !== "string" || !payload.webPixel.id)
    throw new Error("Mutation returned no pixel id");
  if (readSettings(payload.webPixel.settings)?.apiEndpoint !== endpoint)
    throw new Error("Saved pixel endpoint did not match");
  return payload.webPixel;
}

async function configureExistingPixel(
  admin: ShopifyAdminClient,
  pixel: WebPixel,
  endpoint: string,
): Promise<WebPixelSetupResult> {
  const settings = readSettings(pixel.settings);
  if (settings?.apiEndpoint === endpoint) {
    return { ready: true, pixelId: pixel.id, changed: false };
  }
  const updated = await setupStep("update", async () => {
    const data = await graphqlData(admin, WEB_PIXEL_UPDATE, {
      id: pixel.id,
      webPixel: {
        settings: JSON.stringify({ ...settings, apiEndpoint: endpoint }),
      },
    });
    return verifiedPixel(data.webPixelUpdate, endpoint);
  });
  return { ready: true, pixelId: updated.id, changed: true };
}

async function configurePixel(
  admin: ShopifyAdminClient,
  endpoint: string,
): Promise<WebPixelSetupResult> {
  const existing = await setupStep("lookup", () => currentPixel(admin));
  if (existing) return configureExistingPixel(admin, existing, endpoint);
  const result = await setupStep("create", async () => {
    const data = await graphqlData(admin, WEB_PIXEL_CREATE, {
      webPixel: { settings: JSON.stringify({ apiEndpoint: endpoint }) },
    });
    return data.webPixelCreate as PixelMutation | undefined;
  });
  // A different worker can win the creation race after our lookup. Re-query
  // and verify/update that record rather than declaring an unverified success.
  if (result?.userErrors?.some((error) => error.code === "TAKEN")) {
    const createdElsewhere = await setupStep("lookup", () =>
      currentPixel(admin),
    );
    if (createdElsewhere)
      return configureExistingPixel(admin, createdElsewhere, endpoint);
  }
  const created = await setupStep("create", async () =>
    verifiedPixel(result, endpoint),
  );
  return { ready: true, pixelId: created.id, changed: true };
}

export async function ensureWebPixel(
  admin: ShopifyAdminClient,
  shop: string,
): Promise<WebPixelSetupResult> {
  const normalizedShop =
    typeof shop === "string" ? shop.trim().toLowerCase() : "";
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(normalizedShop)) {
    return {
      ready: false,
      reason: "invalid_shop",
      message: "Checkout tracking requires a valid Shopify store.",
    };
  }

  let endpoint: string;
  try {
    const appUrl =
      process.env.SHOPIFY_APP_URL || "https://mousewhisperer.vercel.app";
    const url = new URL("/api/track", appUrl);
    if (
      !["https:", "http:"].includes(url.protocol) ||
      url.username ||
      url.password
    ) {
      throw new Error("Invalid app URL");
    }
    // Pixel requests use the app origin, so Shopify's app-proxy shop parameter
    // is unavailable. Store it in this app's per-shop pixel settings instead.
    url.searchParams.set("shop", normalizedShop);
    endpoint = url.toString();
  } catch {
    return {
      ready: false,
      reason: "invalid_endpoint",
      message: "Checkout tracking could not be configured for this app URL.",
    };
  }

  const key = `${normalizedShop}|${endpoint}`;
  const cached = ensuredPixelShops.get(key);
  if (cached && Date.now() - cached.checkedAt < CACHE_TTL_MS) {
    return { ready: true, pixelId: cached.pixelId, changed: false };
  }
  ensuredPixelShops.delete(key);
  const pending = pendingPixelShops.get(key);
  if (pending) return pending;

  const setup = configurePixel(admin, endpoint)
    .then((result) => {
      if (result.ready)
        ensuredPixelShops.set(key, {
          pixelId: result.pixelId,
          checkedAt: Date.now(),
        });
      return result;
    })
    .catch((error: unknown): WebPixelSetupResult => {
      const failure =
        error instanceof PixelSetupError
          ? error
          : new PixelSetupError("unknown", errorDetail(error));
      console.error(
        "Web pixel setup failed",
        JSON.stringify({
          shop: normalizedShop,
          step: failure.step,
          detail: failure.detail,
        }),
      );
      return {
        ready: false,
        reason: "setup_failed",
        message:
          "Shopify checkout tracking could not be configured. Retry setup before relying on checkout metrics.",
      };
    })
    .finally(() => pendingPixelShops.delete(key));
  pendingPixelShops.set(key, setup);
  // Existing audit callers may ignore this result and remain nonfatal. Channel
  // setup can surface the failure; unsuccessful requests never enter the cache.
  return setup;
}

export type WebPixelStatus = "active" | "missing" | "unknown";

/**
 * Whether this app's web pixel exists on the shop. Read-only: it never creates
 * or updates the pixel (that happens when a measurement starts).
 */
export async function getWebPixelStatus(
  admin: ShopifyAdminClient,
): Promise<WebPixelStatus> {
  try {
    return (await currentPixel(admin)) ? "active" : "missing";
  } catch {
    return "unknown";
  }
}
