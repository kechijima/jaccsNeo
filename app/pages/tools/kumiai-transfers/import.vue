<script setup lang="ts">
// 業務ツールアプリ「組合所属変更」のCSV一括インポート。
// kintoneからのエクスポートCSVは「適用プラン」という同一見出しの列が2つ
// （新規登録時の適用プランと、プラン変更時の変更後プラン）存在するため、
// utils/csv.tsのparseCsv（見出し名をキーにしたオブジェクトに変換する方式）
// では列が衝突して片方が失われてしまう。そのためこの画面だけはPapaParseを
// 直接使い、列の「位置（インデックス）」で固定的に読み取る
import Papa from 'papaparse'
import { readCsvFile } from '~/utils/csv'
import { downloadCsv } from '~/utils/csvCustomer'
import { useKumiaiTransfers } from '~/composables/useKumiaiTransfers'
import { useGroups } from '~/composables/useGroups'
import { useUsers } from '~/composables/useUsers'
import { KUMIAI_TRANSFER_TYPE_LABELS } from '~/types/tools'
import type { KumiaiTransferForm, KumiaiTransferType, KumiaiTransferProgress } from '~/types/tools'
import type { AppUser } from '~/types/user'

definePageMeta({ middleware: ['auth', 'admin'] })

const { fetchAll, createFromImport, updateFromImport } = useKumiaiTransfers()
const { fetchGroups } = useGroups()
const { fetchUsers } = useUsers()

// kintoneエクスポートCSVの列位置（0始まり）。責任者は本アプリのデータ
// モデルでは扱わない（kintoneアプリの通知先設定がそのまま全行に出力されて
// いるだけで、レコードごとの業務データではないため）。
// レコード番号（recordNumber）はkintoneIdとして保持し、再インポート時の
// 重複判定（更新 or 新規追加）に使う
const COL = {
  recordNumber: 0, kumiaiName: 1, memberName: 2, kana: 3, requestType: 4, applyMonth: 5,
  mainDirector: 6, subDirector: 7, newPlanAtNew: 8, age: 9, planChangeEmail: 10,
  priorMainDirector: 11, newMainDirector: 12, priorSubDirector: 13, newSubDirector: 14,
  priorKumiaiName: 15, newKumiaiName: 16, updatedByEmail: 18, createdByEmail: 19,
  updatedAt: 20, createdAt: 21,
  newPlanAtChange: 22, currentPlan: 23, referrer: 24, launchDate: 25, day100Date: 26,
  day50Date: 27, jaccsRegistered: 28, selfIntroPosted: 29, profileEdited: 30,
  priorOccupation: 31, invoiceRegistered: 32, invoiceNumber: 33, billingAddress: 34,
  groupReterace: 35, groupMiraito: 36, groupAsset: 37, priorGroupName: 38, newGroupName: 39,
} as const

const TYPE_BY_LABEL: Record<string, KumiaiTransferType> =
  Object.fromEntries(Object.entries(KUMIAI_TRANSFER_TYPE_LABELS).map(([k, v]) => [v, k as KumiaiTransferType]))

