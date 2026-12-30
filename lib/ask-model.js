/* One question to a Gemini flash model, answered as an object of strings. Through Vercel AI Gateway with the
   deployment's own identity (no key), or directly when GEMINI_API_KEY is set. Throws; `err.why` says "credit"
   when the gateway has none. Every caller has a text to fall back to. */
const GEMINI_MODEL = "gemini-3-flash-preview", GATEWAY_MODEL = "google/gemini-3-flash";

export async function askModel(prompt, fields, { apiKey, gatewayToken, fetchImpl }) {
  const props = (type) => Object.fromEntries(fields.map((f) => [f, { type }]));
  const post = (url, headers, body) => fetchImpl(url, {
    method: "POST", signal: AbortSignal.timeout(25_000), headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  if (apiKey) {
    const res = await post(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent`, { "x-goog-api-key": apiKey }, {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { maxOutputTokens: 4096, responseMimeType: "application/json", thinkingConfig: { thinkingLevel: "low" },
        responseSchema: { type: "OBJECT", properties: props("STRING"), required: fields, propertyOrdering: fields } },
    });
    if (!res.ok) throw new Error(`Gemini ${res.status}`);
    const parts = (await res.json())?.candidates?.[0]?.content?.parts || [];
    return JSON.parse(parts.filter((p) => !p.thought && typeof p.text === "string").map((p) => p.text).join(""));
  }
  const res = await post("https://ai-gateway.vercel.sh/v1/chat/completions", { Authorization: `Bearer ${gatewayToken}` }, {
    model: GATEWAY_MODEL, stream: false, max_tokens: 4096, messages: [{ role: "user", content: prompt }],
    response_format: { type: "json_schema", json_schema: { name: "answer", schema: {
      type: "object", properties: props("string"), required: fields, additionalProperties: false } } },
  });
  if (!res.ok) {
    const said = (await res.text().catch(() => "")).slice(0, 300);
    throw Object.assign(new Error(`AI Gateway ${res.status}: ${said}`), { why: res.status === 402 || /credit|free tier/i.test(said) ? "credit" : "failed" });
  }
  return JSON.parse((await res.json())?.choices?.[0]?.message?.content || "");
}
