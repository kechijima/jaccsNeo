// iOSのPWA（ホーム画面に追加したスタンドアロン表示）では、ソフトウェアキーボードの
// 表示/非表示に伴うvisualViewportの再計算がWebKit側で不安定になり、入力欄タップ時に
// 画面が一瞬真っ黒になる既知の不具合がある（WebKit Bug 218983等）。
// visualViewportのresizeイベントの度に強制的にリフローを発生させることで、
// WebKit側に正しい再描画を促し、症状の発生・継続時間を緩和する。
// 通常のSafariタブ表示では発生しない問題のため、スタンドアロン表示時のみ適用する。
export const useIosStandaloneKeyboardFix = () => {
  if (import.meta.server) return

  const isStandalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as any).standalone === true
  if (!isStandalone) return

  const vp = window.visualViewport
  if (!vp) return

  const nudge = () => {
    requestAnimationFrame(() => {
      // 強制リフローでWebKitの描画状態をリセットさせる
      void document.body.offsetHeight
    })
  }

  vp.addEventListener('resize', nudge)
  vp.addEventListener('scroll', nudge)
}
