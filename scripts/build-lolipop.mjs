#!/usr/bin/env node
// GMOロリポップ！レンタルサーバー向けの公開ファイル一式を作成するスクリプト。
//   - lolipop-upload/       そのまま FTP アップロードできるフォルダ
//   - recluse-lolipop.zip   隠しファイル (.htaccess) を含む単一 ZIP アーカイブ
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const distDir = join(root, 'dist');
const templateDir = join(root, 'deploy', 'lolipop');
const sqliteFile = join(root, 'data', 'brands.sqlite');
const outDir = join(root, 'lolipop-upload');
const siteDir = join(root, 'site');
const zipFile = join(root, 'recluse-lolipop.zip');
const deployNowZip = join(root, 'recluse-deploynow.zip');

function run(cmd, args, extraEnv = {}) {
  execFileSync(cmd, args, {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, ...extraEnv },
  });
}

function countFiles(dir) {
  let count = 0;
  let bytes = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = countFiles(full);
      count += sub.count;
      bytes += sub.bytes;
    } else if (entry.isFile()) {
      count += 1;
      bytes += statSync(full).size;
    }
  }
  return { count, bytes };
}

function createZip(srcDir, dstZip) {
  rmSync(dstZip, { force: true });
  const pyZipScript = `
import os, sys, zipfile
src_dir, dst_zip = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(dst_zip, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for dirpath, dirnames, filenames in os.walk(src_dir):
        dirnames.sort()
        filenames.sort()
        for fn in filenames:
            full = os.path.join(dirpath, fn)
            rel = os.path.relpath(full, src_dir).replace(os.sep, '/')
            zf.write(full, rel)
`;
  run('python3', ['-c', pyZipScript, srcDir, dstZip]);
}

console.log('[1/4] TypeScript 型チェック & 本番ビルド (相対パス VITE_BASE=./)...');
run('npx', ['tsc', '-b']);
run('npx', ['vite', 'build'], { NODE_ENV: 'production', VITE_BASE: './' });

console.log('[2/4] site/ および lolipop-upload/ を構築中...');
rmSync(siteDir, { recursive: true, force: true });
mkdirSync(siteDir, { recursive: true });
cpSync(distDir, siteDir, { recursive: true });

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

// ビルド済みフロントエンド
cpSync(distDir, outDir, { recursive: true });

// ロリポップ用テンプレート (.htaccess, api/*.php, DEPLOY_LOLIPOP.md)
cpSync(templateDir, outDir, { recursive: true });

// 絶対に本番秘密ファイル (api/config.php) を同梱しない
const accidentalConfig = join(outDir, 'api', 'config.php');
if (existsSync(accidentalConfig)) {
  rmSync(accidentalConfig, { force: true });
}

// 7,654 ブランドの SQLite データベースを同梱
if (existsSync(sqliteFile)) {
  mkdirSync(join(outDir, 'data'), { recursive: true });
  cpSync(sqliteFile, join(outDir, 'data', 'brands.sqlite'));
} else {
  console.warn('警告: data/brands.sqlite が見つかりません（内蔵ブランドデータのみで動作します）');
}

console.log('[3/4] ZIP アーカイブを作成中...');
createZip(outDir, zipFile);
createZip(distDir, deployNowZip);

const stats = countFiles(outDir);
const distStats = countFiles(distDir);
const zipSize = statSync(zipFile).size;
const deployNowSize = statSync(deployNowZip).size;
const fmtMb = (b) => `${(b / (1024 * 1024)).toFixed(2)} MB`;

console.log('[4/4] 完了!');
console.log(`  デプロイナウ GitHub 用フォルダ : site/ (${distStats.count} ファイル, 合計 ${fmtMb(distStats.bytes)})`);
console.log(`  通常ロリポップ FTP フォルダ    : lolipop-upload/ (${stats.count} ファイル, 合計 ${fmtMb(stats.bytes)})`);
console.log(`  通常ロリポップ FTP ZIP         : recluse-lolipop.zip (${fmtMb(zipSize)})`);
console.log(`  デプロイナウ静的専用 ZIP       : recluse-deploynow.zip (${distStats.count} ファイル, ${fmtMb(deployNowSize)})`);