const handleDownloadTemplate = () => {
  const headers = [
    'レコード番号', '組合名', '組合員名', 'ふりがな', '依頼内容', '適用年月（〇〇年△月）',
    'メインディレクター', 'サブディレクター', '適用プラン', '年齢',
    'メールアドレス（プランをSプランからBプランに変更する方のみ）',
    '変更前メインディレクター', '変更後メインディレクター', '変更前サブディレクター', '変更後サブディレクター',
    '変更前組合名', '変更後組合名', '責任者', '更新者', '作成者', '更新日時', '作成日時',
    '適用プラン', '現在プラン', '紹介者', '立上げ日', '100日後の日付', '50日後の日付',
    'JACCS登録', '自己紹介投稿', 'プロフィール編集', 'サラリーの職業(新規登録時)',
    'インボイスの登録', 'インボイス番号', '請求書反映用の住所(郵便番号を含む)',
    '所属グループ[Reteraceグループ]', '所属グループ[Miraitoグループ]', '所属グループ[Assetグループ]',
    '変更前グループ名', '変更後グループ名',
  ]
  const sample = Array(headers.length).fill('')
  sample[COL.kumiaiName] = 'りらくす組合'
  sample[COL.memberName] = '山田 一郎'
  sample[COL.kana] = 'やまだ いちろう'
  sample[COL.requestType] = '新規'
  sample[COL.applyMonth] = '2027年1月'
  sample[COL.age] = '30'
  sample[COL.groupReterace] = '1'
  const csv = [headers, sample].map(r => r.map(v => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\r\n')
  downloadCsv(csv, '組合所属変更_テンプレート.csv')
}

// ── ステップ管理 ─────────────────────────────────────────────
const step = ref(1)
const steps = ['CSVアップロード', 'プレビュー・検証', 'インポート実行']

// ── Step1: ファイルアップロード・解析 ────────────────────────────
const selectedFile = ref<File | null>(null)
const isDragging = ref(false)
const parsing = ref(false)
const parseError = ref('')
const csvRows = ref<string[][]>([])
const groupNameOptions = ref<string[]>([])
const userByEmail = ref<Map<string, AppUser>>(new Map())
const userByName = ref<Map<string, AppUser>>(new Map())
const existingByKintoneId = ref<Map<string, string>>(new Map())

const normalizeName = (name: string): string => name.replace(/[\s\u3000]/g, '')

const loadFile = async (file: File) => {
  selectedFile.value = file
  parsing.value = true
  parseError.value = ''
  try {
    const [groups, users, existing] = await Promise.all([fetchGroups(), fetchUsers(), fetchAll()])
    groupNameOptions.value = groups.map(g => g.name)
    userByEmail.value = new Map(users.filter(u => u.email).map(u => [u.email.toLowerCase(), u]))
    userByName.value = new Map(users.map(u => [normalizeName(u.displayName), u]))
    existingByKintoneId.value = new Map(
      existing.filter(r => r.kintoneId).map(r => [r.kintoneId!, r.id]),
    )

    const text = await readCsvFile(file)
    const result = Papa.parse<string[]>(text, { header: false, skipEmptyLines: true })
    const rows = result.data.slice(1) // 先頭行（見出し）を除く
    if (rows.length === 0) throw new Error('CSVにデータ行が見つかりませんでした')
    csvRows.value = rows
  } catch (e: any) {
    parseError.value = e.message ?? 'CSVの読み込みに失敗しました'
    selectedFile.value = null
  } finally {
    parsing.value = false
  }
}
const onFileSelect = (e: Event) => {
  const input = e.target as HTMLInputElement
  if (input.files?.[0]) loadFile(input.files[0])
}
const onDrop = (e: DragEvent) => {
  isDragging.value = false
  const file = e.dataTransfer?.files[0]
  if (file && file.name.toLowerCase().endsWith('.csv')) loadFile(file)
}

// ── Step2: プレビュー・検証 ──────────────────────────────────────
interface PreviewRow {
  form: KumiaiTransferForm
  createdByUid: string
  createdByName: string
  createdAt?: Date
  updatedByUid: string
  updatedByName: string
  updatedAt?: Date
  status: 'new' | 'duplicate'
  existingId?: string
  valid: boolean
  error: string
}

// 「2027年1月」→「2027-01」
const parseApplyMonth = (raw: string): string => {
  const m = /^(\d{4})年(\d{1,2})月$/.exec(raw.trim())
  return m ? `${m[1]}-${m[2].padStart(2, '0')}` : ''
}
// 「2026/12/28」→「2026-12-28」
const parseDate = (raw: string): string => {
  const m = /^(\d{4})\/(\d{1,2})\/(\d{1,2})$/.exec(raw.trim())
  return m ? `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}` : ''
}
// 「2026/12/28 10:33」「2026-12-28 10:33:00」等、区切り文字（/ または -）・
// 秒の有無の揺れを許容してDateに変換する
const parseDateTime = (raw: string): Date | undefined => {
  const m = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})[T ](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(raw.trim())
  if (!m) return undefined
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6] ?? 0))
}
const asProgress = (raw: string): KumiaiTransferProgress | undefined =>
  raw === '済' || raw === '未済' ? raw : undefined

