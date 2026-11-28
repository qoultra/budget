// Быстрый ввод траты с iPhone (iOS Shortcut) — serverless-функция Vercel.
//
// POST /api/spend
//   Authorization: Bearer <SPEND_TOKEN>
//   { "amount": 12.5, "kind": "day" | "oneoff", "name": "бензин", "date": "2026-11-28",
//     "need": true, "planned": false }
//   kind=day    → обычная трата в entries (дневной лимит), name не нужен
//   kind=oneoff → разовый расход в periods.extras (как «Разовое» в приложении)
//
// Авторизация: личный токен в переменной окружения Vercel (SPEND_TOKEN), сравнение
// за постоянное время. Service-key Supabase живёт только здесь, на сервере, и в клиент
// не попадает. Переменные: SPEND_TOKEN, SPEND_USER_ID, SUPABASE_SERVICE_ROLE_KEY,
// SUPABASE_URL (или VITE_SUPABASE_URL).
import { createClient } from "@supabase/supabase-js";
import { timingSafeEqual } from "node:crypto";

const safeEqual = (a, b) => {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
};
const parseNum = (v) => { const n = parseFloat(String(v ?? "").replace(/\s/g, "").replace(",", ".")); return isFinite(n) ? n : NaN; };
// «сегодня» по часовому поясу пользователя, а не сервера Vercel
const todayStr = () => new Intl.DateTimeFormat("en-CA", { timeZone: process.env.SPEND_TZ || "Europe/Rome" }).format(new Date());

export default async function handler(req, res) {
  if (req.method !== "POST") { res.setHeader("Allow", "POST"); return res.status(405).json({ error: "POST only" }); }

  const token = process.env.SPEND_TOKEN, uid = process.env.SPEND_USER_ID;
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!token || !uid || !url || !key) return res.status(500).json({ error: "server not configured" });

  const auth = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!safeEqual(auth, token)) return res.status(401).json({ error: "unauthorized" });

  let body = req.body || {};
  if (typeof body === "string") { try { body = JSON.parse(body || "{}"); } catch { return res.status(400).json({ error: "bad json" }); } }

  const amount = Math.round(parseNum(body.amount) * 100) / 100;
  if (!isFinite(amount) || amount <= 0 || amount > 100000) return res.status(400).json({ error: "bad amount" });
  const kind = body.kind === "oneoff" ? "oneoff" : "day";
  const name = String(body.name || "").trim().slice(0, 80);
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || "")) ? body.date : todayStr();

  const sb = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const { data: per, error: perErr } = await sb.from("periods").select("id, extras")
    .eq("user_id", uid).eq("status", "active").order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (perErr) return res.status(500).json({ error: perErr.message });
  if (!per) return res.status(409).json({ error: "no active period" });

  if (kind === "day") {
    const { error } = await sb.from("entries").insert({ user_id: uid, period_id: per.id, spent_on: date, amount });
    if (error) return res.status(500).json({ error: error.message });
  } else {
    const item = { name: name || "Расход", amount, date, addedOn: todayStr(), need: body.need !== false, planned: !!body.planned };
    const { error } = await sb.from("periods").update({ extras: [...(per.extras || []), item] }).eq("id", per.id);
    if (error) return res.status(500).json({ error: error.message });
  }
  return res.status(200).json({ ok: true, kind, amount, date, name: kind === "oneoff" ? (name || "Расход") : undefined });
}
