// Astro API ルート（/api/ai/*・/api/brands/*）用のサーバーハンドラ。
// ロリポップ！デプロイナウの「環境変数」タブに設定した GEMINI_API_KEY をサーバー側だけで読み込み、
// ブラウザへ一切露出させずに Gemini API 呼び出しと 7,654 ブランド SQLite 検索を提供する。
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { buildGenerateParams, resolveModels } from './aiProxy.mjs';
import { openBrandDb } from './brandDb.mjs';

const MAX_BODY = 15 * 1024 * 1024;
const hits = new Map();

let cachedKey = '';
let cachedAi = null;

function getAiClient() {
  const key = (process.env.GEMINI_API_KEY || '').trim();
  if (!key) return null;
  if (key !== cachedKey || !cachedAi) {
    cachedKey = key;
    cachedAi = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: {
          'User-Agent': 'aistudio-build',
        },
      },
    });
  }
  return cachedAi;
}

function jsonResponse(obj, status = 200, cacheControl = 'no-store') {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function isRateLimited(ip) {
  const windowMs = Number(process.env.AI_RATE_WINDOW_MS || 10 * 60 * 1000);
  const maxHits = Number(process.env.AI_RATE_MAX || 40);
  const now = Date.now();
  const list = (hits.get(ip) || []).filter((t) => now - t < windowMs);
  list.push(now);
  hits.set(ip, list);
  if (hits.size > 5000) {
    for (const [k, v] of hits) {
      if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    }
  }
  return list.length > maxHits;
}

function extractErrorInfo(err) {
  const rawStatus = Number(err?.status ?? err?.statusCode ?? err?.code);
  const status = Number.isFinite(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 502;
  let message = typeof err?.message === 'string' ? err.message : 'Gemini API の呼び出しに失敗しました';
  try {
    const parsed = JSON.parse(message);
    if (parsed?.error?.message) {
      message = parsed.error.message;
      const innerCode = Number(parsed.error.code);
      if (Number.isFinite(innerCode) && innerCode >= 400 && innerCode <= 599) {
        return { status: innerCode, message };
      }
    }
  } catch {
    /* plain text message */
  }
  return { status, message };
}

function clientIp(request) {
  const forwarded = request.headers.get('x-forwarded-for') || '';
  const first = forwarded.split(',')[0].trim();
  return first || request.headers.get('x-real-ip') || 'unknown';
}

export async function handleAiStatus() {
  const models = resolveModels(process.env.GEMINI_MODEL);
  const ai = getAiClient();
  return jsonResponse({ available: !!ai, model: models[0] }, 200, 'no-store');
}

export async function handleAiAnalyze({ request }) {
  const ai = getAiClient();
  if (!ai) {
    return jsonResponse({ error: { message: 'サーバーに Gemini API キーが設定されていません（環境変数 GEMINI_API_KEY を設定してください）' } }, 503);
  }

  const contentType = (request.headers.get('content-type') || '').toLowerCase();
  if (contentType && !contentType.includes('application/json')) {
    return jsonResponse({ error: { message: 'Content-Type は application/json を指定してください' } }, 415);
  }

  const declaredLen = Number(request.headers.get('content-length') || 0);
  if (Number.isFinite(declaredLen) && declaredLen > MAX_BODY) {
    return jsonResponse({ error: { message: '写真が大きすぎます' } }, 413);
  }

  if (isRateLimited(clientIp(request))) {
    return jsonResponse({ error: { message: '短時間に使いすぎです。少し待ってから試してください' } }, 429);
  }

  let rawText;
  try {
    rawText = await request.text();
  } catch {
    return jsonResponse({ error: { message: '不正なリクエストです' } }, 400);
  }
  if (Buffer.byteLength(rawText, 'utf8') > MAX_BODY) {
    return jsonResponse({ error: { message: '写真が大きすぎます' } }, 413);
  }

  let payload;
  try {
    payload = JSON.parse(rawText);
  } catch {
    return jsonResponse({ error: { message: '不正なリクエストです' } }, 400);
  }

  const params = buildGenerateParams(payload?.request);
  if (!params) {
    return jsonResponse({ error: { message: '不正なリクエストです' } }, 400);
  }

  const models = resolveModels(process.env.GEMINI_MODEL);
  let lastErr = null;
  for (const model of models) {
    try {
      const response = await ai.models.generateContent({
        model,
        contents: params.contents,
        config: params.config,
      });
      const text = typeof response.text === 'string' ? response.text : '';
      return jsonResponse({
        model,
        text,
        candidates: [{ content: { parts: [{ text }] } }],
      });
    } catch (err) {
      const info = extractErrorInfo(err);
      lastErr = info;
      if (info.status !== 404 && info.status !== 503 && info.status !== 429) {
        return jsonResponse({ error: { code: info.status, message: info.message } }, info.status);
      }
    }
  }
  const fallbackErr = lastErr || { status: 502, message: 'Gemini API に接続できませんでした' };
  return jsonResponse({ error: { code: fallbackErr.status, message: fallbackErr.message } }, fallbackErr.status);
}

// ---------------------------------------------------------------------------
// 7,654 ブランド SQLite データベース API
// ---------------------------------------------------------------------------
let cachedDb = null;
let dbError = null;

function resolveBrandDbPath() {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    process.env.BRAND_DB_PATH,
    resolve(process.cwd(), 'data/brands.sqlite'),
    resolve(process.cwd(), 'dist/server/data/brands.sqlite'),
    resolve(process.cwd(), 'server/data/brands.sqlite'),
    resolve(here, 'data/brands.sqlite'),
    resolve(here, '../data/brands.sqlite'),
    resolve(here, '../../data/brands.sqlite'),
  ].filter(Boolean);
  return candidates.find((p) => existsSync(p)) || candidates[0];
}

function ensureDb() {
  if (cachedDb) return cachedDb;
  try {
    const file = resolveBrandDbPath();
    cachedDb = openBrandDb(file);
    dbError = null;
  } catch (e) {
    dbError = e;
  }
  return cachedDb;
}

export async function handleBrands({ params, url }) {
  const db = ensureDb();
  if (!db) {
    return jsonResponse(
      { available: false, error: dbError ? String(dbError.message) : 'ブランドのデータベースが見つかりません' },
      503,
      'no-store',
    );
  }
  try {
    const action = params?.action || '';
    const sp = url.searchParams;
    if (action === 'status') return jsonResponse(db.status(), 200, 'no-store');
    if (action === 'match') return jsonResponse(db.match((sp.get('text') || '').slice(0, 120)), 200, 'public, max-age=300');
    if (action === 'search') {
      return jsonResponse(
        db.search((sp.get('q') || '').slice(0, 80), sp.get('tier') || null, sp.get('limit'), sp.get('offset')),
        200,
        'public, max-age=300',
      );
    }
    if (action === 'get') return jsonResponse(db.get(sp.get('id')), 200, 'public, max-age=300');
    if (action === 'products') return jsonResponse(db.products(sp.get('id')), 200, 'public, max-age=300');
    return jsonResponse({ error: 'not found' }, 404, 'no-store');
  } catch (e) {
    return jsonResponse({ error: String(e.message) }, 500, 'no-store');
  }
}
