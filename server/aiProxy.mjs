// Gemini API へのサーバー側中継（RECLUSE）。
// - @google/genai SDK をサーバー側だけで使用し、GEMINI_API_KEY はブラウザに渡さない
// - 用途は「服の写真の分析」と「文章（JSON）の生成」だけ。画像生成は受け付けない
//
//   GET  /api/ai/status   → { available }
//   POST /api/ai/analyze  → body: { request: <generateContent 相当の本文> }
import { GoogleGenAI } from '@google/genai';

const MAX_BODY = 15 * 1024 * 1024; // 写真3枚を想定
const DEFAULT_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
const DEPRECATED_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
]);

/** リクエストを検証・整形し、@google/genai の generateContent パラメータに変換する（テキスト出力限定・非推奨パラメータ除外） */
export function buildGenerateParams(request) {
  if (!request || typeof request !== 'object' || !Array.isArray(request.contents)) return null;
  const gc = request.generationConfig && typeof request.generationConfig === 'object' ? request.generationConfig : {};
  const config = {};

  if (typeof request.systemInstruction === 'string' && request.systemInstruction.trim()) {
    config.systemInstruction = request.systemInstruction;
  } else if (request.systemInstruction && typeof request.systemInstruction === 'object') {
    const parts = Array.isArray(request.systemInstruction.parts) ? request.systemInstruction.parts : [];
    const text = parts.map((p) => (typeof p?.text === 'string' ? p.text : '')).filter(Boolean).join('\n');
    if (text) config.systemInstruction = text;
  }

  if (gc.responseMimeType === 'application/json' || gc.responseMimeType === 'text/plain') {
    config.responseMimeType = gc.responseMimeType;
  }
  if (gc.responseJsonSchema && typeof gc.responseJsonSchema === 'object') {
    config.responseJsonSchema = gc.responseJsonSchema;
  } else if (gc.responseSchema && typeof gc.responseSchema === 'object') {
    config.responseSchema = gc.responseSchema;
  }
  if (typeof gc.seed === 'number' && Number.isFinite(gc.seed)) {
    config.seed = gc.seed;
  }
  // gemini-4-hydrogen では temperature / topP / topK / candidateCount・画像/音声出力は渡さない

  return {
    contents: request.contents,
    config,
  };
}

export function resolveModels(envModel) {
  const m = (envModel || '').trim();
  const primary = m && !DEPRECATED_MODELS.has(m) ? m : DEFAULT_MODEL;
  return [...new Set([primary, ...FALLBACK_MODELS])];
}

function extractErrorInfo(err) {
  const rawStatus = Number(err?.status ?? err?.statusCode ?? err?.code);
  const status = Number.isFinite(rawStatus) && rawStatus >= 400 && rawStatus <= 599 ? rawStatus : 502;
  let message = typeof err?.message === 'string' ? err.message : 'Gemini API の呼び出しに失敗しました';
  // SDK が JSON 文字列を message に入れて返すことがあるので中身を取り出す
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

export function createAiProxy(env = process.env) {
  const models = resolveModels(process.env.GEMINI_MODEL || env.GEMINI_MODEL);
  const windowMs = Number(env.AI_RATE_WINDOW_MS || 10 * 60 * 1000);
  const maxHits = Number(env.AI_RATE_MAX || 40);
  const hits = new Map();

  let cachedKey = '';
  let cachedAi = null;
  const getClient = () => {
    const key = (process.env.GEMINI_API_KEY || env.GEMINI_API_KEY || '').trim();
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
  };

  const send = (res, status, obj) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end(JSON.stringify(obj));
  };

  const limited = (ip) => {
    const now = Date.now();
    const list = (hits.get(ip) || []).filter((t) => now - t < windowMs);
    list.push(now);
    hits.set(ip, list);
    if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < windowMs)) hits.delete(k);
    return list.length > maxHits;
  };

  const readBody = (req) =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          reject(Object.assign(new Error('too large'), { status: 413 }));
          req.destroy();
        } else chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });

  return async function aiProxy(req, res, next) {
    const path = (req.url || '').split('?')[0];
    if (!path.startsWith('/api/ai/')) return next ? next() : send(res, 404, { error: { message: 'not found' } });

    const ai = getClient();

    if (path === '/api/ai/status' && req.method === 'GET') {
      return send(res, 200, { available: !!ai, model: models[0] });
    }

    if (path === '/api/ai/analyze' && req.method === 'POST') {
      if (!ai) return send(res, 503, { error: { message: 'サーバーに Gemini API キーが設定されていません' } });
      const ip = (req.headers['x-forwarded-for'] || '').toString().split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';
      if (limited(ip)) return send(res, 429, { error: { message: '短時間に使いすぎです。少し待ってから試してください' } });

      let payload;
      try {
        payload = JSON.parse(await readBody(req));
      } catch (e) {
        return send(res, e.status || 400, { error: { message: e.status === 413 ? '写真が大きすぎます' : '不正なリクエストです' } });
      }
      const params = buildGenerateParams(payload?.request);
      if (!params) return send(res, 400, { error: { message: '不正なリクエストです' } });

      let lastErr = null;
      for (const model of models) {
        try {
          const response = await ai.models.generateContent({
            model,
            contents: params.contents,
            config: params.config,
          });
          const text = typeof response.text === 'string' ? response.text : '';
          return send(res, 200, {
            model,
            text,
            candidates: [{ content: { parts: [{ text }] } }],
          });
        } catch (err) {
          const info = extractErrorInfo(err);
          lastErr = info;
          // モデル非対応(404)・一時高負荷(503)・クォータ上限(429)のときのみ予備モデルへフォールバック
          if (info.status !== 404 && info.status !== 503 && info.status !== 429) {
            return send(res, info.status, { error: { code: info.status, message: info.message } });
          }
        }
      }
      const fallbackErr = lastErr || { status: 502, message: 'Gemini API に接続できませんでした' };
      return send(res, fallbackErr.status, { error: { code: fallbackErr.status, message: fallbackErr.message } });
    }

    return send(res, 404, { error: { message: 'not found' } });
  };
}
