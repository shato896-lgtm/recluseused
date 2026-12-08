<?php
declare(strict_types=1);

/**
 * RECLUSE — ブランドデータベース API（PHP 8.x PDO SQLite / GMOロリポップ対応）
 *
 *   GET api/brands/status
 *   GET api/brands/search?q=&tier=&limit=&offset=
 *   GET api/brands/match?text=
 *   GET api/brands/get?id=
 *   GET api/brands/products?id=
 *
 * - data/brands.sqlite を読み取り専用（PRAGMA query_only = ON）で開く
 * - すべての SQL はプリペアドステートメントでパラメータ化
 * - PHP SQLite に FTS5 が含まれない環境でも LIKE 検索へ自動フォールバック
 */

const BRAND_COLS = 'b.id, b.name, b.name_ja, b.aliases, b.tier, b.tier_src, b.p, b.r, b.risk, b.outer, b.country, b.founded, b.parent, b.website, b.wiki_en, b.wiki_ja, b.descr, b.qid, b.links, b.sources, b.curated, b.logo';

function sendJson(int $status, mixed $payload, bool $cacheable = false): never
{
    http_response_code($status);
    header('Content-Type: application/json; charset=utf-8');
    header('X-Content-Type-Options: nosniff');
    header('Cache-Control: ' . ($cacheable && $status === 200 ? 'public, max-age=300' : 'no-store'));
    echo json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

function resolveRoute(): string
{
    if (isset($_GET['route']) && is_string($_GET['route'])) {
        return trim($_GET['route'], "/ \t\n\r");
    }
    $pathInfo = (string) ($_SERVER['PATH_INFO'] ?? '');
    return trim($pathInfo, "/ \t\n\r");
}

/**
 * 表記ゆれをそろえる（server/norm.mjs・src/lib/appraise.ts と同じ規則）
 */
function normText(string $s): string
{
    if (class_exists('Normalizer')) {
        $kd = Normalizer::normalize($s, Normalizer::FORM_KD);
        if (is_string($kd)) {
            $s = $kd;
        }
        $s = (string) preg_replace('/[\x{0300}-\x{036f}]/u', '', $s);
        $kc = Normalizer::normalize($s, Normalizer::FORM_KC);
        if (is_string($kc)) {
            $s = $kc;
        }
    } elseif (function_exists('mb_convert_kana')) {
        $s = mb_convert_kana($s, 'asKV', 'UTF-8');
    }

    $s = function_exists('mb_strtolower') ? mb_strtolower($s, 'UTF-8') : strtolower($s);

    // ひらがな (ぁ-ゖ) -> カタカナ (+0x60)
    $s = (string) preg_replace_callback('/[\x{3041}-\x{3096}]/u', static function (array $m): string {
        $cp = mb_ord($m[0], 'UTF-8');
        return $cp !== false ? mb_chr($cp + 0x60, 'UTF-8') : $m[0];
    }, $s);

    $s = (string) preg_replace('/[\s・･.\-‐－_\'’‘`"“”&＆,，。、\/／()（）!！:：;+＋#＃*~〜!?？@]/u', '', $s);
    $s = str_replace(['ø', 'æ'], ['o', 'ae'], $s);
    return $s;
}

function isAscii(string $s): bool
{
    return preg_match('/^[\x00-\x7f]+$/', $s) === 1;
}

function strLenU(string $s): int
{
    return function_exists('mb_strlen') ? mb_strlen($s, 'UTF-8') : strlen($s);
}

function strSliceU(string $s, int $start, ?int $length = null): string
{
    if (function_exists('mb_substr')) {
        return $length === null ? mb_substr($s, $start, null, 'UTF-8') : mb_substr($s, $start, $length, 'UTF-8');
    }
    return $length === null ? substr($s, $start) : substr($s, $start, $length);
}

function trigrams(string $s): array
{
    $len = strLenU($s);
    $set = [];
    for ($i = 0; $i + 3 <= $len; $i++) {
        $set[strSliceU($s, $i, 3)] = true;
    }
    return array_keys($set);
}

function dice(string $a, string $b): float
{
    $A = array_flip(trigrams($a));
    $B = array_flip(trigrams($b));
    if (count($A) === 0 || count($B) === 0) {
        return 0.0;
    }
    $n = 0;
    foreach ($A as $gram => $_) {
        if (isset($B[$gram])) {
            $n++;
        }
    }
    return (2.0 * $n) / (count($A) + count($B));
}

function escapeLike(string $s): string
{
    return str_replace(['!', '%', '_'], ['!!', '!%', '!_'], $s);
}

function bindAndExecute(PDOStatement $stmt, array $params): PDOStatement
{
    foreach (array_values($params) as $idx => $val) {
        $type = is_int($val) ? PDO::PARAM_INT : ($val === null ? PDO::PARAM_NULL : PDO::PARAM_STR);
        $stmt->bindValue($idx + 1, $val, $type);
    }
    $stmt->execute();
    return $stmt;
}

function rowToJson(?array $row): ?array
{
    if ($row === null) {
        return null;
    }
    $aliases = json_decode((string) ($row['aliases'] ?? '[]'), true);
    $sources = json_decode((string) ($row['sources'] ?? '[]'), true);

    return [
        'id' => (int) $row['id'],
        'name' => $row['name'],
        'nameJa' => $row['name_ja'],
        'aliases' => is_array($aliases) ? $aliases : [],
        'tier' => $row['tier'],
        'tierSrc' => $row['tier_src'],
        'p' => $row['p'] !== null ? (float) $row['p'] : null,
        'r' => $row['r'] !== null ? (float) $row['r'] : null,
        'risk' => (string) ($row['risk'] ?? ''),
        'outer' => (bool) $row['outer'],
        'origin' => (string) ($row['country'] ?? ''),
        'founded' => $row['founded'] !== null ? (int) $row['founded'] : null,
        'parent' => $row['parent'],
        'website' => $row['website'],
        'wikiEn' => $row['wiki_en'],
        'wikiJa' => $row['wiki_ja'],
        'desc' => $row['descr'],
        'qid' => $row['qid'],
        'links' => (int) ($row['links'] ?? 0),
        'sources' => is_array($sources) ? $sources : [],
        'curated' => (bool) $row['curated'],
        'logo' => $row['logo'] ?? null,
    ];
}

function openDb(): PDO
{
    $dbPath = dirname(__DIR__) . '/data/brands.sqlite';
    if (!is_file($dbPath) || !is_readable($dbPath)) {
        sendJson(503, ['available' => false, 'error' => 'ブランドのデータベースが見つかりません（data/brands.sqlite）']);
    }
    if (!extension_loaded('pdo_sqlite')) {
        sendJson(503, ['available' => false, 'error' => 'サーバーで PHP pdo_sqlite 拡張が有効になっていません']);
    }
    try {
        $pdo = new PDO('sqlite:' . $dbPath, null, null, [
            PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
            PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        ]);
        $pdo->exec('PRAGMA query_only = ON');
        return $pdo;
    } catch (Throwable $e) {
        sendJson(503, ['available' => false, 'error' => 'データベースを開けませんでした']);
    }
}

function handleStatus(PDO $pdo): array
{
    $metaRows = $pdo->query('SELECT k, v FROM meta')->fetchAll();
    $meta = [];
    foreach ($metaRows as $r) {
        $meta[(string) $r['k']] = $r['v'];
    }

    $tierRows = $pdo->query('SELECT tier, COUNT(*) AS n FROM brand GROUP BY tier')->fetchAll();
    $tiers = [];
    foreach ($tierRows as $r) {
        $tiers[(string) $r['tier']] = (int) $r['n'];
    }

    $sources = json_decode((string) ($meta['sources'] ?? '{}'), true);

    return [
        'available' => true,
        'total' => (int) ($meta['total'] ?? 0),
        'curated' => (int) ($meta['curated'] ?? 0),
        'products' => (int) ($meta['products'] ?? 0),
        'productsWikidata' => (int) ($meta['productsWikidata'] ?? 0),
        'companies' => (int) ($meta['companies'] ?? 0),
        'sources' => is_array($sources) ? $sources : new stdClass(),
        'builtAt' => $meta['builtAt'] ?? null,
        'tiers' => $tiers,
    ];
}

function handleGet(PDO $pdo, int $id): ?array
{
    $stmt = $pdo->prepare('SELECT ' . BRAND_COLS . ' FROM brand b WHERE b.id = ?');
    $stmt->execute([$id]);
    $row = $stmt->fetch();
    return $row !== false ? rowToJson($row) : null;
}

function handleProducts(PDO $pdo, int $id): array
{
    $stmt = $pdo->prepare(
        'SELECT name, aliases, code, category, years, mult, descr, qid, wiki_en, wiki_ja, source, colors, image '
        . 'FROM product WHERE brand_id = ? ORDER BY (source = ?) DESC, links DESC, name LIMIT 300'
    );
    $stmt->execute([$id, 'curated']);
    $out = [];
    foreach ($stmt->fetchAll() as $p) {
        $aliases = json_decode((string) ($p['aliases'] ?? '[]'), true);
        $p['aliases'] = is_array($aliases) ? $aliases : [];
        if ($p['mult'] !== null) {
            $p['mult'] = (float) $p['mult'];
        }
        $out[] = $p;
    }
    return $out;
}

function keysIn(PDO $pdo, array $list): array
{
    if (count($list) === 0) {
        return [];
    }
    $ph = implode(',', array_fill(0, count($list), '?'));
    $stmt = $pdo->prepare('SELECT k.key, ' . BRAND_COLS . " FROM brand_key k JOIN brand b ON b.id = k.brand_id WHERE k.key IN ($ph)");
    $stmt->execute(array_values($list));
    return $stmt->fetchAll();
}

function handleMatch(PDO $pdo, string $text): ?array
{
    $n = normText($text);
    if ($n === '') {
        return null;
    }

    // 1. 完全一致
    $exactStmt = $pdo->prepare(
        'SELECT ' . BRAND_COLS . ' FROM brand_key k JOIN brand b ON b.id = k.brand_id '
        . 'WHERE k.key = ? ORDER BY b.curated DESC, b.links DESC LIMIT 1'
    );
    $exactStmt->execute([$n]);
    $exact = $exactStmt->fetch();
    if ($exact !== false) {
        return ['brand' => rowToJson($exact), 'how' => 'exact', 'score' => 1];
    }

    // 2. 部分文字列一致（長いブランド名を優先）
    $len = strLenU($n);
    $subs = [];
    for ($i = 0; $i < $len; $i++) {
        $maxJ = min($len, $i + 40);
        for ($j = $i + 2; $j <= $maxJ; $j++) {
            $s = strSliceU($n, $i, $j - $i);
            $sLen = $j - $i;
            if ($sLen >= (isAscii($s) ? 4 : 3)) {
                $subs[$s] = true;
            }
        }
    }

    $hits = [];
    $subList = array_keys($subs);
    for ($i = 0, $cnt = count($subList); $i < $cnt; $i += 400) {
        $chunk = array_slice($subList, $i, 400);
        array_push($hits, ...keysIn($pdo, $chunk));
    }

    if (count($hits) > 0) {
        usort($hits, static function (array $a, array $b): int {
            $cmp = strLenU((string) $b['key']) <=> strLenU((string) $a['key']);
            if ($cmp !== 0) {
                return $cmp;
            }
            $cmp = ((int) $b['curated']) <=> ((int) $a['curated']);
            if ($cmp !== 0) {
                return $cmp;
            }
            return ((int) $b['links']) <=> ((int) $a['links']);
        });
        $top = $hits[0];
        return [
            'brand' => rowToJson($top),
            'how' => 'contains',
            'score' => strLenU((string) $top['key']) / max(1, $len),
        ];
    }

    // 3. 3-gram あいまい一致（FTS5 非対応環境では LIKE へフォールバック）
    if ($len >= 4) {
        $grams = trigrams($n);
        if (count($grams) > 0) {
            $cands = [];
            try {
                $ftsQuery = implode(' OR ', array_map(
                    static fn (string $g): string => '"' . str_replace('"', '""', $g) . '"',
                    $grams
                ));
                $stmt = $pdo->prepare(
                    'SELECT k.key, ' . BRAND_COLS
                    . ' FROM brand_fts f JOIN brand_key k ON k.brand_id = f.rowid JOIN brand b ON b.id = f.rowid '
                    . 'WHERE brand_fts MATCH ? LIMIT 400'
                );
                $stmt->execute([$ftsQuery]);
                $cands = $stmt->fetchAll();
            } catch (PDOException) {
                // FTS5 未搭載環境向けフォールバック（先頭・中央の3-gram で候補抽出）
                $sampleGrams = array_slice($grams, 0, 4);
                $likes = [];
                $params = [];
                foreach ($sampleGrams as $g) {
                    $likes[] = "k.key LIKE ? ESCAPE '!'";
                    $params[] = '%' . escapeLike($g) . '%';
                }
                $stmt = $pdo->prepare(
                    'SELECT k.key, ' . BRAND_COLS
                    . ' FROM brand_key k JOIN brand b ON b.id = k.brand_id WHERE '
                    . implode(' OR ', $likes) . ' LIMIT 400'
                );
                bindAndExecute($stmt, $params);
                $cands = $stmt->fetchAll();
            }

            $best = null;
            foreach ($cands as $c) {
                $cKey = (string) $c['key'];
                $cLen = strLenU($cKey);
                $ratio = min($len, $cLen) / max(1, max($len, $cLen));
                if ($ratio < 0.7) {
                    continue;
                }
                $sc = dice($n, $cKey)
                    + ((int) $c['curated'] ? 0.03 : 0.0)
                    + min(0.03, ((int) ($c['links'] ?? 0)) / 1000.0);
                if ($best === null || $sc > $best['sc']) {
                    $best = ['sc' => $sc, 'c' => $c];
                }
            }
            $need = $len <= 5 ? 0.8 : 0.62;
            if ($best !== null && $best['sc'] >= $need) {
                return [
                    'brand' => rowToJson($best['c']),
                    'how' => 'fuzzy',
                    'score' => min(1.0, $best['sc']),
                ];
            }
        }
    }

    return null;
}

function handleSearch(PDO $pdo, string $text, ?string $tier, int $limit, int $offset): array
{
    $n = normText($text);
    $lim = min(200, max(1, $limit));
    $off = max(0, $offset);

    // tier は DB に存在する値のみ許可（任意文字列を拒否）
    $tierFilter = null;
    if ($tier !== null && $tier !== '') {
        $validTiers = $pdo->query('SELECT DISTINCT tier FROM brand')->fetchAll(PDO::FETCH_COLUMN);
        if (in_array($tier, $validTiers, true)) {
            $tierFilter = $tier;
        } else {
            return ['total' => 0, 'items' => []];
        }
    }

    $tierSql = $tierFilter !== null ? 'AND b.tier = ?' : '';
    $tierArg = $tierFilter !== null ? [$tierFilter] : [];

    if ($n === '') {
        $cntStmt = $pdo->prepare("SELECT COUNT(*) AS n FROM brand b WHERE 1=1 $tierSql");
        bindAndExecute($cntStmt, $tierArg);
        $total = (int) $cntStmt->fetchColumn();

        $rowStmt = $pdo->prepare(
            'SELECT ' . BRAND_COLS . " FROM brand b WHERE 1=1 $tierSql "
            . 'ORDER BY b.curated DESC, b.links DESC, b.name LIMIT ? OFFSET ?'
        );
        bindAndExecute($rowStmt, [...$tierArg, $lim, $off]);
        return ['total' => $total, 'items' => array_map('rowToJson', $rowStmt->fetchAll())];
    }

    $len = strLenU($n);
    if ($len >= 3) {
        try {
            $m = '"' . str_replace('"', '""', $n) . '"';
            $cntStmt = $pdo->prepare(
                "SELECT COUNT(*) AS n FROM brand_fts f JOIN brand b ON b.id = f.rowid WHERE brand_fts MATCH ? $tierSql"
            );
            bindAndExecute($cntStmt, [$m, ...$tierArg]);
            $total = (int) $cntStmt->fetchColumn();

            $rowStmt = $pdo->prepare(
                'SELECT ' . BRAND_COLS . ', '
                . "(SELECT MIN(CASE WHEN k.key = ? THEN 0 WHEN k.key LIKE ? ESCAPE '!' THEN 1 ELSE 2 END) FROM brand_key k WHERE k.brand_id = b.id) AS rank "
                . "FROM brand_fts f JOIN brand b ON b.id = f.rowid WHERE brand_fts MATCH ? $tierSql "
                . 'ORDER BY rank, b.curated DESC, b.links DESC LIMIT ? OFFSET ?'
            );
            bindAndExecute($rowStmt, [$n, escapeLike($n) . '%', $m, ...$tierArg, $lim, $off]);
            return ['total' => $total, 'items' => array_map('rowToJson', $rowStmt->fetchAll())];
        } catch (PDOException) {
            // FTS5 非対応環境では LIKE 検索にフォールバック
            $likeAny = '%' . escapeLike($n) . '%';
            $likePre = escapeLike($n) . '%';
            $cntStmt = $pdo->prepare(
                "SELECT COUNT(DISTINCT b.id) AS n FROM brand_key k JOIN brand b ON b.id = k.brand_id WHERE k.key LIKE ? ESCAPE '!' $tierSql"
            );
            bindAndExecute($cntStmt, [$likeAny, ...$tierArg]);
            $total = (int) $cntStmt->fetchColumn();

            $rowStmt = $pdo->prepare(
                'SELECT ' . BRAND_COLS . ', '
                . "MIN(CASE WHEN k.key = ? THEN 0 WHEN k.key LIKE ? ESCAPE '!' THEN 1 ELSE 2 END) AS rank "
                . "FROM brand_key k JOIN brand b ON b.id = k.brand_id WHERE k.key LIKE ? ESCAPE '!' $tierSql "
                . 'GROUP BY b.id ORDER BY rank, b.curated DESC, b.links DESC LIMIT ? OFFSET ?'
            );
            bindAndExecute($rowStmt, [$n, $likePre, $likeAny, ...$tierArg, $lim, $off]);
            return ['total' => $total, 'items' => array_map('rowToJson', $rowStmt->fetchAll())];
        }
    }

    $rowStmt = $pdo->prepare(
        'SELECT DISTINCT ' . BRAND_COLS
        . " FROM brand_key k JOIN brand b ON b.id = k.brand_id WHERE k.key LIKE ? ESCAPE '!' $tierSql "
        . 'ORDER BY b.curated DESC, b.links DESC LIMIT ? OFFSET ?'
    );
    bindAndExecute($rowStmt, [escapeLike($n) . '%', ...$tierArg, $lim, $off]);
    $rows = $rowStmt->fetchAll();
    return ['total' => count($rows) + $off, 'items' => array_map('rowToJson', $rows)];
}

// ---------------------------------------------------------------------------
// エントリーポイント
// ---------------------------------------------------------------------------
$method = strtoupper((string) ($_SERVER['REQUEST_METHOD'] ?? 'GET'));
if ($method !== 'GET') {
    sendJson(405, ['error' => 'method not allowed']);
}

$route = resolveRoute();
$pdo = openDb();

try {
    if ($route === 'status') {
        sendJson(200, handleStatus($pdo), false);
    }
    if ($route === 'match') {
        $text = strSliceU((string) ($_GET['text'] ?? ''), 0, 120);
        sendJson(200, handleMatch($pdo, $text), true);
    }
    if ($route === 'search') {
        $q = strSliceU((string) ($_GET['q'] ?? ''), 0, 80);
        $tier = isset($_GET['tier']) && is_string($_GET['tier']) && $_GET['tier'] !== '' ? $_GET['tier'] : null;
        $limit = isset($_GET['limit']) ? (int) $_GET['limit'] : 40;
        $offset = isset($_GET['offset']) ? (int) $_GET['offset'] : 0;
        sendJson(200, handleSearch($pdo, $q, $tier, $limit, $offset), true);
    }
    if ($route === 'get') {
        $id = filter_input(INPUT_GET, 'id', FILTER_VALIDATE_INT);
        sendJson(200, $id !== false && $id !== null ? handleGet($pdo, $id) : null, true);
    }
    if ($route === 'products') {
        $id = filter_input(INPUT_GET, 'id', FILTER_VALIDATE_INT);
        sendJson(200, $id !== false && $id !== null ? handleProducts($pdo, $id) : [], true);
    }
    sendJson(404, ['error' => 'not found']);
} catch (Throwable) {
    sendJson(500, ['error' => 'データベース検索中にエラーが発生しました']);
}
