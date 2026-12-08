// Gemini プロバイダ。用途は「送られた服の写真の分析」と「文章（JSON）の生成」だけ。画像生成は行わない。
// すべての呼び出しはサーバー（/api/ai/analyze）経由で行い、APIキーはブラウザに置かない。
import type { AnalysisProvider } from './provider';
import { RESPONSE_SCHEMA, SYSTEM_INSTRUCTION, buildUserPrompt } from './prompt';

export class GeminiError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

function toInlinePart(dataUrl: string) {
  const [meta, data] = dataUrl.split(',');
  const mimeType = meta.match(/data:(.*?);/)?.[1] ?? 'image/jpeg';
  return { inlineData: { mimeType, data } };
}

const API_BASE = import.meta.env.BASE_URL;
const CLIENT_TIMEOUT_MS = 52_000;
const STATUS_TIMEOUT_MS = 6_000;

async function callServer(request: unknown) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${API_BASE}api/ai/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ request }),
      signal: controller.signal,
    });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') {
      throw new GeminiError('AIの応答がタイムアウトしました。もう一度ためすか、下のボタンから自分で入力して判定してください', 504);
    }
    throw new GeminiError('通信できませんでした。ネットワークを確認してください', 0);
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json())?.error?.message ?? '';
    } catch {
      /* non-JSON gateway error */
    }
    const shortDetail = detail ? `（詳細: ${detail.slice(0, 140)}）` : '';
    if (res.status === 504 || res.status === 408)
      throw new GeminiError(`AIの応答がタイムアウトしました。もう一度ためすか、写真サイズを小さくしてください${shortDetail}`, res.status);
    if (res.status === 429 && /per day|PerDay|daily|quota|RESOURCE_EXHAUSTED/i.test(detail))
      throw new GeminiError('AIの利用上限（トークン上限）に達しました', 429);
    if (res.status === 429) throw new GeminiError('AIの利用上限またはアクセス集中に達しました', 429);
    if (/referer/i.test(detail))
      throw new GeminiError(`APIキーのHTTPリファラー制限により拒否されました。Google Cloud側で制限を解除してください${shortDetail}`, res.status);
    if (res.status === 401 || /API key not valid|API_KEY_INVALID|PERMISSION_DENIED/i.test(detail))
      throw new GeminiError(`Gemini API キーが無効または権限不足です（環境変数 GEMINI_API_KEY を確認してください）${shortDetail}`, res.status);
    if (res.status === 403)
      throw new GeminiError(`サーバーへのアクセスが拒否されました（403）${shortDetail}`, res.status);
    if (res.status === 413) throw new GeminiError('写真が大きすぎます', 413);
    throw new GeminiError(`判定できませんでした（${res.status}）${detail ? `：${detail.slice(0, 120)}` : ''}`, res.status);
  }
  try {
    return await res.json();
  } catch {
    throw new GeminiError('サーバーからの応答を読み取れませんでした。もう一度ためしてください', 502);
  }
}

type Part = { text?: string; thought?: boolean };

function textOf(json: any): string {
  if (typeof json?.text === 'string' && json.text.trim()) return json.text;
  const parts: Part[] = json?.candidates?.[0]?.content?.parts ?? [];
  return parts.filter((p) => p.text && !p.thought).map((p) => p.text).join('');
}

function parseJson(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '');
  if (!cleaned) {
    throw new GeminiError('AIから応答が空で返りました。もう一度ためしてください');
  }
  try {
    return JSON.parse(cleaned);
  } catch {
    const m = cleaned.match(/\{[\s\S]*\}/);
    if (m) return JSON.parse(m[0]);
    throw new GeminiError('AIの応答を読み取れませんでした。もう一度ためしてください');
  }
}

function attachSearchMeta(parsed: unknown): unknown {
  if (!parsed || typeof parsed !== 'object') return parsed;
  const obj = parsed as Record<string, unknown>;
  const queries = Array.isArray(obj.searchQueries)
    ? obj.searchQueries.filter((q: unknown): q is string => typeof q === 'string' && !!q.trim()).slice(0, 4)
    : [];
  const summary = typeof obj.searchSummary === 'string' ? obj.searchSummary.trim() : '';
  if (summary || queries.length) {
    obj.aiSearch = { summary, queries, sources: [] };
  }
  return obj;
}

export const geminiAnalysisProvider: AnalysisProvider = {
  name: 'gemini',
  async analyze({ photos, reason }) {
    const images = [photos.whole, photos.tag, photos.damage].filter((x): x is string => !!x);
    const parts = [...images.map(toInlinePart), { text: buildUserPrompt(reason, !!photos.tag, !!photos.damage) }];
    const base = { systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] } };
    const schemaPrompt = `次の JSON Schema に厳密に従う JSON オブジェクトのみを出力してください（前置きやコードブロック以外の説明文は不要）:\n${JSON.stringify(RESPONSE_SCHEMA)}`;

    // 構造化 JSON スキーマ指定モードで Gemini に写真を分析・推論（AIサーチ）させる
    try {
      const json = await callServer({
        ...base,
        contents: [{ role: 'user', parts }],
        generationConfig: { responseMimeType: 'application/json', responseJsonSchema: RESPONSE_SCHEMA },
      });
      return attachSearchMeta(parseJson(textOf(json)));
    } catch (e) {
      // スキーマ指定が受け付けられない場合のみプロンプト指定で再試行（APIキーエラー時は再試行しない）
      if (!(e instanceof GeminiError) || e.status !== 400 || /API キー/.test(e.message)) throw e;
      const json = await callServer({
        ...base,
        contents: [{ role: 'user', parts: [...parts, { text: schemaPrompt }] }],
        generationConfig: { responseMimeType: 'application/json' },
      });
      return attachSearchMeta(parseJson(textOf(json)));
    }
  },
};

/** アプリのサーバーで AI 判定が使えるか */
export async function fetchServerStatus(): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), STATUS_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_BASE}api/ai/status`, { cache: 'no-store', signal: controller.signal });
    if (!res.ok) return false;
    return !!(await res.json())?.available;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}
