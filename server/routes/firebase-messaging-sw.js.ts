// Firebase Cloud Messaging用のバックグラウンド受信Service Worker。
// クライアントの環境変数（実際のFirebase設定値）をビルド時に埋め込んで配信する
// （Service Workerは静的ファイルとして配信されるため、Nuxtのruntime configや
// import.meta.envはそのままでは参照できない）。
//
// vite-pwa（@vite-pwa/nuxt）が発行する既存のService Worker（/sw.js、scope: '/'）
// と同じスコープに別スクリプトを登録すると競合するため、このSWは
// クライアント側（usePushNotifications.ts）で専用スコープ
// （/firebase-cloud-messaging-push-scope）に登録して使い分ける。
export default defineEventHandler((event) => {
  setHeader(event, 'Content-Type', 'application/javascript; charset=utf-8')

  const sanitize = (value: unknown): string =>
    String(value ?? '').trim().replace(/^['"]+|['"]+$/g, '')

  const firebaseConfig = {
    apiKey: sanitize(process.env.FIREBASE_API_KEY),
    authDomain: sanitize(process.env.FIREBASE_AUTH_DOMAIN),
    projectId: sanitize(process.env.FIREBASE_PROJECT_ID),
    storageBucket: sanitize(process.env.FIREBASE_STORAGE_BUCKET),
    messagingSenderId: sanitize(process.env.FIREBASE_MESSAGING_SENDER_ID),
    appId: sanitize(process.env.FIREBASE_APP_ID),
  }

  return `
importScripts('https://www.gstatic.com/firebasejs/11.0.0/firebase-app-compat.js')
importScripts('https://www.gstatic.com/firebasejs/11.0.0/firebase-messaging-compat.js')

firebase.initializeApp(${JSON.stringify(firebaseConfig)})

const messaging = firebase.messaging()

// 新しいバージョンのワーカーを即座に有効化する。これが無いと、同じスコープを
// 既に制御している古いワーカーのクライアント（タブ）が無くなるまで新しい
// ワーカーが「waiting」状態のまま残り続け、有効化（activated）されないことがある
self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

// アプリがフォアグラウンドに無い（タブが非アクティブ・閉じている）ときの通知表示。
// サーバー側（functions/index.js）はあえて notification フィールドを使わず
// data のみのメッセージとして送っている（notification フィールドがあると
// ブラウザが自動表示したうえでここでも showNotification() が呼ばれ、
// 1回の送信で通知が2件表示されてしまうため）。表示はこのハンドラのみで行う
messaging.onBackgroundMessage((payload) => {
  const title = payload.data?.title ?? 'JACCS Neo'
  const body = payload.data?.body ?? ''
  const link = payload.data?.link ?? '/notifications'
  const icon = payload.data?.icon ?? '/icons/icon-192.png'
  // showNotification()が返すPromiseをここで必ずreturnする。onBackgroundMessageの
  // 内部実装はこのコールバックの戻り値を（Promiseであれば）event.waitUntil()に
  // 渡して処理の完了を待つ作りになっている。returnせず呼びっぱなしにすると、
  // 内部のwaitUntilがこの非同期処理を待たないまま完了したと判断し、端末が
  // busyな状況などではshowNotification()の完了前にService Worker自体が
  // 終了させられ、通知が表示されないことがある（FCM送信自体は成功と記録されるため、
  // サーバー側のログだけでは気づけない典型的な落とし穴）
  return self.registration.showNotification(title, {
    body,
    icon,
    // badgeはAndroidのステータスバー等で単色マスク表示される小さいアイコン用で、
    // 通常のicon-192.png（白背景・不透明）をそのまま使うと透過情報が無いため、
    // 全体が塗りつぶされた四角形として表示されてしまう。ロゴ部分だけを白抜きにした
    // 透過PNG（icon-badge.png）を別途用意し、こちらをbadgeに使う
    badge: '/icons/icon-badge.png',
    data: { link },
  })
})

// 通知をタップしたら該当ページを開く（既に開いていればそのタブにフォーカス）
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const link = event.notification.data?.link ?? '/notifications'
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if (client.url.includes(link) && 'focus' in client) return client.focus()
      }
      if (clients.openWindow) return clients.openWindow(link)
    }),
  )
})
`.trim()
})
