<?php
declare(strict_types=1);

/**
 * RECLUSE — Gemini API サーバー側中継（PHP 8.x / GMOロリポップ対応）
 *
 *   GET  api/ai/status   -> { available, model }
 *   POST api/ai/analyze  -> body: { request: { systemInstruction, contents, generationConfig } }
 *
 * - GEMINI_API_KEY は api/config.php または環境変数からのみ読み込み、ブラウザには絶対に渡さない
 * - 用途は「服の写真分析・文章（JSON）生成」のみ（画像・音声生成や非推奨パラメータは除外）
 */

const MAX_BODY_BYTES = 15 * 1024 * 1024; // 写真3枚を想定
const DEFAULT_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODELS = ['gemini-4-hydrogen', 'gemini-3.1-flash-lite'];
const DEPRECATED_MODELS = [
    'gemini-1.5-flash',
    'gemini-1.5-pro',
    'gemini-pro',
    'gemini-2.0-flash',
    'gemini-2.0-pro',
    'gemini-2.0-flash-thinking',
    'gemini-3.6-flash',
    'gemini-3.5-flash',
    'gemini-3.5-flash-lite',
];

function sendJson(int $status, array $payload): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Content-Type-Options: nosniff');
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function loadConfig(): array
{
    $cfg = [];
    $cfgFile = __DIR__ . '/config.php';
    if (is_file($cfgFile) && is_readable($cfgFile)) {
        $loaded = require $cfgFile;
        if (is_array($loaded)) {
            $cfg = $loaded;
        }
    }

    $apiKey = trim((string) ($cfg['gemini_api_key'] ?? getenv('GEMINI_API_KEY') ?: ''));
    $model = trim((string) ($cfg['gemini_model'] ?? getenv('GEMINI_MODEL') ?: ''));
    $rateMax = max(5, (int) ($cfg['rate_max'] ?? getenv('AI_RATE_MAX') ?: 40));
    $rateWindowSec = max(60, (int) ($cfg['rate_window_sec'] ?? 600));

    return [
        'apiKey' => $apiKey,
        'model' => $model,
        'rateMax' => $rateMax,
        'rateWindowSec' => $rateWindowSec,
    ];
}

function resolveModels(string $envModel): array
{
    $m = trim($envModel);
    $valid = $m !== ''
        && preg_match('/^gemini-[a-z0-9._-]+$/', $m) === 1
        && !in_array($m, DEPRECATED_MODELS, true);
    $primary = $valid ? $m : DEFAULT_MODEL;
    return array_values(array_unique(array_merge([$primary], FALLBACK_MODELS)));
}

function resolveRoute(): string
{
    if (isset($_GET['route']) && is_string($_GET['route'])) {
        return trim($_GET['route'], "/ \t\n\r");
    }
    $pathInfo = (string) ($_SERVER['PATH_INFO'] ?? '');
    return trim($pathInfo, "/ \t\n\r");
}

function clientIp(): string
{
    $forwarded = (string) ($_SERVER['HTTP_X_FORWARDED_FOR'] ?? '');
    if ($forwarded !== '') {
        $first = trim(explode(',', $forwarded)[0]);
        if (filter_var($first, FILTER_VALIDATE_IP) !== false) {
            return $first;
        }
    }
    $remote = (string) ($_SERVER['REMOTE_ADDR'] ?? '');
    return $remote !== '' ? $remote : 'unknown';
}

function isRateLimited(string $ip, int $maxHits, int $windowSec): bool
{
    $dir = rtrim(sys_get_temp_dir(), DIRECTORY_SEPARATOR) . DIRECTORY_SEPARATOR . 'recluse_ai_rl';
    if (!is_dir($dir) && !@mkdir($dir, 0700, true) && !is_dir($dir)) {
        return false;
    }
    $file = $dir . DIRECTORY_SEPARATOR . hash('sha256', $ip) . '.json';
    $fp = @fopen($file, 'c+');
    if ($fp === false) {
        return false;
    }

    $limited = false;
    try {
        if (flock($fp, LOCK_EX)) {
            $raw = stream_get_contents($fp);
            $now = time();
            $hits = [];
            if (is_string($raw) && $raw !== '') {
                $decoded = json_decode($raw, true);
                if (is_array($decoded)) {
                    foreach ($decoded as $ts) {
                        if (is_int($ts) && ($now - $ts) < $windowSec) {
                            $hits[] = $ts;
                        }
                    }
                }
            }
            $hits[] = $now;
            $limited = count($hits) > $maxHits;

            ftruncate($fp, 0);
            rewind($fp);
            fwrite($fp, json_encode($hits));
            fflush($fp);
            flock($fp, LOCK_UN);
        }
    } finally {
        fclose($fp);
    }

    return $limited;
}

