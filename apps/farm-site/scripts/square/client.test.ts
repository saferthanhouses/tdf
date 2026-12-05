import { test } from "node:test";
import assert from "node:assert/strict";
import { SQUARE_VERSION, SquareError, squareClient } from "./client.ts";

const TOKEN = "EAAA-secret-token";

function fakeFetch(responses: { status?: number; body: string }[]) {
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, headers: init.headers as Record<string, string> });
    const r = responses.shift() ?? { body: "{}" };
    return new Response(r.body, { status: r.status ?? 200 });
  }) as unknown as typeof globalThis.fetch;
  return { fetch, calls };
}

test("listCatalog follows the cursor across pages, with the pinned version", async () => {
  const { fetch, calls } = fakeFetch([
    { body: JSON.stringify({ objects: [{ id: "A" }], cursor: "page2" }) },
    { body: JSON.stringify({ objects: [{ id: "B" }] }) },
  ]);
  const square = squareClient({ token: TOKEN, environment: "production", fetch });
  assert.deepEqual(await square.listCatalog(["ITEM", "IMAGE"]), [{ id: "A" }, { id: "B" }]);
  assert.equal(calls[0]?.url, "https://connect.squareup.com/v2/catalog/list?types=ITEM%2CIMAGE");
  assert.equal(calls[1]?.url, "https://connect.squareup.com/v2/catalog/list?types=ITEM%2CIMAGE&cursor=page2");
  assert.equal(calls[0]?.headers["Square-Version"], SQUARE_VERSION);
  assert.equal(calls[0]?.headers.Authorization, `Bearer ${TOKEN}`);
});

test("sandbox uses the sandbox host", async () => {
  const { fetch, calls } = fakeFetch([{ body: "{}" }]);
  await squareClient({ token: TOKEN, environment: "sandbox", fetch }).listCatalog(["ITEM"]);
  assert.match(calls[0]!.url, /^https:\/\/connect\.squareupsandbox\.com\//);
});

test("an error response fails with Square's code, never the token", async () => {
  const { fetch } = fakeFetch([
    { status: 401, body: JSON.stringify({ errors: [{ code: "UNAUTHORIZED", detail: "This request could not be authorized." }] }) },
  ]);
  const err = await squareClient({ token: TOKEN, environment: "production", fetch })
    .listCatalog(["ITEM"])
    .catch((e: unknown) => e);
  assert.ok(err instanceof SquareError);
  assert.match(err.message, /401.*UNAUTHORIZED/);
  assert.doesNotMatch(err.message, /secret-token/);
});

test("a response that isn't JSON fails", async () => {
  const { fetch } = fakeFetch([{ status: 502, body: "<html>Bad gateway</html>" }]);
  await assert.rejects(
    squareClient({ token: TOKEN, environment: "production", fetch }).listCatalog(["ITEM"]),
    /502, response isn't JSON/,
  );
});

test("a network failure fails", async () => {
  const fetch = (async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof globalThis.fetch;
  await assert.rejects(
    squareClient({ token: TOKEN, environment: "production", fetch }).listCatalog(["ITEM"]),
    /request failed \(fetch failed\)/,
  );
});
