type InferenceEnvironment = {
  PANIGALE_INFERENCE_API_KEY?: string;
  CRM_AI_MODEL?: string;
};

type ChatMessage = {
  role: string;
  content: string;
};

export async function panigaleChatCompletion(
  env: InferenceEnvironment,
  messages: ChatMessage[],
  options: { max_tokens: number; temperature: number },
): Promise<unknown> {
  const apiKey = env.PANIGALE_INFERENCE_API_KEY?.trim();
  if (!apiKey) throw new Error("Panigale Inference is not configured.");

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
