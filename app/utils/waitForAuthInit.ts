import type { useAuthStore } from '~/stores/auth'

// 認証確認(initAuth)が「confirmed」になるまで待つ。各種authミドルウェアで
// 共通して使い、ここが解決した後はauthStore.isLoggedInの判定結果を信頼してよい。
//
// 以前はauthStore.initialized（4秒のタイムアウトで、応答を待たずに先に立つ
// フラグ。スプラッシュ画面を早く消すためのもので、ログイン状態が確定した
// わけではない）を待つだけだったため、Firebaseからの応答（onAuthStateChanged）が
// 4秒以内に届かない環境では、未ログインのユーザーであっても「確認が済んで
// いないので判定をスキップする」という扱いでミドルウェアを素通りしてしまい、
// 保護されたページの内容が一時的に見えてしまう不具合があった（フェイルオープン）。
// authStore.confirmedはinitAuth側のhardTimeout（20秒）で必ずいずれtrueになる
// ことが保証されているため、こちらを待つことで、以降は必ずisLoggedInの
// 判定結果に基づいて安全側（未ログインならログイン画面へ）に倒せるようにする
export const waitForAuthInit = (authStore: ReturnType<typeof useAuthStore>) => {
  if (authStore.confirmed) return Promise.resolve()
  return new Promise<void>((resolve) => {
    // initAuth側のhardTimeout（20秒）より長く取り、あくまで「initAuth側の
    // タイムアウト処理すら動かなかった」場合だけの保険とする
    const timeout = setTimeout(() => resolve(), 22000)
    const stop = watch(() => authStore.confirmed, (val) => {
      if (val) {
        clearTimeout(timeout)
        stop()
        resolve()
      }
    })
  })
}
