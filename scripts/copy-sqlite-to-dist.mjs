#!/usr/bin/env node
// Astro standalone サーバー（dist/）に 7,654 ブランドの SQLite DB を非公開パス（dist/server/data/）へ同梱する。
import { cpSync, existsSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const src = join(root, 'data', 'brands.sqlite');
const dstDir = join(root, 'dist', 'server', 'data');
const dst = join(dstDir, 'brands.sqlite');

if (existsSync(src) && existsSync(join(root, 'dist', 'server'))) {
  mkdirSync(dstDir, { recursive: true });
  cpSync(src, dst);
  console.log('Copied data/brands.sqlite -> dist/server/data/brands.sqlite');
}
