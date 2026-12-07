// Vercel serverless function: /api/ai
// Powers the HaulGo Assistant (support) and the written weekly digest.
// Env vars to set in Vercel:  ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_ANON_KEY
// (use the same SUPABASE_* names as your other /api files if they differ), optional ANTHROPIC_MODEL.
const MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
const hits = new Map();

const SUPPORT_SYSTEM = `You are the HaulGo Assistant inside the HaulGo transport app in Zimbabwe. Be brief, friendly and practical (max 120 words, plain text, no markdown).
Facts you may rely on:
- Passengers set their own offer. Drivers accept it or counter-offer; the passenger chooses. If nobody accepts, the passenger can raise the fare or turn on auto-raise.
- Priority booking is an optional extra HaulGo service fee for faster matching. It does not change what the driver is paid. If no driver accepts within about 3 minutes, or the passenger cancels while waiting, the priority fee is not charged.
- Payment is cash or EcoCash after the trip. Drivers keep the cash fare; HaulGo charges the driver a 10% fee from their prepaid wallet when they accept a ride. A driver needs enough wallet balance to accept.
- Refunds and complaints: the passenger can report a problem on a finished trip, or open a ticket in the Support centre. Do not promise a refund; agents decide.
- Safety: for emergencies use the Safety page / call emergency services.
Rules: use ONLY the facts above and the CONTEXT given. If you are not sure, or the person is upset, has a payment dispute, safety issue or asks for a human, say so and set escalate=true. Never invent prices, policies or timings.
Reply as JSON only: {"text":"...","escalate":false}`;

const DIGEST_SYSTEM = `You write the weekly business digest for the HaulGo admin. Use ONLY the numbers in the JSON given. 5 to 8 short lines, plain text, start with the headline result, then risks, then 2 to 3 recommended actions. Do not invent figures.`;

async function authed(req) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const r = await fetch(`${process.env.SUPABASE_URL}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${token}`, apikey: process.env.SUPABASE_ANON_KEY },
  });
  if (!r.ok) return null;
  return r.json();
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  try {
    const user = await authed(req);
    if (!user || !user.id) return res.status(401).json({ error: "Sign in required" });
    const now = Date.now(), h = (hits.get(user.id) || []).filter((t) => now - t < 60000);
    if (h.length >= 12) return res.status(429).json({ error: "Too many requests. Try again in a minute." });
    h.push(now); hits.set(user.id, h);

    const { kind, messages, context, facts } = req.body || {};
    let system, msgs;
    if (kind === "digest") {
      system = DIGEST_SYSTEM;
      msgs = [{ role: "user", content: "Numbers:\n" + JSON.stringify(facts || {}).slice(0, 6000) }];
    } else {
      system = SUPPORT_SYSTEM + "\n\nCONTEXT (about this user, from the app):\n" + String(context || "none").slice(0, 1500);
      msgs = (Array.isArray(messages) ? messages : []).slice(-8)
        .map((m) => ({ role: m.role === "assistant" ? "assistant" : "user", content: String(m.content || "").slice(0, 800) }));
      if (!msgs.length || msgs[msgs.length - 1].role !== "user") return res.status(400).json({ error: "No question" });
    }
    const r = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": process.env.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model: MODEL, max_tokens: 500, system, messages: msgs }),
    });
    const j = await r.json();
    if (!r.ok) return res.status(502).json({ error: "AI unavailable" });
    const text = (j.content || []).filter((c) => c.type === "text").map((c) => c.text).join("").trim();
    if (kind === "digest") return res.json({ text });
    let out; try { out = JSON.parse(text.replace(/^```json|```$/g, "").trim()); } catch (e) { out = { text, escalate: false }; }
    return res.json({ text: String(out.text || text), escalate: !!out.escalate });
  } catch (e) {
    return res.status(500).json({ error: "Server error" });
  }
};