const previewRows = computed<PreviewRow[]>(() => csvRows.value.map((row) => {
  const get = (i: number) => (row[i] ?? '').trim()

  const requestType = TYPE_BY_LABEL[get(COL.requestType)]
  const kumiaiName = get(COL.kumiaiName)
  const memberName = get(COL.memberName)
  const ageRaw = get(COL.age)

  const groupNames: string[] = []
  if (get(COL.groupReterace) === '1') groupNames.push('Reteraceグループ')
  if (get(COL.groupMiraito) === '1') groupNames.push('Miraitoグループ')
  if (get(COL.groupAsset) === '1') groupNames.push('Assetグループ')

  // メールアドレスで一致しない場合は氏名でも照合する（CSVの列に氏名が
  // 入っているケースへの対応）。どちらにも一致しなければ、脱退済み等で
  // 判別できない人物として空欄のまま登録する（インポート実行者を代わりに
  // 設定することはしない）
  const resolveUser = (raw: string): AppUser | undefined => {
    const v = raw.trim()
    if (!v) return undefined
    return userByEmail.value.get(v.toLowerCase()) ?? userByName.value.get(normalizeName(v))
  }
  const createdByUser = resolveUser(get(COL.createdByEmail))
  const updatedByUser = resolveUser(get(COL.updatedByEmail))
  const kintoneId = get(COL.recordNumber) || undefined

  const form: KumiaiTransferForm = {
    requestType: requestType ?? 'new',
    kumiaiName,
    memberName,
    kintoneId,
    kana: get(COL.kana) || undefined,
    age: ageRaw ? Number(ageRaw) : undefined,
    applyMonth: parseApplyMonth(get(COL.applyMonth)) || undefined,
    priorOccupation: get(COL.priorOccupation) || undefined,
    groupNames,
    mainDirector: get(COL.mainDirector) || undefined,
    subDirector: get(COL.subDirector) || undefined,
    referrer: get(COL.referrer) || undefined,
    newPlan: get(COL.newPlanAtNew) || get(COL.newPlanAtChange) || undefined,
    launchDate: parseDate(get(COL.launchDate)) || undefined,
    day100Date: parseDate(get(COL.day100Date)) || undefined,
    jaccsRegistered: asProgress(get(COL.jaccsRegistered)),
    selfIntroPosted: asProgress(get(COL.selfIntroPosted)),
    profileEdited: asProgress(get(COL.profileEdited)),
    invoiceRegistered: get(COL.invoiceRegistered) === '有' ? '有' : '無',
    invoiceNumber: get(COL.invoiceNumber) || undefined,
    billingAddress: get(COL.billingAddress) || undefined,
    currentPlan: get(COL.currentPlan) || undefined,
    planChangeEmail: get(COL.planChangeEmail) || undefined,
    priorMainDirector: get(COL.priorMainDirector) || undefined,
    newMainDirector: get(COL.newMainDirector) || undefined,
    priorSubDirector: get(COL.priorSubDirector) || undefined,
    newSubDirector: get(COL.newSubDirector) || undefined,
    day50Date: parseDate(get(COL.day50Date)) || undefined,
    priorKumiaiName: get(COL.priorKumiaiName) || undefined,
    newKumiaiName: get(COL.newKumiaiName) || undefined,
    priorGroupName: get(COL.priorGroupName) || undefined,
    newGroupName: get(COL.newGroupName) || undefined,
  }

  let error = ''
  if (!kumiaiName) error = '組合名が未入力です'
  else if (!memberName) error = '組合員名が未入力です'
  else if (!requestType) error = `依頼内容「${get(COL.requestType)}」が認識できません`

  const existingId = kintoneId ? existingByKintoneId.value.get(kintoneId) : undefined

  return {
    form,
    createdByUid:   createdByUser?.uid ?? '',
    createdByName:  createdByUser?.displayName ?? '',
    createdAt:      parseDateTime(get(COL.createdAt)),
    updatedByUid:   updatedByUser?.uid ?? '',
    updatedByName:  updatedByUser?.displayName ?? '',
    updatedAt:      parseDateTime(get(COL.updatedAt)),
    status:         existingId ? 'duplicate' : 'new',
    existingId,
    valid: !error,
    error,
  }
}))

