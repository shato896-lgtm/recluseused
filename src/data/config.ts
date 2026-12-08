// 判定・計算に使う設定値。ここを書き換えれば画面全体に反映される。
import type { GarmentCategory, SellSettings } from '../types';

/** 売るかどうかの計算に使う値（固定） */
export const SELL_SETTINGS: SellSettings = {
  feeRate: 0.1, // フリマアプリの一般的な販売手数料 10%
  shipping: 750, // 小型の宅配便を想定した送料（円）
  listingMinutes: 40, // 撮影・採寸・出品・梱包・発送の手間（分）
  minWage: 1100, // 比較に使う最低時給（円）
};

/** 重さの目安（kg、仮の値）。画面では必ず「目安」と表示する */
export const WEIGHT_KG: Record<GarmentCategory, number> = {
  Tシャツ: 0.2,
  シャツ: 0.25,
  パンツ: 0.5,
  ニット: 0.45,
  ジャケット: 0.8,
  コート: 1.3,
  その他: 0.4,
};

/**
 * バイヤー基準。Gemini のシステム指示にそのまま入れる。
 * 自分の言葉の判断基準に書き換えてよい。
 */
export const BUYER_CRITERIA = `- 売る：ブランドや古着・ヴィンテージに需要がある（ワーク・デニム・ヴィンテージ・革・人気ブランドは色あせ・スレ・使用感・軽微なダメージも「味・フェード」として需要が残るため、カビ・悪臭・加水分解などの致命的劣化がなければ「売る」を積極的に検討）
- 直す：直したあとの価値が修理費を上回る、または本人がまだ着たい
- リメイク：素材は良いが形が古い、傷みが一部だけ
- 譲る：状態は良いが値がつきにくい
- 回収：カビ・悪臭・加水分解などの致命的な劣化がある、または需要がなくほかの行き先が合わない`;

/** 外部リンク（トップページ・検索のみ。出品文などは作らない） */
export const LINKS = {
  fleaMarkets: [
    { name: 'メルカリ', url: 'https://jp.mercari.com/' },
    { name: 'ラクマ', url: 'https://fril.jp/' },
    { name: 'Yahoo!フリマ', url: 'https://paypayfleamarket.yahoo.co.jp/' },
  ],
  buyShops: [
    { name: '2nd STREET（買取）', query: 'セカンドストリート' },
    { name: 'BOOKOFF（買取）', query: 'ブックオフ 洋服 買取' },
  ],
  repairShopSearch: 'https://www.google.com/maps/search/' + encodeURIComponent('洋服 お直し'),
  giveServices: [{ name: 'ジモティー', url: 'https://jmty.jp/' }],
};

export const mapsSearch = (q: string) => 'https://www.google.com/maps/search/' + encodeURIComponent(q);
