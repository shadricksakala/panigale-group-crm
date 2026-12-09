# Panigale Inference

The CRM relationship assistant and shared-inbox email drafter call Panigale Inference from server-side routes. They use the `Pani-CRM` project key and the `kimi-k3` model alias. The key is read only from the Cloudflare Worker secret `PANIGALE_INFERENCE_API_KEY`; it must never be exposed to browser code or committed.

## Production setup

1. Sign in at [ai.panigale.tech](https://ai.panigale.tech) through Panigale Auth and open the existing `Pani-CRM` project.
2. Create a project API key. It is shown only once.
3. Before configuring the CRM, call `GET https://ai.panigale.tech/v1/models` with the new key and confirm that `kimi-k3` is listed for the project.
4. Store the key as a Cloudflare Worker secret by running `npx wrangler secret put PANIGALE_INFERENCE_API_KEY --config wrangler.production.jsonc` from the CRM repository. Paste the key into Wrangler's hidden input; do not put it in a command argument, `.env` file, or source file.
5. Deploy the CRM and verify the Worker health endpoint and both AI flows using authorized test data.

The CRM sends non-streaming OpenAI-compatible chat completion requests to `POST /v1/chat/completions`. Gateway failures are logged without request or response content. The existing CRM authorization, unit scoping, rate limits, response filtering, and human approval steps remain in the application.

Until `PANIGALE_INFERENCE_API_KEY` is configured, CRM AI keeps using its existing Cloudflare Workers AI binding and the `CRM_AI_FALLBACK_MODEL`. Once a Panigale project key is configured, CRM uses the `kimi-k3` project alias. If that configured provider returns an error, CRM fails the request without sending the prompt to another provider.

For a local deployment, provide a separate development key through a local secret mechanism. Never reuse the production project key locally.
