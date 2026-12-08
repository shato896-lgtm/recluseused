import { useEffect, useState } from 'react';
import { Database } from 'lucide-react';

export function Analyzing({ error, mode, onRetry, onManual }: { error: string | null; mode: 'gemini' | 'demo' | 'manual'; onRetry: () => void; onManual: () => void }) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    if (error) {
      setElapsed(0);
      return;
    }
    setElapsed(0);
    const id = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [error]);

  return (
    <div className="screen analyzing">
      {!error && <span className="spinner" aria-hidden="true" />}
      {error ? (
        <>
          <p className="error center">判定できませんでした。{error}</p>
          <button className="btn-primary" onClick={onManual}>
            <Database size={18} />
            AIを使わずに判定する（自分で入力）
          </button>
          <button className="btn-secondary" onClick={onRetry}>
            もう一度ためす
          </button>
        </>
      ) : (
        <>
          <p className="hero-lead">{mode === 'gemini' ? 'AIサーチ × データサーチで診断中' : '分析しています（デモ）'}</p>
          <p className="muted center">
            {elapsed >= 18
              ? '通常より少し時間がかかっています。このまま待つか、下のボタンから手動入力へ切り替えられます'
              : elapsed >= 8
                ? '写真のタグ・素材感・傷みを詳しく読み取っています…'
                : '写真のタグ・素材感・傷みをAIで読み取り、7,654ブランドの査定DB・傷み辞書・回収条件データと照合して一番いい方法を導いています'}
          </p>
          <button className="link-btn" onClick={onManual}>
            待たずに自分で入力して判定する
          </button>
        </>
      )}
    </div>
  );
}