const validCount = computed(() => previewRows.value.filter(r => r.valid).length)
const errorCount = computed(() => previewRows.value.filter(r => !r.valid).length)
const newCount = computed(() => previewRows.value.filter(r => r.valid && r.status === 'new').length)
const duplicateCount = computed(() => previewRows.value.filter(r => r.valid && r.status === 'duplicate').length)

// ── Step3: インポート実行 ────────────────────────────────────────
const importing = ref(false)
const importDone = ref(false)
const importResult = ref({ success: 0, error: 0 })

const CONCURRENCY = 5

const handleImport = async () => {
  importing.value = true
  const targetRows = previewRows.value.filter(r => r.valid)
  let success = 0
  let errorN = 0

  for (let i = 0; i < targetRows.length; i += CONCURRENCY) {
    const chunk = targetRows.slice(i, i + CONCURRENCY)
    const results = await Promise.allSettled(
      chunk.map(row => row.status === 'duplicate'
        ? updateFromImport(row.existingId!, row.form, {
            updatedByUid: row.updatedByUid, updatedByName: row.updatedByName, updatedAt: row.updatedAt,
          })
        : createFromImport(row.form, {
            createdByUid: row.createdByUid, createdByName: row.createdByName, createdAt: row.createdAt,
            updatedByUid: row.updatedByUid, updatedByName: row.updatedByName, updatedAt: row.updatedAt,
          }),
      ),
    )
    results.forEach((r) => { if (r.status === 'fulfilled') success++; else errorN++ })
  }

  importResult.value = { success, error: errorN }
  importing.value = false
  importDone.value = true
}
</script>

