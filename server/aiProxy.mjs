// Gemini API へのサーバー側中継（RECLUSE）。
// - @google/genai SDK をサーバー側だけで使用し、GEMINI_API_KEY はブラウザに渡さない
// - 用途は「服の写真の分析」と「文章（JSON）の生成」だけ。画像生成は受け付けない
//
//   GET  /api/ai/status   → { available }
//   POST /api/ai/analyze  → body: { request: <generateContent 相当の本文> }
import { GoogleGenAI, ThinkingLevel } from '@google/genai';

const MAX_BODY = 15 * 1024 * 1024; // 写真3枚を想定
const DEFAULT_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite', 'gemini-2.5-flash'];
export const MODEL_TIMEOUT_MS = 24_000;
export const TOTAL_REQUEST_BUDGET_MS = 48_000;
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

export function normalizeApiKey(raw) {
  return String(raw || '').trim().replace(/^(['"])(.*)\1$/, '$2').trim();
}

export function shouldFallbackModelError(info) {
  if (!info) return false;
  if (info.status === 404 || info.status === 408 || info.status === 429 || info.status === 503 || info.status === 504) {
    return true;
  }
  if (info.status === 403 && !/API_KEY_INVALID|API key not valid|referer/i.test(info.message || '')) {
    return true;
  }
  return false;
}

export function isSchemaUnsupportedError(info, config) {
  if (!info || info.status !== 400 || !config?.responseJsonSchema) return false;
  const msg = info.message || '';
  if (/API_KEY_INVALID|API key not valid/i.test(msg)) return false;
  return /schema|responseJsonSchema|anyOf|JSON|INVALID_ARGUMENT/i.test(msg);
}

/** モデルごとの最適な低レイテンシ設定を付与する（ロリポップの60秒制限内で確実に返答させるため） */
export function configForModel(baseConfig, model) {
  const next = { ...baseConfig };
  if (/^gemini-4-/i.test(model)) {
    next.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
  } else if (/^gemini-2\.5-/i.test(model)) {
    next.thinkingConfig = { thinkingBudget: 0 };
  }
  return next;
}

/** responseJsonSchema 非対応モデル向けにスキーマ指定をシステム指示へ移す */
export function stripResponseJsonSchema(config) {
  const { responseJsonSchema, ...rest } = config;
  if (!responseJsonSchema) return rest;
  const schemaNote = `\n\n# 厳守するJSONスキーマ\n次の JSON Schema に厳密に従う JSON オブジェクトのみを出力してください（説明文やMarkdown記号は不要）:\n${JSON.stringify(responseJsonSchema)}`;
  return {
    ...rest,
    responseMimeType: 'application/json',
    systemInstruction: `${rest.systemInstruction || ''}${schemaNote}`.trim(),
  };
}

/** 直前に成功したモデルを先頭へ並べ替え、毎回の 404 フォールバック待ちを省く */
export function orderModelsWithCache(models, cachedModel) {
  if (!cachedModel || !models.includes(cachedModel)) return models;
  return [cachedModel, ...models.filter((m) => m !== cachedModel)];
}

/** AbortSignal とタイマーを組み合わせて、モデル呼び出しが無限に待機しないようにする */
export async function callWithTimeout(fn, timeoutMs) {
  const controller = new AbortController();
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(Object.assign(new Error('AIの応答がタイムアウトしました'), { status: 504 }));
    }, Math.max(1000, timeoutMs));
  });
  try {
    return await Promise.race([fn(controller.signal), timeoutPromise]);
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw Object.assign(new Error('AIの応答がタイムアウトしました'), { status: 504 });
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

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

export function extractErrorInfo(err) {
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
  const baseModels = resolveModels(process.env.GEMINI_MODEL || env.GEMINI_MODEL);
  const windowMs = Number(env.AI_RATE_WINDOW_MS || 10 * 60 * 1000);
  const maxHits = Number(env.AI_RATE_MAX || 40);
  const hits = new Map();

  let cachedKey = '';
  let cachedAi = null;
  let lastWorkingModel = '';
  const getClient = () => {
    const key = normalizeApiKey(process.env.GEMINI_API_KEY || env.GEMINI_API_KEY);
    if (!key) return null;
    if (key !== cachedKey || !cachedAi) {
      cachedKey = key;
      lastWorkingModel = '';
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
      const ordered = orderModelsWithCache(baseModels, lastWorkingModel);
      return send(res, 200, { available: !!ai, model: ordered[0] });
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

      const models = orderModelsWithCache(baseModels, lastWorkingModel);
      const deadline = Date.now() + TOTAL_REQUEST_BUDGET_MS;
      let lastErr = null;
      for (const model of models) {
        const remaining = deadline - Date.now();
        if (remaining < 2000) {
          lastErr = { status: 504, message: 'AIの応答に時間がかかりすぎたため中断しました。もう一度ためしてください' };
          break;
        }
        const baseCfg = configForModel(params.config, model);
        const attempt = async (cfg) => {
          const budget = Math.min(MODEL_TIMEOUT_MS, Math.max(2000, deadline - Date.now()));
          return callWithTimeout(
            (signal) =>
              ai.models.generateContent({
                model,
                contents: params.contents,
                config: { ...cfg, abortSignal: signal },
              }),
            budget,
          );
        };
        try {
          const response = await attempt(baseCfg);
          const text = typeof response.text === 'string' ? response.text : '';
          lastWorkingModel = model;
          return send(res, 200, {
            model,
            text,
            candidates: [{ content: { parts: [{ text }] } }],
          });
        } catch (err) {
          let info = extractErrorInfo(err);
          if (isSchemaUnsupportedError(info, baseCfg) && deadline - Date.now() > 4000) {
            try {
              const response = await attempt(stripResponseJsonSchema(baseCfg));
              const text = typeof response.text === 'string' ? response.text : '';
              lastWorkingModel = model;
              return send(res, 200, {
                model,
                text,
                candidates: [{ content: { parts: [{ text }] } }],
              });
            } catch (retryErr) {
              info = extractErrorInfo(retryErr);
            }
          }
          lastErr = info;
          if (!shouldFallbackModelError(info)) {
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
