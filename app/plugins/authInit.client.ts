import { useAuth } from '~/composables/useAuth'

// initAuth()は以前app.vueのトップレベル（<script setup>）から呼び出していたが、
// Nuxtのクライアント起動シーケンスでは、プラグイン群の実行 → 初回ナビゲーション
// のルートミドルウェア解決 → ルートコンポーネント（app.vue）のマウント、という
// 順序になる。authミドルウェア（waitForAuthInit）はauthStore.confirmedになるまで
// 待つ作りのため、initAuth()の呼び出しがapp.vueのマウント待ち（＝ミドルウェア解決待ち）
// の後ろに回ってしまうと、互いが互いを待つ形になり先に進めなくなる。
// 実際にこれが原因で、保護されたページへの直接アクセス・リロードのたびに
// waitForAuthInitの22秒ハードタイムアウトまで固まり、その後いったん強制的に
// 未ログイン扱いでログイン画面へ飛ばされてから、ようやく本来のログイン状態が
// 復元される（結果的にログイン画面が一瞬表示される）という不具合が起きていた。
// プラグインはルートミドルウェアの解決より前に実行されるため、ここでinitAuth()を
// 呼び出すことでこの問題を解消する
export default defineNuxtPlugin({
  name: 'auth-init',
  dependsOn: ['firebase'],
  setup() {
    useAuth().initAuth()
  },
})
