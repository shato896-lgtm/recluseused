<?php
declare(strict_types=1);

/**
 * RECLUSE — ロリポップ本番サーバー用設定ファイル（ひな形）
 *
 * 【セットアップ手順】
 * 1. このファイルを同じフォルダ内で「config.php」にコピー（またはリネーム）してください。
 * 2. 下の 'gemini_api_key' に、ご自身の Gemini API キーを貼り付けて保存してください。
 * 3. .htaccess によりブラウザからの直接閲覧はブロックされています。
 *    config.php は Git や公開リポジトリに絶対にコミットしないでください。
 */
return [
    // Google AI Studio で発行した Gemini API キー（空のままだと内蔵データベースのみで動作します）
    'gemini_api_key' => '',

    // 使用する Gemini モデル（通常は変更不要）
    'gemini_model' => 'gemini-4-hydrogen',

    // 1 IP あたりの連続リクエスト制限（デフォルト: 10分間に40回まで）
    'rate_max' => 40,
    'rate_window_sec' => 600,
];
