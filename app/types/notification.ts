import type { Timestamp } from 'firebase/firestore'

export type NotificationType =
  | 'post_comment'
  | 'post_reaction'
  | 'event_created'
  | 'event_reminder'
  | 'meeting_created'
  | 'system'
  | 'customer_assigned'
  | 'mention'
  | 'app_assigned'
  | 'app_status_changed'
  | 'stale_case_alert'

// 通知カテゴリごとの受信設定（マイページ／設定画面で変更する）
export interface NotificationPrefs {
  mention?: boolean      // 自分がメンションされたとき
  comment?: boolean      // 自分の投稿にコメントがついたとき
  event?: boolean        // イベント・会議が作成/更新されたとき
  system?: boolean       // 申請の承認結果などシステムからのお知らせ
  app?: boolean          // プロダクトアプリの担当者設定・ステータス変更があったとき
  emailEnabled?: boolean // メール通知（メンション・システム通知のみ）を受け取るか。デフォルトON
}

// 既存のアプリ内通知カテゴリ（PREF_KEYSのループで使う）のみを含む。
// emailEnabledはカテゴリ別ではなく単一トグルのため、ここには含めず
// settings/index.vue側で個別に扱う（Partialにして、NotificationPrefsの
// 全キーを含める必要がないようにしている）
export const NOTIFICATION_PREF_LABELS: Partial<Record<keyof NotificationPrefs, string>> = {
  mention: 'メンションされたとき',
  comment: '自分の投稿にコメントがついたとき',
  event:   'イベント・会議が作成されたとき',
  system:  '申請結果などシステムからのお知らせ',
  app:     'プロダクトアプリの担当者に設定された・ステータスが変わったとき',
}

// 通知種別 → 対応する設定カテゴリ
const TYPE_TO_PREF_KEY: Record<NotificationType, keyof NotificationPrefs> = {
  mention:            'mention',
  post_comment:       'comment',
  post_reaction:      'comment',
  event_created:      'event',
  event_reminder:     'event',
  meeting_created:    'event',
  customer_assigned:  'system',
  system:             'system',
  app_assigned:       'app',
  app_status_changed: 'app',
  stale_case_alert:   'system',
}

// 通知を作成してよいか（該当カテゴリの設定がオフでないか）を判定する。未設定時はtrue扱い
export const isNotificationAllowed = (type: NotificationType, prefs?: NotificationPrefs | null): boolean => {
  const key = TYPE_TO_PREF_KEY[type]
  return prefs?.[key] ?? true
}

export interface Notification {
  id: string
  uid: string
  type: NotificationType
  title: string
  body: string
  isRead: boolean
  linkUrl?: string
  relatedId?: string    // postId, eventId, meetingId etc.
  createdAt: Timestamp
}