<template>
  <div class="p-4 md:p-6 max-w-4xl mx-auto space-y-6">

    <div class="flex items-center gap-2 text-sm text-gray-400 flex-wrap">
      <NuxtLink to="/tools">業務ツールアプリ</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <NuxtLink to="/tools/kumiai-transfers">組合所属変更</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <span class="text-gray-600">CSVインポート</span>
    </div>

    <h1 class="text-xl font-bold text-gray-900 flex items-center gap-2">
      <Icon name="heroicons:arrow-up-tray" class="h-6 w-6 text-primary-600" />
      組合所属変更 — CSVインポート
    </h1>

    <!-- ステッパー -->
    <div class="flex items-center">
      <template v-for="(s, i) in steps" :key="i">
        <div class="flex items-center gap-2">
          <div
            class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold transition"
            :class="step > i + 1 ? 'bg-primary-600 text-white' : step === i + 1 ? 'bg-primary-600 text-white ring-4 ring-primary-100' : 'bg-gray-200 text-gray-500'"
          >
            <Icon v-if="step > i + 1" name="heroicons:check" class="h-4 w-4" />
            <span v-else>{{ i + 1 }}</span>
          </div>
          <span class="hidden sm:block text-sm font-medium" :class="step === i + 1 ? 'text-primary-700' : 'text-gray-400'">{{ s }}</span>
        </div>
        <div v-if="i < steps.length - 1" class="mx-2 flex-1 h-0.5" :class="step > i + 1 ? 'bg-primary-400' : 'bg-gray-200'" />
      </template>
    </div>

    <!-- Step 1: ファイルアップロード -->
    <div v-if="step === 1" class="card p-6 space-y-4">
      <div class="flex items-center justify-between">
        <h2 class="font-semibold text-gray-900">CSVファイルを選択</h2>
        <button type="button" class="text-xs text-primary-600 hover:underline flex items-center gap-1" @click="handleDownloadTemplate">
          <Icon name="heroicons:arrow-down-tray" class="h-3.5 w-3.5" />
          テンプレートをダウンロード
        </button>
      </div>
      <p class="text-sm text-gray-500">
        kintoneの「組合所属変更」アプリからエクスポートしたCSV（列見出しはテンプレート参照）をそのままアップロードできます。
      </p>

      <div
        class="flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed p-10 transition"
        :class="isDragging ? 'border-primary-400 bg-primary-50' : 'border-gray-300 bg-gray-50 hover:border-primary-300'"
        @dragover.prevent="isDragging = true"
        @dragleave="isDragging = false"
        @drop.prevent="onDrop"
      >
        <Icon name="heroicons:document-arrow-up" class="h-10 w-10 text-gray-400" />
        <div class="text-center">
          <p class="text-sm font-medium text-gray-700">ドラッグ&ドロップ、または</p>
          <label class="mt-1 cursor-pointer text-sm text-primary-600 hover:underline">
            ファイルを選択
            <input type="file" accept=".csv" class="sr-only" @change="onFileSelect" />
          </label>
        </div>
        <p class="text-xs text-gray-400">CSV形式（UTF-8 / Shift-JISいずれも可）</p>
      </div>

      <p v-if="parsing" class="text-sm text-gray-500 flex items-center gap-1.5">
        <Icon name="heroicons:arrow-path" class="h-4 w-4 animate-spin" />読み込み中...
      </p>
      <p v-if="parseError" class="text-sm text-red-600">{{ parseError }}</p>

      <div v-if="selectedFile && csvRows.length > 0" class="flex items-center gap-3 rounded-lg bg-green-50 p-3">
        <Icon name="heroicons:document-text" class="h-5 w-5 text-green-600" />
        <div class="min-w-0 flex-1">
          <p class="text-sm font-medium text-gray-900 truncate">{{ selectedFile.name }}</p>
          <p class="text-xs text-gray-500">{{ csvRows.length }}行を検出</p>
        </div>
        <button class="text-gray-400 hover:text-gray-600" @click="selectedFile = null; csvRows = []">
          <Icon name="heroicons:x-mark" class="h-4 w-4" />
        </button>
      </div>

      <div class="flex justify-end">
        <button class="btn-primary" :disabled="csvRows.length === 0" @click="step = 2">
          次へ：プレビュー確認
          <Icon name="heroicons:arrow-right" class="h-4 w-4 ml-1" />
        </button>
      </div>
    </div>

    <!-- Step 2: プレビュー -->
    <div v-if="step === 2" class="card p-6 space-y-4">
      <h2 class="font-semibold text-gray-900">インポートプレビュー</h2>

      <div class="flex flex-wrap gap-3">
        <div class="flex items-center gap-1.5 rounded-lg bg-green-50 px-3 py-2 text-sm font-medium text-green-700">
          <Icon name="heroicons:check-circle" class="h-4 w-4" />
          {{ newCount }}件 新規追加
        </div>
        <div v-if="duplicateCount > 0" class="flex items-center gap-1.5 rounded-lg bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700">
          <Icon name="heroicons:arrow-path-rounded-square" class="h-4 w-4" />
          {{ duplicateCount }}件 既存レコードを更新
        </div>
        <div v-if="errorCount > 0" class="flex items-center gap-1.5 rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-600">
          <Icon name="heroicons:exclamation-circle" class="h-4 w-4" />
          {{ errorCount }}件 エラー（スキップされます）
        </div>
      </div>

      <div class="overflow-x-auto max-h-96 overflow-y-auto">
        <table class="w-full text-sm">
          <thead class="sticky top-0 bg-white">
            <tr class="border-b border-gray-100 bg-gray-50">
              <th class="px-3 py-2 text-left text-xs font-semibold text-gray-500">状態</th>
              <th class="px-3 py-2 text-left text-xs font-semibold text-gray-500">依頼内容</th>
              <th class="px-3 py-2 text-left text-xs font-semibold text-gray-500">組合名</th>
              <th class="px-3 py-2 text-left text-xs font-semibold text-gray-500">組合員名</th>
              <th class="px-3 py-2 text-left text-xs font-semibold text-gray-500">備考・エラー</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-50">
            <tr v-for="(row, i) in previewRows" :key="i" :class="!row.valid ? 'bg-red-50' : ''">
              <td class="px-3 py-2">
                <span v-if="!row.valid" class="inline-flex items-center gap-1 text-xs text-red-600">
                  <Icon name="heroicons:exclamation-triangle" class="h-3.5 w-3.5" /> エラー
                </span>
                <span v-else-if="row.status === 'duplicate'" class="inline-flex items-center gap-1 text-xs text-blue-600">
                  <Icon name="heroicons:arrow-path-rounded-square" class="h-3.5 w-3.5" /> 更新
                </span>
                <span v-else class="inline-flex items-center gap-1 text-xs text-green-600">
                  <Icon name="heroicons:check" class="h-3.5 w-3.5" /> 新規
                </span>
              </td>
              <td class="px-3 py-2 text-gray-600">{{ KUMIAI_TRANSFER_TYPE_LABELS[row.form.requestType] }}</td>
              <td class="px-3 py-2 font-medium text-gray-900">{{ row.form.kumiaiName || '—' }}</td>
              <td class="px-3 py-2 text-gray-600">{{ row.form.memberName || '—' }}</td>
              <td class="px-3 py-2 text-xs text-red-500">{{ row.error }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="flex justify-between">
        <button class="btn-secondary" @click="step = 1">← 戻る</button>
        <button class="btn-primary" :disabled="validCount === 0" @click="step = 3">
          インポート実行へ
          <Icon name="heroicons:arrow-right" class="h-4 w-4 ml-1" />
        </button>
      </div>
    </div>

    <!-- Step 3: インポート実行 -->
    <div v-if="step === 3" class="card p-6 space-y-6">
      <h2 class="font-semibold text-gray-900">インポート実行</h2>

      <div v-if="!importDone" class="space-y-4">
        <div class="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-800">
          <Icon name="heroicons:exclamation-triangle" class="h-4 w-4 inline mr-1" />
          インポートを実行すると、<strong>{{ newCount }}件</strong>のレコードが新規追加され、
          <strong>{{ duplicateCount }}件</strong>の既存レコード（レコード番号が一致）が更新されます。この操作は取り消せません。
          作成者・更新者・作成日時・更新日時はCSVの値（メールアドレス・日時）をできる限りそのまま使用し、
          現在のユーザーと一致しない場合（脱退済み等）は空欄のまま登録します。
        </div>

        <div class="flex justify-between">
          <button class="btn-secondary" :disabled="importing" @click="step = 2">← 戻る</button>
          <button class="btn-primary" :disabled="importing" @click="handleImport">
            <Icon v-if="importing" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1" />
            {{ importing ? 'インポート中...' : 'インポートを実行する' }}
          </button>
        </div>
      </div>

      <!-- 完了 -->
      <div v-else class="text-center py-6 space-y-4">
        <div class="flex h-16 w-16 items-center justify-center rounded-full bg-green-100 mx-auto">
          <Icon name="heroicons:check" class="h-8 w-8 text-green-600" />
        </div>
        <h3 class="text-lg font-semibold text-gray-900">インポート完了</h3>
        <div class="flex justify-center gap-6 text-sm">
          <div class="text-center">
            <p class="text-2xl font-bold text-green-600">{{ importResult.success }}</p>
            <p class="text-gray-500">成功</p>
          </div>
          <div class="text-center">
            <p class="text-2xl font-bold text-red-500">{{ importResult.error }}</p>
            <p class="text-gray-500">エラー</p>
          </div>
        </div>
        <NuxtLink to="/tools/kumiai-transfers" class="btn-primary inline-flex">
          組合所属変更を確認する
        </NuxtLink>
      </div>
    </div>

  </div>
</template>