function readJsonBody(int $maxBytes): array
{
    $contentLength = (int) ($_SERVER['CONTENT_LENGTH'] ?? 0);
    if ($contentLength > $maxBytes) {
        sendJson(413, ['error' => ['message' => '写真が大きすぎます']]);
    }

    $in = fopen('php://input', 'rb');
    if ($in === false) {
        sendJson(400, ['error' => ['message' => '不正なリクエストです']]);
    }

    $buf = '';
    $total = 0;
    try {
        while (!feof($in)) {
            $chunk = fread($in, 65536);
            if ($chunk === false) {
                break;
            }
            $total += strlen($chunk);
            if ($total > $maxBytes) {
                sendJson(413, ['error' => ['message' => '写真が大きすぎます']]);
            }
            $buf .= $chunk;
        }
    } finally {
        fclose($in);
    }

    $decoded = json_decode($buf, true);
    if (!is_array($decoded)) {
        sendJson(400, ['error' => ['message' => '不正なリクエストです']]);
    }
    return $decoded;
}

/**
 * フロントエンドの request を検証・整形し、Gemini REST API 用ペイロードへ変換する。
 * テキスト/JSON 出力のみ許可し、非推奨サンプリングパラメータを除外する。
 */
function buildRestBody(mixed $request): ?array
{
    if (!is_array($request) || !isset($request['contents']) || !is_array($request['contents']) || count($request['contents']) === 0) {
        return null;
    }

    $body = ['contents' => $request['contents']];

    if (isset($request['systemInstruction'])) {
        $si = $request['systemInstruction'];
        if (is_string($si) && trim($si) !== '') {
            $body['systemInstruction'] = ['parts' => [['text' => $si]]];
        } elseif (is_array($si) && isset($si['parts']) && is_array($si['parts'])) {
            $texts = [];
            foreach ($si['parts'] as $p) {
                if (is_array($p) && isset($p['text']) && is_string($p['text']) && $p['text'] !== '') {
                    $texts[] = $p['text'];
                }
            }
            if (count($texts) > 0) {
                $body['systemInstruction'] = ['parts' => [['text' => implode("\n", $texts)]]];
            }
        }
    }

    $gcIn = (isset($request['generationConfig']) && is_array($request['generationConfig']))
        ? $request['generationConfig']
        : [];
    $gcOut = [];

    if (isset($gcIn['responseMimeType']) && in_array($gcIn['responseMimeType'], ['application/json', 'text/plain'], true)) {
        $gcOut['responseMimeType'] = $gcIn['responseMimeType'];
    }
    if (isset($gcIn['responseJsonSchema']) && is_array($gcIn['responseJsonSchema'])) {
        $gcOut['responseJsonSchema'] = $gcIn['responseJsonSchema'];
    } elseif (isset($gcIn['responseSchema']) && is_array($gcIn['responseSchema'])) {
        $gcOut['responseSchema'] = $gcIn['responseSchema'];
    }
    if (isset($gcIn['seed']) && (is_int($gcIn['seed']) || is_float($gcIn['seed']))) {
        $gcOut['seed'] = (int) $gcIn['seed'];
    }
    // gemini-4-hydrogen では temperature / topP / topK / candidateCount・画像/音声出力は渡さない

    if (count($gcOut) > 0) {
        $body['generationConfig'] = $gcOut;
    }

    return $body;
}

