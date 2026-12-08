// 設定（ヘッダー右の歯車から開く）：住んでいる地域・AIを使わずに判定する・ホームの並びを元に戻す
import { X } from 'lucide-react';
import { AreaPicker } from './AreaPicker';
import type { Area } from '../types';

export function SettingsSheet({
  open,
  onClose,
  area,
  onArea,
  noAi,
  onNoAi,
  onResetOrder,
}: {
  open: boolean;
  onClose: () => void;
  area: Area | null;
  onArea: (a: Area | null) => void;
  noAi: boolean;
  onNoAi: (v: boolean) => void;
  onResetOrder: () => void;
}) {
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <section className="settings-sheet" role="dialog" aria-modal="true" aria-label="設定" onClick={(e) => e.stopPropagation()}>
        <div className="settings-head">
          <h2 className="syne">SETTINGS</h2>
          <button className="icon-btn" onClick={onClose} aria-label="閉じる">
            <X size={22} />
          </button>
        </div>
        <p className="sub-title">住んでいる地域（回収のルール・フリマの会場に使う）</p>
        <AreaPicker area={area} onChange={onArea} />

        <label className="check">
          <input type="checkbox" checked={noAi} onChange={(e) => onNoAi(e.target.checked)} />
          AIを使わずにデータベースのみで判定する（写真はこの端末の中だけで読み取る）
        </label>
        <button className="link-btn" onClick={onResetOrder}>
          ホームのカードの並びを元に戻す
        </button>
      </section>
    </div>
  );
}
