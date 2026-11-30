import type { NotificationPrefs } from './notification'

export type UserRole = 'system_admin' | 'board' | 'em2_above' | 'general'

// 専門チームID。以前は固定の2値だったが、専門チームをDB管理化したため
// 任意の文字列（specialTeamsコレクションのドキュメントID）を許容する
export type SpecialTeam = string

// タイトル（旧: 役職）の選択肢（下から上の順。スペースの閲覧条件等の判定にも利用する）
export const TITLE_OPTIONS = [
  'Sプラン', 'Bプラン',
  'EM1', 'EM2', 'EM3', 'EM4',
  'PM1', 'PM3', 'PM6', 'PM12',
  'MM1', 'MM2', 'MM3', 'MM4', 'MM5', 'MM6',
] as const

// タイトルバッジ画像（TITLE_OPTIONSの一部にのみ用意されている。Sプラン・Bプランは対象外）
export const TITLE_BADGE_ICONS: Partial<Record<typeof TITLE_OPTIONS[number], string>> = {
  EM1: '/badges/title-em1.png',
  EM2: '/badges/title-em2.png',
  EM3: '/badges/title-em3.png',
  EM4: '/badges/title-em4.png',
  PM1: '/badges/title-pm1.png',
  PM3: '/badges/title-pm3.png',
  PM6: '/badges/title-pm6.png',
  PM12: '/badges/title-pm12.png',
  MM1: '/badges/title-mm1.png',
  MM2: '/badges/title-mm2.png',
  MM3: '/badges/title-mm3.png',
  MM4: '/badges/title-mm4.png',
  MM5: '/badges/title-mm5.png',
  MM6: '/badges/title-mm6.png',
}

// TITLE_OPTIONS内での序列（未設定・不明なタイトルは最下位=-1扱い）
export const titleLevel = (position?: string): number =>
  position ? TITLE_OPTIONS.indexOf(position as typeof TITLE_OPTIONS[number]) : -1

// positionがminTitle以上の序列かどうか（minTitleが未設定/不明な場合は常に許可）
export const meetsMinTitle = (position: string | undefined, minTitle: string | undefined | null): boolean => {
  if (!minTitle) return true
  const minLevel = titleLevel(minTitle)
  if (minLevel < 0) return true
  return titleLevel(position) >= minLevel
}

// 動画配信・ファイル管理等、公開範囲（グループ・専門チーム＋最低タイトル）で閲覧制限する
// 業務ツールアプリ画面の共通判定。visibleGroupIdsは未設定/空配列なら制限なし（全員に公開）。
// 専門チームは`team:<specialTeamId>`形式の文字列として同じ配列に格納する
export const meetsScopeVisibility = (
  user: { groupId?: GroupId; specialTeams?: SpecialTeam[]; position?: string } | null | undefined,
  visibleGroupIds: string[] | undefined,
  minTitleLevel: string | undefined,
): boolean => {
  if (!meetsMinTitle(user?.position, minTitleLevel)) return false
  const groupIds = visibleGroupIds ?? []
  if (groupIds.length === 0) return true
  if (user?.groupId && groupIds.includes(user.groupId)) return true
  return (user?.specialTeams ?? []).some(t => groupIds.includes(`team:${t}`))
}

// グループはFirestoreの groups コレクションで動的に追加できるため、固定の列挙型ではなくstringとする
export type GroupId = string

// ユーザーに付与するバッジ（管理画面で複数選択可、アイコン画像に重ねて表示する）
export type UserBadge = 'M100' | 'M5-3'

export const USER_BADGE_OPTIONS: { value: UserBadge; label: string; icon: string }[] = [
  { value: 'M100', label: 'M100', icon: '/badges/m100.png' },
  { value: 'M5-3', label: 'M5-3', icon: '/badges/m5-3.png' },
]

export interface AppUser {
  uid:          string
  email:        string
  displayName:  string
  avatarUrl?:   string
  role:         UserRole
  specialTeams: SpecialTeam[]
  groupId?:     GroupId
  kumiaiId?:    string
  kumiaiName?:  string
  position?:    string
  isActive?:    boolean

  // ── 組合員の脱退（申請承認で設定される。trueの場合はシステムを利用できない） ──
  isWithdrawn?:  boolean
  withdrawnAt?:  Date

  // ── 基本情報 ──────────────────────────────────────────────────────────
  lastName?:       string
  firstName?:      string
  lastNameKana?:   string
  firstNameKana?:  string
  mobile?:         string
  // 連絡用メールアドレス。ログイン用メールアドレス（email、Firebase Authと連動）とは別に、
  // 他のメンバーが連絡を取るための情報として本人が自由に編集・公開できる任意項目
  contactEmail?:   string
  employeeId?:     string
  joinDate?:       string   // YYYY-MM-DD
  birthday?:       string   // YYYY-MM-DD
  kumiaiJoinDate?: string   // YYYY-MM
  localArea?:      string
  snsUrl?:         string

  // ── 組織・サポート ────────────────────────────────────────────────────
  supportPerson?: string
  mainSupporterUid?: string   // メインサポート（組織図の上位者）のuid
  subSupporterUid?:  string   // サブサポート（任意）のuid

  // ── 属性 ──────────────────────────────────────────────────────────────
  businessContent?:  string
  salaryContent?:    string
  hometownArea?:     string
  currentArea?:      string
  hobbies?:          string

  // ── 個人口座 ──────────────────────────────────────────────────────────
  resonaAccount?:    string   // りそな口座（支店名・口座番号）
  sbiAccount?:       string   // SBI口座（口座番号）
  otherBankName?:    string   // 上記以外の銀行名
  otherBankBranch?:  string   // 支店名
  otherBankAccount?: string   // 口座番号
  yuuchoInfo?:       string   // ゆうちょ加入情報

  // ── 法人情報 ──────────────────────────────────────────────────────────
  corporateName?:        string
  corporateAccount?:     string   // 法人口座（メイン）
  corporateSbiAccount?:  string   // 法人SBI口座
  invoiceNumber?:        string

  // ── プロフィール ──────────────────────────────────────────────────────
  selfIntro?:  string
  dreamGoal?:  string   // 夢・目標

  // ── お気に入り（ダッシュボードで優先表示） ────────────────────────────
  favoriteAppIds?:   string[]
  favoriteSpaceIds?: string[]

  // ── 表示設定（ライト/ダーク、メインカラー）。旧配色設定(themeColor: 'blue'|'yellow')は廃止 ──
  colorMode?: 'light' | 'dark'
  primaryColor?: string  // ユーザーごとのメインカラー（#RRGGBB）。未設定時はブランドカラー(#00AFCC)

  // ── 通知設定（種別ごとにアプリ内通知を受け取るかどうか。未設定時は全てtrue扱い） ──
  notificationPrefs?: NotificationPrefs

  // ── push通知（FCM）用のデバイストークン（同一ユーザーが複数端末を使う場合に備え配列） ──
  fcmTokens?: string[]

  // ── 組合員プラン（申請承認で変更される） ──────────────────────────────
  membershipPlan?: string

  // ── 初回ログイン時のアプリ内ガイドを表示済みかどうか ──────────────────
  onboardingSeen?: boolean

  // ── バッジ（管理画面で付与。複数可） ────────────────────────────────
  badges?: UserBadge[]

  createdAt: Date
  updatedAt: Date
}

export interface AuthState {
  user:        AppUser | null
  initialized: boolean
  // Firebaseから実際にログイン状態の応答を受け取れたか（タイムアウトで
  // initializedになった場合はfalseのまま。誤ってログアウト扱いしないための区別）
  confirmed:   boolean
  loading:     boolean
}
