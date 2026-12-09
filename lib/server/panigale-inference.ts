type InferenceEnvironment = {
  PANIGALE_INFERENCE_API_KEY?: string;
  CRM_AI_MODEL?: string;
  CRM_AI_FALLBACK_MODEL?: string;
  AI?: { run?: (model: string, input: unknown, options?: unknown) => Promise<unknown> };
};

type ChatMessage = {
  role: string;
  content: string;
};

export function isPanigaleInferenceAvailable(env: InferenceEnvironment): boolean {
  return Boolean(env.PANIGALE_INFERENCE_API_KEY?.trim() || (env.AI && typeof env.AI.run === "function"));
}

export async function panigaleChatCompletion(
  env: InferenceEnvironment,
  messages: ChatMessage[],
  options: { max_tokens: number; temperature: number },
): Promise<unknown> {
  const apiKey = env.PANIGALE_INFERENCE_API_KEY?.trim();
  if (apiKey) {
    const response = await fetch("https://ai.panigale.tech/v1/chat/completions", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: env.CRM_AI_MODEL || "kimi-k3",
        messages,
        ...options,
      }),
      signal: AbortSignal.timeout(60_000),
    });

    if (!response.ok) {
      throw new Error(`Panigale Inference returned HTTP ${response.status}.`);
    }
    return response.json();
  }

  const ai = env.AI;
  if (!ai || typeof ai.run !== "function") throw new Error("No CRM inference provider is configured.");
  return ai.run(env.CRM_AI_FALLBACK_MODEL || "@cf/openai/gpt-oss-20b", { messages, ...options }, {
    gateway: { id: "default", skipCache: true, collectLog: false },
  });
}
