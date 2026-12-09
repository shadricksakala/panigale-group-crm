import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { isPanigaleInferenceAvailable, panigaleChatCompletion } from "../lib/server/panigale-inference.ts";

const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("availability requires either the project key or the existing Workers AI binding", () => {
  assert.equal(isPanigaleInferenceAvailable({}), false);
  assert.equal(isPanigaleInferenceAvailable({ PANIGALE_INFERENCE_API_KEY: "  " }), false);
  assert.equal(isPanigaleInferenceAvailable({ PANIGALE_INFERENCE_API_KEY: " project-key " }), true);
  assert.equal(isPanigaleInferenceAvailable({ AI: { run: async () => ({ response: "ok" }) } }), true);
  assert.equal(isPanigaleInferenceAvailable({ AI: {} }), false);
});

test("uses the keyed Panigale Inference API when a project key is configured", async () => {
  let request;
  globalThis.fetch = async (url, init) => {
    request = { url: String(url), init };
    return Response.json({ choices: [{ message: { content: "draft" } }] });
  };
  const messages = [{ role: "user", content: "hello" }];
  const result = await panigaleChatCompletion({ PANIGALE_INFERENCE_API_KEY: " project-key ", CRM_AI_MODEL: "kimi-k3" }, messages, { max_tokens: 300, temperature: 0.2 });
  assert.equal(request.url, "https://ai.panigale.tech/v1/chat/completions");
  assert.equal(request.init.headers.authorization, "Bearer project-key");
  assert.deepEqual(JSON.parse(request.init.body), { model: "kimi-k3", messages, max_tokens: 300, temperature: 0.2 });
  assert.equal(result.choices[0].message.content, "draft");
});

test("keeps the existing Workers AI route available until the project key is configured", async () => {
  let call;
  globalThis.fetch = async () => { throw new Error("external inference must not be called"); };
  const result = await panigaleChatCompletion({
    CRM_AI_FALLBACK_MODEL: "@cf/openai/gpt-oss-20b",
    AI: { run: async (...args) => { call = args; return { response: "fallback" }; } },
  }, [{ role: "user", content: "hello" }], { max_tokens: 200, temperature: 0.25 });
  assert.equal(result.response, "fallback");
  assert.equal(call[0], "@cf/openai/gpt-oss-20b");
  assert.deepEqual(call[1], { messages: [{ role: "user", content: "hello" }], max_tokens: 200, temperature: 0.25 });
  assert.deepEqual(call[2], { gateway: { id: "default", skipCache: true, collectLog: false } });
});

test("does not silently send data to Workers AI when a configured Panigale key fails", async () => {
  let fallbackCalled = false;
  globalThis.fetch = async () => new Response("unavailable", { status: 503 });
  await assert.rejects(() => panigaleChatCompletion({
    PANIGALE_INFERENCE_API_KEY: "project-key",
    AI: { run: async () => { fallbackCalled = true; return {}; } },
  }, [{ role: "user", content: "hello" }], { max_tokens: 200, temperature: 0.25 }), /HTTP 503/);
  assert.equal(fallbackCalled, false);
});

test("fails closed when neither provider is configured", async () => {
  await assert.rejects(() => panigaleChatCompletion({}, [], { max_tokens: 10, temperature: 0 }), /No CRM inference provider/);
});
