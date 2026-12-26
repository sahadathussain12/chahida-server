import { createHash } from "crypto";
import { Router } from "express";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

// ─────────────────────────────────────────────────────────────────────────────
// POST /api/tts { text } → audio/mpeg
//
// Natural Bangla voice from Microsoft Edge Read Aloud (free, no key):
// bn-BD-NabanitaNeural (female, Bangladesh) by default; set TTS_VOICE in
// .env to bn-BD-PradeepNeural for the male voice. Browser speechSynthesis
// sounded robotic/bad on Sahadat's device, so the client plays this server
// audio first and only falls back to the browser voice if this fails.
//
// Safety: text capped at 600 chars, route rate-limited (see index.ts),
// results cached in memory (same reply = same audio, no repeat synthesis).
// ─────────────────────────────────────────────────────────────────────────────

const router = Router();
const VOICE = process.env.TTS_VOICE || "bn-BD-NabanitaNeural";
const MAX_CHARS = 600;
const cache = new Map<string, Buffer>();
const CACHE_MAX = 100;

function cleanText(raw: string): string {
  return raw
    .replace(/[•🤖😊🎁🎉👋🎙️🔊★]/gu, "")
    .replace(/৳/g, "taka ")
    .replace(/\n+/g, ". ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CHARS);
}

// Fallback: Google Translate TTS (bn) — used if Edge WebSocket is blocked
// (e.g. behind some proxies). Chunked at sentence boundaries, MP3s joined.
async function googleTts(text: string): Promise<Buffer> {
  const parts = text.match(/[^।.!?]+[।.!?]?/g)?.map((x) => x.trim()).filter(Boolean) ?? [text];
  const chunks: string[] = [];
  for (const part of parts) {
    if (part.length <= 180) chunks.push(part);
    else for (let i = 0; i < part.length; i += 180) chunks.push(part.slice(i, i + 180));
  }
  const buffers: Buffer[] = [];
  for (const chunk of chunks) {
    const url = `https://translate.google.com/translate_tts?ie=UTF-8&tl=bn&client=tw-ob&q=${encodeURIComponent(chunk)}`;
    const res = await fetch(url, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (!res.ok) throw new Error(`Google TTS ${res.status}`);
    buffers.push(Buffer.from(await res.arrayBuffer()));
  }
  const audio = Buffer.concat(buffers);
  if (!audio.length) throw new Error("Google TTS returned no audio");
  return audio;
}

async function synthesize(text: string): Promise<{ audio: Buffer; voice: string }> {
  const tts = new MsEdgeTTS({ connectionTimeoutMs: 10000, synthesisTimeoutMs: 30000 });
  try {
    await tts.setMetadata(VOICE, OUTPUT_FORMAT.AUDIO_24KHZ_96KBITRATE_MONO_MP3);
    const { audioStream } = tts.toStream(text, { rate: "-5%" }); // slightly slow, clear
    const chunks: Buffer[] = [];
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("TTS timeout")), 25000);
      audioStream.on("data", (c: Buffer) => chunks.push(Buffer.from(c)));
      audioStream.on("end", () => { clearTimeout(timer); resolve(); });
      audioStream.on("error", (e: Error) => { clearTimeout(timer); reject(e); });
    });
    const audio = Buffer.concat(chunks);
    if (!audio.length) throw new Error("TTS returned no audio");
    return { audio, voice: VOICE };
  } finally {
    tts.close();
  }
}

router.post("/", async (req, res) => {
  const text = cleanText(String(req.body?.text ?? ""));
  if (!text) return res.status(400).json({ error: "text is required" });

  const key = createHash("sha256").update(`${VOICE}:${text}`).digest("hex");
  let audio = cache.get(key);
  let voiceUsed = VOICE;
  const hit = !!audio;
  if (!audio) {
    try {
      ({ audio, voice: voiceUsed } = await synthesize(text));
    } catch (edgeErr) {
      console.error("Edge TTS failed, trying Google fallback:", (edgeErr as Error).message);
      try {
        audio = await googleTts(text);
        voiceUsed = "google-translate-bn";
      } catch (err) {
        console.error("TTS failed:", (err as Error).message);
        return res.status(502).json({ error: "Voice service unavailable, browser voice will be used" });
      }
    }
    if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value as string);
    cache.set(key, audio);
  }
  res.setHeader("Content-Type", "audio/mpeg");
  res.setHeader("Content-Length", String(audio.length));
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.setHeader("X-TTS-Voice", voiceUsed);
  res.setHeader("X-Cache", hit ? "HIT" : "MISS");
  return res.send(audio);
});

export default router;
