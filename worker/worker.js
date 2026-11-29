// ROOM ORDER AI relay (Gemini). Secret: GEMINI_API_KEY
// 無料枠はモデルごとに別枠。Flash（新しい順）→ Flash-Lite の順に、枠が残っているモデルへ自動で切り替える。
let MODELS = null, MODELS_AT = 0;
const COOL = {};
const BAN = /tts|image|audio|live|embed|robotics|transcribe|computer|lyria|veo|banana|omni|genie|decision|aqa|learnlm|thinking-exp/;
function rank(n) {
const v = parseFloat((n.match(/(\d+(?:\.\d+)?)/) || [0, 0])[1]);
if (/^gemini-.*flash-lite/.test(n)) return 2000 + v;
if (/^gemini-.*flash/.test(n)) return 3000 + v;
return -1;
}
async function listModels(key) {
if (MODELS && Date.now() - MODELS_AT < 6 * 3600e3) return MODELS;
const out = [];
let tok = "";
for (let p = 0; p < 5; p++) {
const r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=200" + (tok ? "&pageToken=" + tok : ""), { headers: { "x-goog-api-key": key } });
if (!r.ok) break;
const j = await r.json();
for (const m of j.models || []) {
const n = String(m.name || "").replace(/^models\//, "");
if ((m.supportedGenerationMethods || []).includes("generateContent") && !BAN.test(n) && !/latest$/.test(n) && rank(n) > 0) out.push(n);
}
tok = j.nextPageToken;
if (!tok) break;
}
out.sort((a, b) => rank(b) - rank(a) || a.length - b.length);
MODELS = out.length ? out.slice(0, 12) : ["gemini-flash-latest", "gemini-flash-lite-latest"];
MODELS_AT = Date.now();
return MODELS;
}
export default {
async fetch(req, env) {
const origin = req.headers.get("Origin") || "";
const allow = String(env.ALLOW_ORIGIN || "https://natsu0709.github.io").split(",").map(s => s.trim()).filter(Boolean);
const ok = allow.includes("*") || allow.includes(origin);
const cors = { "Access-Control-Allow-Origin": ok ? origin : "null", "Access-Control-Allow-Methods": "POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type", "Vary": "Origin" };
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { ...cors, "Content-Type": "application/json" } });
if (req.method === "OPTIONS") return new Response(null, { headers: cors });
if (!env.GEMINI_API_KEY) return json({ error: "GEMINI_API_KEY が未設定です" }, 500);
if (req.method === "GET") { const m = await listModels(env.GEMINI_API_KEY); return json({ models: m, cooling: Object.keys(COOL).filter(k => COOL[k] > Date.now()) }); }
if (req.method !== "POST") return json({ error: "POST only" }, 405);
if (!ok) return json({ error: "origin not allowed" }, 403);
let body;
try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
const prompt = String(body.prompt || "").slice(0, 24000);
const images = (Array.isArray(body.images) ? body.images : []).filter(s => typeof s === "string" && s.length > 100 && s.length < 3000000).slice(0, 3);
if (!prompt) return json({ error: "empty prompt" }, 400);
const parts = [{ text: prompt }, ...images.map(d => ({ inline_data: { mime_type: "image/jpeg", data: d } }))];
const all = await listModels(env.GEMINI_API_KEY);
const models = typeof body.model === "string" && all.includes(body.model) ? [body.model] : (env.GEMINI_MODEL ? [env.GEMINI_MODEL] : []).concat(all);
let lastErr = "", status = 502;
for (const model of models) {
if ((COOL[model] || 0) > Date.now()) continue;
const gemma = /^gemma/.test(model);
const payload = { contents: [{ role: "user", parts }], generationConfig: gemma ? { temperature: 0.4 } : { responseMimeType: "application/json", temperature: 0.4 } };
let r;
try {
r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, { method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY }, body: JSON.stringify(payload) });
} catch (e) { lastErr = "Gemini に接続できませんでした"; continue; }
if (r.ok) {
const j = await r.json();
const text = (j?.candidates?.[0]?.content?.parts || []).map(p => p.text || "").join("");
if (text) return json({ text, model });
lastErr = "empty response (" + model + ")"; continue;
}
const t = (await r.text()).slice(0, 300);
lastErr = `Gemini ${r.status} (${model}): ${t}`;
status = r.status === 429 ? 429 : 502;
COOL[model] = Date.now() + (r.status === 429 ? (/per ?day|PerDay|daily/i.test(t) ? 3600e3 : 60e3) : r.status === 503 || r.status >= 500 ? 20e3 : 6 * 3600e3);
}
return json({ error: lastErr || "使えるモデルがありません" }, status);
},
};
