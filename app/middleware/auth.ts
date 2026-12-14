import { useAuthStore } from '~/stores/auth'
import { waitForAuthInit } from '~/utils/waitForAuthInit'

export default defineNuxtRouteMiddleware(async (to) => {
  const authStore = useAuthStore()

  // waitForAuthInitはauthStore.confirmedが確実にtrueになるまで待つため、
  // ここから先はisLoggedInの判定結果をそのまま信頼してよい（確認未完了を
  // 理由に判定をスキップして素通りさせると、未ログインユーザーにも保護された
  // ページを一時的に表示してしまうフェイルオープンになるため、そうしない）
  await waitForAuthInit(authStore)

  if (!authStore.isLoggedIn) {
    console.info('[authDiag] authミドルウェア: 未ログインと判定しログイン画面へ', { to: to.fullPath, confirmed: authStore.confirmed, initialized: authStore.initialized })
    return navigateTo({ path: '/login', query: { redirect: to.fullPath } })
  }
})