function callGemini(string $apiKey, string $model, array $body): array
{
    if (!function_exists('curl_init')) {
        return ['ok' => false, 'status' => 500, 'message' => 'サーバーで PHP cURL 拡張が有効になっていません'];
    }

    $url = 'https://generativelanguage.googleapis.com/v1beta/models/' . rawurlencode($model) . ':generateContent';
    $jsonBody = json_encode($body, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($jsonBody === false) {
        return ['ok' => false, 'status' => 400, 'message' => 'リクエストの変換に失敗しました'];
    }

    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $jsonBody,
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_TIMEOUT => 55,
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_HTTPHEADER => [
            'Content-Type: application/json; charset=utf-8',
            'x-goog-api-key: ' . $apiKey,
            'User-Agent: aistudio-build',
        ],
    ]);

    $raw = curl_exec($ch);
    $curlErr = curl_error($ch);
    $httpCode = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);

    if ($raw === false) {
        return ['ok' => false, 'status' => 502, 'message' => 'Gemini API への通信に失敗しました' . ($curlErr !== '' ? ' (' . $curlErr . ')' : '')];
    }

    $parsed = json_decode($raw, true);
    if ($httpCode < 200 || $httpCode >= 300) {
        $msg = 'Gemini API の呼び出しに失敗しました';
        if (is_array($parsed) && isset($parsed['error']['message']) && is_string($parsed['error']['message'])) {
            $msg = $parsed['error']['message'];
        }
        $status = ($httpCode >= 400 && $httpCode <= 599) ? $httpCode : 502;
        return ['ok' => false, 'status' => $status, 'message' => $msg];
    }

    $textParts = [];
    if (is_array($parsed) && isset($parsed['candidates'][0]['content']['parts']) && is_array($parsed['candidates'][0]['content']['parts'])) {
        foreach ($parsed['candidates'][0]['content']['parts'] as $part) {
            if (!is_array($part)) {
                continue;
            }
            if (!empty($part['thought'])) {
                continue;
            }
            if (isset($part['text']) && is_string($part['text'])) {
                $textParts[] = $part['text'];
            }
        }
    }

    return [
        'ok' => true,
        'status' => 200,
        'text' => implode('', $textParts),
    ];
}

// ---------------------------------------------------------------------------
// エントリーポイント
// ---------------------------------------------------------------------------
$config = loadConfig();
$models = resolveModels($config['model']);
$method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
$route = resolveRoute();

if ($route === 'status' && $method === 'GET') {
    sendJson(200, [
        'available' => $config['apiKey'] !== '',
        'model' => $models[0],
    ]);
}

if ($route === 'analyze' && $method === 'POST') {
    if ($config['apiKey'] === '') {
        sendJson(503, ['error' => ['message' => 'サーバーに Gemini API キーが設定されていません（api/config.php を確認してください）']]);
    }

    $contentType = strtolower((string) ($_SERVER['CONTENT_TYPE'] ?? ''));
    if ($contentType !== '' && !str_contains($contentType, 'application/json')) {
        sendJson(415, ['error' => ['message' => 'Content-Type は application/json を指定してください']]);
    }

    if (isRateLimited(clientIp(), $config['rateMax'], $config['rateWindowSec'])) {
        sendJson(429, ['error' => ['message' => '短時間に使いすぎです。少し待ってから試してください']]);
    }

    $payload = readJsonBody(MAX_BODY_BYTES);
    $restBody = buildRestBody($payload['request'] ?? null);
    if ($restBody === null) {
        sendJson(400, ['error' => ['message' => '不正なリクエストです']]);
    }

    $lastErr = null;
    foreach ($models as $model) {
        $result = callGemini($config['apiKey'], $model, $restBody);
        if ($result['ok']) {
            $text = $result['text'];
            sendJson(200, [
                'model' => $model,
                'text' => $text,
                'candidates' => [
                    ['content' => ['parts' => [['text' => $text]]]],
                ],
            ]);
        }

        $lastErr = $result;
        // モデル非対応(404)・一時高負荷(503)・クォータ上限(429)のときのみ予備モデルへフォールバック
        if (!in_array($result['status'], [404, 429, 503], true)) {
            sendJson($result['status'], ['error' => ['code' => $result['status'], 'message' => $result['message']]]);
        }
    }

    $fallbackStatus = $lastErr['status'] ?? 502;
    $fallbackMsg = $lastErr['message'] ?? 'Gemini API に接続できませんでした';
    sendJson($fallbackStatus, ['error' => ['code' => $fallbackStatus, 'message' => $fallbackMsg]]);
}

sendJson(404, ['error' => ['message' => 'not found']]);
