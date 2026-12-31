import type { Timestamp } from 'firebase/firestore'

// ===================================================
// 業務ツールアプリ: 問い合わせ管理
// ===================================================
export type InquiryStatus = 'open' | 'in_progress' | 'done'

export const INQUIRY_STATUS_LABELS: Record<InquiryStatus, string> = {
  open:        '未対応',
  in_progress: '対応中',
  done:        '完了',
}

export interface InquiryAttachment {
  name: string
  url: string
  size: number
}

export interface Inquiry {
  id: string
  subject: string
  content: string
  status: InquiryStatus
  attachments?: InquiryAttachment[]
  createdByUid: string
  createdByName: string
  createdAt: Timestamp
  updatedAt: Timestamp
}

export interface InquiryForm {
  subject: string
  content: string
  attachments?: InquiryAttachment[]
}

// ===================================================
// 業務ツールアプリ: 動画配信
// ===================================================
export type VideoCategory = 'サミット' | '勉強会'
export const VIDEO_CATEGORY_OPTIONS: VideoCategory[] = ['サミット', '勉強会']

export interface ManagedVideo {
  id: string
  title: string
  description?: string
  url: string   // YouTube等の視聴URL（そのままiframe埋め込みで再生する）
  category?: VideoCategory
  genre?: string
  // 公開範囲。未設定・空配列の場合は制限なし（全員に公開）。通常グループはGroupIdを、
  // 専門チームは`team:<specialTeamId>`形式の文字列を格納し、同じ配列内で区別する
  visibleGroupIds?: string[]
  // 視聴に必要な最低タイトル（例: 'EM1'）。未設定なら制限なし。TITLE_OPTIONSの序列で判定する
  minTitleLevel?: string
  createdByUid: string
  createdByName: string
  createdAt: Timestamp
}

export interface ManagedVideoForm {
  title: string
  description?: string
  url: string
  category?: VideoCategory
  genre?: string
  visibleGroupIds?: string[]
  minTitleLevel?: string
}

// ===================================================
// 業務ツールアプリ: ファイル管理
// ===================================================
export interface ManagedFile {
  id: string
  title: string   // 未設定の過去データはファイル名で代替表示する
  name: string
  url: string
  size: number
  contentType?: string
  // 公開範囲。未設定・空配列の場合は制限なし（全員に公開）。動画配信と同じ形式
  // （通常グループはGroupIdを、専門チームは`team:<specialTeamId>`形式の文字列で格納）
  visibleGroupIds?: string[]
  // 閲覧に必要な最低タイトル（例: 'EM1'）。未設定なら制限なし。TITLE_OPTIONSの序列で判定する
  minTitleLevel?: string
  uploadedByUid: string
  uploadedByName: string
  createdAt: Timestamp
}

export interface ManagedFileForm {
  title: string
  creatorUid: string
  creatorName: string
  visibleGroupIds?: string[]
  minTitleLevel?: string
}

// ===================================================
// 業務ツールアプリ: 組合所属変更
// ===================================================
export type KumiaiTransferType =
  | 'new' | 'plan_change' | 'director_change' | 'kumiai_change' | 'invoice_register' | 'withdraw' | 'group_change'

export const KUMIAI_TRANSFER_TYPE_LABELS: Record<KumiaiTransferType, string> = {
  new:               '新規',
  plan_change:       'プラン変更',
  director_change:   'ディレクター変更',
  kumiai_change:     '組合変更',
  invoice_register:  'インボイス登録',
  withdraw:          '脱退',
  group_change:      'グループ変更',
}

export type KumiaiTransferProgress = '済' | '未済'

export interface KumiaiTransferRecord {
  id: string
  requestType: KumiaiTransferType
  kumiaiName: string
  memberName: string
  kana?: string
  age?: number
  applyMonth?: string          // 例: '2027年1月'
  priorOccupation?: string     // サラリーの職業（新規登録時）
  groupNames: string[]         // 所属グループ（複数可。例: ['Reteraceグループ']）

  // 新規組合員
  mainDirector?: string
  subDirector?: string
  referrer?: string
  newPlan?: string              // 新規時の適用プラン／プラン変更時の変更後プラン
  launchDate?: string           // 立上げ日（YYYY-MM-DD）
  day100Date?: string           // 立上げ日の100日後（自動計算）
  jaccsRegistered?: KumiaiTransferProgress
  selfIntroPosted?: KumiaiTransferProgress
  profileEdited?: KumiaiTransferProgress

  // インボイス・請求書
  invoiceRegistered?: '有' | '無'
  invoiceNumber?: string
  billingAddress?: string

  // プラン変更
  currentPlan?: string
  planChangeEmail?: string

  // ディレクター変更
  priorMainDirector?: string
  newMainDirector?: string
  priorSubDirector?: string
  newSubDirector?: string
  day50Date?: string             // ディレクター変更日の50日後（自動計算）

  // 組合変更
  priorKumiaiName?: string
  newKumiaiName?: string

  // グループ変更
  priorGroupName?: string
  newGroupName?: string

  note?: string
  kintoneId?: string          // kintoneのレコード番号。CSV再インポート時の重複判定に使う
  createdByUid: string
  createdByName: string
  updatedByUid?: string
  updatedByName?: string
  createdAt: Timestamp
  updatedAt: Timestamp
}

export interface KumiaiTransferForm {
  requestType: KumiaiTransferType
  kumiaiName: string
  memberName: string
  kintoneId?: string
  kana?: string
  age?: number
  applyMonth?: string
  priorOccupation?: string
  groupNames: string[]
  mainDirector?: string
  subDirector?: string
  referrer?: string
  newPlan?: string
  launchDate?: string
  day100Date?: string
  jaccsRegistered?: KumiaiTransferProgress
  selfIntroPosted?: KumiaiTransferProgress
  profileEdited?: KumiaiTransferProgress
  invoiceRegistered?: '有' | '無'
  invoiceNumber?: string
  billingAddress?: string
  currentPlan?: string
  planChangeEmail?: string
  priorMainDirector?: string
  newMainDirector?: string
  priorSubDirector?: string
  newSubDirector?: string
  day50Date?: string
  priorKumiaiName?: string
  newKumiaiName?: string
  priorGroupName?: string
  newGroupName?: string
  note?: string
}
