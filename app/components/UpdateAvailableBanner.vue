<script setup lang="ts">
import { PWA_UPDATING_KEY } from '~/utils/pwaUpdating'

// 新しいデプロイが検知された（$pwa.needRefresh）際に、内容を破棄して即座に
// 再読み込みするのではなく、ユーザーが好きなタイミングで更新できるようバナーで案内する。
// nuxt.config.tsのpwa.registerType: 'prompt'設定と対になっている
const { $pwa } = useNuxtApp()

const updating = ref(false)

const handleUpdate = async () => {
  updating.value = true
  // リロード後、認証状態が確定するまでapp.vue側で専用のローディング画面を
  // 表示し続けるための目印。sessionStorageに書いておくことで、ページの
  // リロードをまたいでも読み取れる（通常のVueの状態はリロードで消えるため）
  try {
    sessionStorage.setItem(PWA_UPDATING_KEY, '1')
  } catch {
    // プライベートブラウジング等で使えない場合でも更新自体は続行する
  }
  try {
    await $pwa?.updateServiceWorker(true)
    // updateServiceWorker(true)は本来、新しいService Workerへの切り替え完了
    // （controllerchangeイベント）をきっかけに自動的に画面を再読み込みする。
    // 以前はここで即座にもう一度window.location.reload()を呼んでいたが、
    // 自動再読み込みとタイミングが重なると二重にページ遷移が発生し、認証状態
    // （Firebaseのログインセッション復元）の途中で割り込まれてログイン画面に
    // 戻されてしまう不具合の原因になっていた。環境によっては自動再読み込みが
    // 発火しないこともあるため、数秒待っても画面が遷移していなければフォール
    // バックとして再読み込みする（すでに遷移済みならこのタイマー自体実行されない）
    setTimeout(() => { window.location.reload() }, 3000)
  } catch (e) {
    console.error('Service Workerの更新に失敗しました', e)
    updating.value = false
    window.location.reload()
  }
}

const dismiss = () => { $pwa?.cancelPrompt() }
</script>

<template>
  <Transition
    enter-active-class="transition duration-200"
    enter-from-class="opacity-0 translate-y-4"
    enter-to-class="opacity-100 translate-y-0"
    leave-active-class="transition duration-150"
    leave-from-class="opacity-100 translate-y-0"
    leave-to-class="opacity-0 translate-y-4"
  >
    <div
      v-if="$pwa?.needRefresh && !updating"
      class="fixed bottom-20 md:bottom-4 left-1/2 -translate-x-1/2 z-[60] w-[calc(100%-2rem)] max-w-md rounded-xl bg-white shadow-lg ring-1 ring-gray-200 p-4 flex items-center gap-3"
    >
      <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary-50 text-primary-600">
        <Icon name="heroicons:arrow-path" class="h-5 w-5" />
      </div>
      <div class="flex-1 min-w-0">
        <p class="text-sm font-semibold text-gray-900">新しいバージョンがあります</p>
        <p class="text-xs text-gray-500 mt-0.5">更新すると最新の内容が反映されます</p>
      </div>
      <button class="btn-primary text-xs px-3 py-1.5 shrink-0" @click="handleUpdate">
        更新する
      </button>
      <button class="text-gray-300 hover:text-gray-500 transition shrink-0" aria-label="閉じる" @click="dismiss">
        <Icon name="heroicons:x-mark" class="h-4 w-4" />
      </button>
    </div>
  </Transition>

  <!-- 「更新する」押下直後〜実際の再読み込みが発生するまでの間、何も変化が
       無いように見えて不安にならないよう、全画面の読み込み中表示に切り替える。
       この直後に発生するページ再読み込み自体は（ブラウザのネイティブな挙動
       のため）この表示では隠しきれない一瞬の白画面を避けられないが、その後は
       spa-loading-template.htmlの起動画面に引き継がれるため、体感としては
       「読み込み中表示が連続している」ように見える -->
  <Transition
    enter-active-class="transition duration-150"
    enter-from-class="opacity-0"
    enter-to-class="opacity-100"
  >
    <div
      v-if="updating"
      class="fixed inset-0 z-[70] flex flex-col items-center justify-center gap-4 bg-white"
    >
      <img src="/logo.png" alt="" class="w-16 h-16 object-contain" />
      <div class="flex items-center gap-2 text-sm text-gray-500">
        <Icon name="heroicons:arrow-path" class="h-4 w-4 animate-spin" />
        更新中...しばらくお待ちください
      </div>
    </div>
  </Transition>
</template>
