<script setup lang="ts">
// kintoneエクスポートCSVから、このアプリ（AppDef）が連携しているserviceTypeの
// 案件データを一括登録するインポートウィザード。
// customers/import.vue（パーソナルデータの一括インポート）と同じ4ステップ構成だが、
// あちらと異なりダミーデータではなく実際にアップロードされたCSVを解析する
import { readCsvFile, parseCsv } from '~/utils/csv'
import { downloadCsv } from '~/utils/csvCustomer'
import { useAppDefs } from '~/composables/useAppDefs'
import { useCustomerStore } from '~/composables/useCustomerStore'
import { useServices } from '~/composables/useServices'
import type { AppDef } from '~/types/appDef'
import { STATUS_LABELS } from '~/types/service'
import type { ServiceCase, ServiceCaseForm, ServiceStatus, ServiceType } from '~/types/service'
import type { AppUser } from '~/types/user'

definePageMeta({ middleware: ['auth', 'admin'] })

const route = useRoute()
const appId = computed(() => route.params.appId as string)

const { fetchOne } = useAppDefs()
const { customers, ensureLoaded: ensureCustomersLoaded } = useCustomerStore()
const { createCase, fetchAllCasesForType } = useServices()

const loading = ref(true)
const loadError = ref('')
const app = ref<AppDef | null>(null)

// 「担当者」「担当未来設計士」はCSV上ではメールアドレスのため、ユーザー一覧と
// 突き合わせてUIDに変換する（types/customer.tsの担当未来設計士と同じ考え方）
const allUsers = ref<AppUser[]>([])
const userByEmail = computed(() => new Map(
  allUsers.value.filter(u => u.email).map(u => [u.email.trim().toLowerCase(), u]),
))

onMounted(async () => {
  try {
    const [fetched, , users] = await Promise.all([fetchOne(appId.value), ensureCustomersLoaded(), useUsers().fetchUsers()])
    allUsers.value = users
    if (!fetched) {
      loadError.value = 'アプリが見つかりませんでした'
    } else if (!fetched.sourceServiceType) {
      loadError.value = 'このアプリはまだ既存データと連携されていません。アプリ設定の「既存データとの連携」で対象アプリを選択してください'
    } else {
      app.value = fetched
    }
  } catch (e: any) {
    loadError.value = e.message ?? 'アプリの取得に失敗しました'
  } finally {
    loading.value = false
  }
})

const serviceType = computed(() => app.value?.sourceServiceType as ServiceType | undefined)

// ── CSVエクスポート ───────────────────────────────────────────
// マッピングステップで使っているGENERIC_FIELD_OPTIONS・app.fieldsと同じ列構成で
// 出力することで、エクスポートしたCSVがそのままこの画面で再インポート可能になる
const exporting = ref(false)
const exportError = ref('')

// 担当者・担当未来設計士はUID保存のため、エクスポートではメールアドレスに
// 変換して出力する（インポート側がメールアドレスを期待しているため、出力した
// CSVをそのまま再インポートできるようにするための対応）。案件1件ごとに
// allUsers.value.find()（線形探索）するとケース数×ユーザー数で重くなるため、
// Mapを使ってO(1)で引けるようにする
const userByUid = computed(() => new Map(allUsers.value.map(u => [u.uid, u])))
const emailOf = (uid?: string) => uid ? (userByUid.value.get(uid)?.email ?? '') : ''
// 再インポート時にparseDateValue()でそのまま解釈できる形式（YYYY-MM-DD HH:mm:ss）で出力する
const formatTimestamp = (ts: any) => ts?.toDate ? ts.toDate().toLocaleString('sv-SE') : ''

// 顧客名の解決も同様に、案件ごとのcustomers.value.find()を避けるためMapを使う
const customerById = computed(() => new Map(customers.value.map(c => [c.id, c])))

const exportColumns = computed(() => [
  { label: '顧客名', get: (c: ServiceCase) => customerById.value.get(c.customerId)?.name ?? '' },
  ...GENERIC_FIELD_OPTIONS.map(o => ({
    label: o.label,
    get: (c: ServiceCase) => {
      if (USER_FIELD_KEYS.has(o.value)) return emailOf((c as any)[o.value])
      if (o.value === 'status') return STATUS_LABELS[c.status]
      if (o.value === 'createdAt' || o.value === 'updatedAt') return formatTimestamp((c as any)[o.value])
      return (c as any)[o.value] ?? ''
    },
  })),
  ...(app.value?.fields ?? [])
    .filter(f => !['label', 'space', 'record_number'].includes(f.type))
    .map(f => ({
      label: f.label,
      get: (c: ServiceCase) => {
        const v = c.customFields?.[f.id]
        if (f.type === 'assignee') return emailOf(typeof v === 'string' ? v : undefined)
        return Array.isArray(v) ? v.join('、') : (v ?? '')
      },
    })),
])

const handleExport = async () => {
  if (!serviceType.value) return
  exporting.value = true
  exportError.value = ''
  try {
    await ensureCustomersLoaded()
    const cases = await fetchAllCasesForType(serviceType.value)
    const header = exportColumns.value.map(c => `"${c.label}"`).join(',')
    const rows = cases.map(c =>
      exportColumns.value.map(col => `"${String(col.get(c)).replace(/"/g, '""')}"`).join(','),
    )
    const csvText = [header, ...rows].join('\r\n')
    const today = new Date().toISOString().slice(0, 10)
    downloadCsv(csvText, `${app.value?.name ?? 'export'}_${today}.csv`)
  } catch (e: any) {
    exportError.value = e.message ?? 'エクスポートに失敗しました'
  } finally {
    exporting.value = false
  }
}

// ── ステップ管理 ─────────────────────────────────────────────
const step = ref(1)
const steps = ['CSVアップロード', 'フィールドマッピング', 'プレビュー・検証', 'インポート実行']

// ── Step1: CSVアップロード ─────────────────────────────────────
const selectedFile = ref<File | null>(null)
const isDragging = ref(false)
const parsing = ref(false)
const parseError = ref('')
const csvHeaders = ref<string[]>([])
const csvRows = ref<Record<string, string>[]>([])

const loadFile = async (file: File) => {
  selectedFile.value = file
  parsing.value = true
  parseError.value = ''
  try {
    const text = await readCsvFile(file)
    const { headers, rows } = parseCsv(text)
    if (headers.length === 0) throw new Error('CSVの列（ヘッダー行）を読み取れませんでした')
    csvHeaders.value = headers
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

// ── Step2: フィールドマッピング ─────────────────────────────────
// マッピング先: 顧客名（一致用）／汎用項目（対応開始日・成約日・金額・会社名・備考・
// 計上フィー・計上月・リマインダー日・リマインダー内容）／このアプリ専用項目（AppDefのfields）
const CUSTOMER_NAME_TARGET = '__customerName'
const GENERIC_FIELD_OPTIONS = [
  { value: 'contractDate',    label: '成約日' },
  { value: 'amount',          label: '金額・保険料' },
  { value: 'accountingFee',   label: '計上フィー' },
  { value: 'accountingMonth', label: '計上月' },
  { value: 'notes',           label: '備考・メモ' },
  { value: 'reminderDate',    label: 'リマインダー日' },
  { value: 'reminderNote',    label: 'リマインダー内容' },
  { value: 'plannerUid',      label: '担当未来設計士（メールアドレス）' },
  { value: 'assigneeUid',     label: '担当者（メールアドレス）' },
  { value: 'status',          label: 'ステータス（進捗状況）' },
  { value: 'createdAt',       label: '作成日時' },
  { value: 'updatedAt',       label: '更新日時' },
]
// CSVの値がメールアドレスとして渡され、ユーザーと突き合わせてUID化する対象の
// マッピング先キー（固定フィールド側）。アプリ専用の「担当者」カスタムフィールド
// （type === 'assignee'）も同様にUID化が必要だが、こちらはpreviewRows側で
// fieldsById経由のtype判定により個別に扱う
const USER_FIELD_KEYS = new Set(['plannerUid', 'assigneeUid'])
// ステータスの日本語ラベル（kintoneの「進捗状況」）⇔内部キーの変換用
const STATUS_LABEL_TO_VALUE: Record<string, ServiceStatus> = Object.fromEntries(
  (Object.entries(STATUS_LABELS) as [ServiceStatus, string][]).map(([k, v]) => [v, k]),
)
// kintoneエクスポートの日時表記（YYYY/MM/DD HH:mm、YYYY-MM-DD等）を緩く解釈する。
// 解釈できない場合はnullを返し、呼び出し側で警告のみ（行はエラーにしない）とする
const parseDateValue = (raw: string): Date | null => {
  const direct = new Date(raw)
  if (!isNaN(direct.getTime())) return direct
  const normalized = new Date(raw.replace(/\//g, '-').replace(' ', 'T'))
  return isNaN(normalized.getTime()) ? null : normalized
}

// kintoneはチェックボックス・複数選択項目を選択肢ごとに別列として書き出す
// （列見出しが「フィールド名[選択肢名]」の形式になり、値は選択されていれば"1"等、
// されていなければ"-"等になる）。この列見出しからフィールド名・選択肢名を取り出す
const OPTION_COLUMN_RE = /^(.+)\[(.+)\]$/
const parseOptionColumn = (header: string): { baseLabel: string; option: string } | null => {
  const m = header.match(OPTION_COLUMN_RE)
  return m ? { baseLabel: m[1].trim(), option: m[2].trim() } : null
}
// 選択肢列の値が「未選択」を表すとみなす値（空文字はraw自体が既に除外されるためここでは
// ダッシュ類・0のみを見ればよい）
const CHECKBOX_FALSY = new Set(['-', '－', 'ー', '―', '0'])

// アプリ側に「担当者」カスタムフィールド（type: 'assignee'）が追加されている場合、
// 画面（customers/[id]/services/[serviceType]/new.vue等）はそちらを優先して使い、
// 固定フィールドのassigneeUidは使わない（重複を避ける設計）。CSVマッピングの
// 選択肢も同じ考え方に合わせ、その場合は固定の「担当者」選択肢を出さない
// （紐付け先が2つあるように見えて片方が無視される、という混乱を避けるため）
const hasDynamicAssigneeField = computed(() => (app.value?.fields ?? []).some(f => f.type === 'assignee'))

const fieldOptions = computed(() => [
  { value: '', label: '（マッピングしない）' },
  { value: CUSTOMER_NAME_TARGET, label: '★顧客名（既存の顧客と照合します）' },
  ...GENERIC_FIELD_OPTIONS.filter(o => o.value !== 'assigneeUid' || !hasDynamicAssigneeField.value),
  ...(app.value?.fields ?? [])
    .filter(f => !['label', 'space', 'record_number'].includes(f.type))
    .map(f => ({ value: f.id, label: `［${app.value!.name}］${f.label}` })),
])

const mapping = ref<Record<string, string>>({})

// チェックボックス・複数選択タイプのフィールドを、ラベル文字列から引けるようにする
// （kintoneの「フィールド名[選択肢名]」形式の列見出しをこのフィールドへ自動マッピングするため）
const checkboxFieldByLabel = computed(() => new Map(
  (app.value?.fields ?? []).filter(f => ['checkbox', 'multi_select'].includes(f.type)).map(f => [f.label, f]),
))

// 列名から「顧客名」「氏名」等を含むものを初期値として自動推定しておく（変更可能）。
// 「フィールド名[選択肢名]」形式の列（kintoneのチェックボックス・複数選択の書き出し形式）は、
// フィールド名が一致するチェックボックス・複数選択タイプのフィールドへまとめて自動マッピングする
// （手動で選択肢の数だけ同じ項目を選び直す手間を無くすため）
watch(csvHeaders, (headers) => {
  const m: Record<string, string> = {}
  headers.forEach((h) => {
    const optionCol = parseOptionColumn(h)
    const matchedField = optionCol ? checkboxFieldByLabel.value.get(optionCol.baseLabel) : undefined
    if (matchedField) {
      m[h] = matchedField.id
    } else if (/顧客|氏名|名前/.test(h) && !Object.values(m).includes(CUSTOMER_NAME_TARGET)) {
      m[h] = CUSTOMER_NAME_TARGET
    } else {
      m[h] = ''
    }
  })
  mapping.value = m
})

const hasCustomerMapping = computed(() => Object.values(mapping.value).includes(CUSTOMER_NAME_TARGET))
const defaultStatus = ref<ServiceStatus>('consulting')

// ── Step3: プレビュー・検証 ─────────────────────────────────────
interface PreviewRow {
  customerName: string
  matchedCustomerId: string | null
  formFields: Partial<ServiceCaseForm>
  customFields: Record<string, string | string[]>
  valid: boolean
  error: string
  warnings: string[]
}

const splitMultiValue = (raw: string): string[] =>
  raw.split(/[、,]/).map(s => s.trim()).filter(Boolean)

// 姓名の間の空白（半角／全角／連続スペース）の有無や違いだけで不一致になるケースが
// あったため、比較前に空白文字をすべて除去する（「山田 太郎」「山田　太郎」「山田太郎」
// をすべて同一人物として扱う）
const normalizeCustomerName = (name: string): string => name.replace(/[\s\u3000]/g, '')

const previewRows = computed<PreviewRow[]>(() => {
  const nameCol = Object.entries(mapping.value).find(([, target]) => target === CUSTOMER_NAME_TARGET)?.[0]
  const fieldsById = new Map((app.value?.fields ?? []).map(f => [f.id, f]))
  // 顧客名のマッチングをCSV行ごとにcustomers.value.find()（線形探索）で行うと、
  // 行数×顧客数の掛け算で非常に重くなる（例: 1000行×5000顧客=500万回の文字列比較）。
  // Mapを一度だけ構築し、各行はO(1)で引けるようにする
  const customerByName = new Map(customers.value.map(c => [normalizeCustomerName(c.name), c]))

  return csvRows.value.map((row) => {
    const customerName = nameCol ? (row[nameCol] ?? '').trim() : ''
    const matched = customerName ? customerByName.get(normalizeCustomerName(customerName)) : undefined

    const formFields: Partial<ServiceCaseForm> = {}
    const customFields: Record<string, string | string[]> = {}
    const missingRequired: string[] = []
    const warnings: string[] = []

    for (const [col, target] of Object.entries(mapping.value)) {
      if (!target || target === CUSTOMER_NAME_TARGET) continue
      const raw = (row[col] ?? '').trim()
      if (!raw) continue

      const def = fieldsById.get(target)

      // 「フィールド名[選択肢名]」形式の列（kintoneのチェックボックス・複数選択の書き出し形式）を
      // チェックボックス・複数選択タイプのフィールドへマッピングした場合、値は「選択されているか
      // どうか」のフラグとして扱い、選択肢名を配列に積み上げる（同じフィールドへマッピングされた
      // 他の選択肢列の結果とマージする。通常のテキスト列として直接マッピングした場合は、
      // 従来通り読点・カンマ区切りの複数値として扱う）
      if (def && ['checkbox', 'multi_select'].includes(def.type)) {
        const optionCol = parseOptionColumn(col)
        if (optionCol && optionCol.baseLabel === def.label) {
          if (!CHECKBOX_FALSY.has(raw)) {
            const existing = Array.isArray(customFields[target]) ? customFields[target] as string[] : []
            customFields[target] = [...existing, optionCol.option]
          }
          continue
        }
      }

      const isUserField = USER_FIELD_KEYS.has(target) || def?.type === 'assignee'
      if (isUserField) {
        const matchedUser = userByEmail.value.get(raw.toLowerCase())
        if (matchedUser) {
          if (GENERIC_FIELD_OPTIONS.some(o => o.value === target)) {
            ;(formFields as Record<string, string>)[target] = matchedUser.uid
          } else {
            customFields[target] = matchedUser.uid
          }
        } else {
          warnings.push(`「${raw}」に一致するユーザーが見つかりません`)
        }
        continue
      }

      if (target === 'status') {
        const resolved = STATUS_LABEL_TO_VALUE[raw]
        if (resolved) formFields.status = resolved
        else warnings.push(`ステータス「${raw}」が不明なため、一律設定（${STATUS_LABELS[defaultStatus.value]}）を適用します`)
        continue
      }

      if (target === 'createdAt' || target === 'updatedAt') {
        const parsed = parseDateValue(raw)
        if (parsed) formFields[target] = parsed
        else warnings.push(`「${raw}」を日時として解釈できないため、${target === 'createdAt' ? '作成日時' : '更新日時'}はインポート実行時刻になります`)
        continue
      }

      if (GENERIC_FIELD_OPTIONS.some(o => o.value === target)) {
        ;(formFields as Record<string, string>)[target] = raw
      } else {
        customFields[target] = def && ['checkbox', 'multi_select'].includes(def.type)
          ? splitMultiValue(raw)
          : raw
      }
    }

    for (const f of app.value?.fields ?? []) {
      if (f.required && !['label', 'space', 'record_number'].includes(f.type)) {
        const v = customFields[f.id]
        if (!v || (Array.isArray(v) && v.length === 0)) missingRequired.push(f.label)
      }
    }

    let error = ''
    if (!nameCol) error = '顧客名の列がマッピングされていません'
    else if (!customerName) error = '顧客名が空です'
    else if (!matched) error = '一致する顧客が見つかりません'
    else if (missingRequired.length > 0) error = `必須項目が未入力: ${missingRequired.join('、')}`

    return {
      customerName,
      matchedCustomerId: matched?.id ?? null,
      formFields,
      customFields,
      valid: !error,
      error,
      warnings,
    }
  })
})

const validCount = computed(() => previewRows.value.filter(r => r.valid).length)
const errorCount = computed(() => previewRows.value.filter(r => !r.valid).length)
const warningCount = computed(() => previewRows.value.filter(r => r.warnings.length > 0).length)

// ── Step4: インポート実行 ───────────────────────────────────────
const importing = ref(false)
const importDone = ref(false)
const importProgress = ref(0)
const importResult = ref({ success: 0, error: 0 })

// 大量行を一度に投げず、5件ずつ並行実行してFirestoreへの同時書き込みを抑える
const CONCURRENCY = 5

const handleImport = async () => {
  if (!serviceType.value) return
  importing.value = true
  importProgress.value = 0
  const targetRows = previewRows.value.filter(r => r.valid)
  let success = 0
  let errorN = 0

  for (let i = 0; i < targetRows.length; i += CONCURRENCY) {
    const chunk = targetRows.slice(i, i + CONCURRENCY)
    const results = await Promise.allSettled(chunk.map(row =>
      createCase(row.matchedCustomerId!, serviceType.value!, {
        status: defaultStatus.value,
        ...row.formFields,
        customFields: Object.keys(row.customFields).length > 0 ? row.customFields : undefined,
      }),
    ))
    results.forEach((r) => { if (r.status === 'fulfilled') success++; else errorN++ })
    importProgress.value = Math.min(100, Math.round(((i + chunk.length) / targetRows.length) * 100))
  }

  importResult.value = { success, error: errorN }
  importing.value = false
  importDone.value = true
}
</script>

<template>
  <div class="p-4 md:p-6 max-w-4xl mx-auto space-y-6">

    <div class="flex items-center gap-3">
      <NuxtLink :to="`/admin/apps/${appId}`" class="text-sm text-gray-400 hover:text-gray-600">← アプリ設定</NuxtLink>
    </div>
    <h1 class="text-xl font-bold text-gray-900 flex items-center gap-2">
      <Icon name="heroicons:arrow-up-tray" class="h-6 w-6 text-primary-600" />
      {{ app?.name ? `${app.name} — ` : '' }}kintone CSVインポート
    </h1>

    <div v-if="loading" class="card p-10 text-center">
      <Icon name="heroicons:arrow-path" class="h-8 w-8 text-gray-300 mx-auto mb-2 animate-spin" />
    </div>

    <div v-else-if="loadError" class="card p-8 text-center">
      <Icon name="heroicons:exclamation-circle" class="h-10 w-10 text-amber-300 mx-auto mb-3" />
      <p class="text-sm text-gray-500">{{ loadError }}</p>
    </div>

    <template v-else>

      <!-- CSVエクスポート -->
      <div class="card p-5 flex items-center justify-between gap-4 flex-wrap">
        <div>
          <h2 class="font-semibold text-gray-900 flex items-center gap-2">
            <Icon name="heroicons:arrow-down-tray" class="h-5 w-5 text-primary-600" />
            現在の案件データをCSVエクスポート
          </h2>
          <p class="text-xs text-gray-400 mt-0.5">下のインポートと同じ列構成のCSVを出力します（出力したCSVをそのまま再インポートできます）</p>
          <p v-if="exportError" class="text-xs text-red-500 mt-1">{{ exportError }}</p>
        </div>
        <button type="button" class="btn-secondary text-sm flex items-center gap-1.5" :disabled="exporting" @click="handleExport">
          <Icon v-if="exporting" name="heroicons:arrow-path" class="h-4 w-4 animate-spin" />
          <Icon v-else name="heroicons:arrow-down-tray" class="h-4 w-4" />
          {{ exporting ? 'エクスポート中...' : 'CSVエクスポート' }}
        </button>
      </div>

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
        <h2 class="font-semibold text-gray-900">CSVファイルを選択</h2>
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
          <p class="text-xs text-gray-400">CSV形式（kintoneエクスポート形式対応。UTF-8 / Shift-JISいずれも可）</p>
        </div>

        <p v-if="parsing" class="text-sm text-gray-500 flex items-center gap-1.5">
          <Icon name="heroicons:arrow-path" class="h-4 w-4 animate-spin" />読み込み中...
        </p>
        <p v-if="parseError" class="text-sm text-red-600">{{ parseError }}</p>

        <div v-if="selectedFile && csvHeaders.length > 0" class="flex items-center gap-3 rounded-lg bg-green-50 p-3">
          <Icon name="heroicons:document-text" class="h-5 w-5 text-green-600" />
          <div class="min-w-0 flex-1">
            <p class="text-sm font-medium text-gray-900 truncate">{{ selectedFile.name }}</p>
            <p class="text-xs text-gray-500">{{ csvRows.length }}行 / {{ csvHeaders.length }}列を検出</p>
          </div>
          <button class="text-gray-400 hover:text-gray-600" @click="selectedFile = null; csvHeaders = []; csvRows = []">
            <Icon name="heroicons:x-mark" class="h-4 w-4" />
          </button>
        </div>

        <div class="flex justify-end">
          <button class="btn-primary" :disabled="csvHeaders.length === 0" @click="step = 2">
            次へ：フィールドマッピング
            <Icon name="heroicons:arrow-right" class="h-4 w-4 ml-1" />
          </button>
        </div>
      </div>

      <!-- Step 2: フィールドマッピング -->
      <div v-if="step === 2" class="card p-6 space-y-4">
        <h2 class="font-semibold text-gray-900">フィールドマッピング設定</h2>
        <p class="text-sm text-gray-500">
          CSVの列とシステムのフィールドを対応付けてください。
          「★顧客名」は既存の顧客情報の氏名と完全一致で照合するために必須です。
          kintoneのチェックボックス・複数選択項目を書き出した「フィールド名［選択肢名］」形式の
          列は、同名のチェックボックス・複数選択フィールドへ自動でまとめてマッピングされます
          （選択されている列のみ、その選択肢が反映されます）。
        </p>

        <div class="overflow-x-auto">
          <table class="w-full text-sm">
            <thead>
              <tr class="border-b border-gray-100 bg-gray-50">
                <th class="px-4 py-2 text-left text-xs font-semibold text-gray-500">CSV列名</th>
                <th class="px-4 py-2 text-left text-xs font-semibold text-gray-500">サンプル値</th>
                <th class="px-4 py-2 text-left text-xs font-semibold text-gray-500">マッピング先</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-50">
              <tr v-for="col in csvHeaders" :key="col">
                <td class="px-4 py-2 font-medium text-gray-700">{{ col }}</td>
                <td class="px-4 py-2 text-gray-400 text-xs truncate max-w-[160px]">{{ csvRows[0]?.[col] || '—' }}</td>
                <td class="px-4 py-2">
                  <select v-model="mapping[col]" class="input-field py-1 text-sm">
                    <option v-for="opt in fieldOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
                  </select>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <p v-if="!hasCustomerMapping" class="text-sm text-red-600 flex items-center gap-1.5">
          <Icon name="heroicons:exclamation-circle" class="h-4 w-4" />
          「★顧客名」に対応する列を1つ選択してください
        </p>

        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">インポートする案件に設定するステータス</label>
          <select v-model="defaultStatus" class="input-field text-sm max-w-xs">
            <option value="consulting">相談中</option>
            <option value="considering">検討中</option>
            <option value="contracted">成約</option>
            <option value="completed">完了</option>
            <option value="failed">不成立</option>
          </select>
          <p class="mt-1 text-xs text-gray-400">CSVの「ステータス」列をマッピングした場合はその値を優先します。未マッピング・値が不明な行にはここで選んだステータスを一律で設定します</p>
        </div>

        <div class="flex justify-between">
          <button class="btn-secondary" @click="step = 1">← 戻る</button>
          <button class="btn-primary" :disabled="!hasCustomerMapping" @click="step = 3">
            次へ：プレビュー確認
            <Icon name="heroicons:arrow-right" class="h-4 w-4 ml-1" />
          </button>
        </div>
      </div>

      <!-- Step 3: プレビュー -->
      <div v-if="step === 3" class="card p-6 space-y-4">
        <h2 class="font-semibold text-gray-900">インポートプレビュー</h2>

        <div class="flex gap-3">
          <div class="flex items-center gap-1.5 rounded-lg bg-green-50 px-3 py-2 text-sm font-medium text-green-700">
            <Icon name="heroicons:check-circle" class="h-4 w-4" />
            {{ validCount }}件 インポート可能
          </div>
          <div v-if="errorCount > 0" class="flex items-center gap-1.5 rounded-lg bg-red-50 px-3 py-2 text-sm font-medium text-red-600">
            <Icon name="heroicons:exclamation-circle" class="h-4 w-4" />
            {{ errorCount }}件 エラー（スキップされます）
          </div>
          <div v-if="warningCount > 0" class="flex items-center gap-1.5 rounded-lg bg-amber-50 px-3 py-2 text-sm font-medium text-amber-700">
            <Icon name="heroicons:exclamation-triangle" class="h-4 w-4" />
            {{ warningCount }}件 警告あり
          </div>
        </div>

        <div class="overflow-x-auto max-h-96 overflow-y-auto">
          <table class="w-full text-sm">
            <thead class="sticky top-0 bg-white">
              <tr class="border-b border-gray-100 bg-gray-50">
                <th class="px-3 py-2 text-left text-xs font-semibold text-gray-500">状態</th>
                <th class="px-3 py-2 text-left text-xs font-semibold text-gray-500">顧客名</th>
                <th class="px-3 py-2 text-left text-xs font-semibold text-gray-500">備考・エラー</th>
              </tr>
            </thead>
            <tbody class="divide-y divide-gray-50">
              <tr v-for="(row, i) in previewRows" :key="i" :class="!row.valid ? 'bg-red-50' : row.warnings.length > 0 ? 'bg-amber-50' : ''">
                <td class="px-3 py-2">
                  <span v-if="!row.valid" class="inline-flex items-center gap-1 text-xs text-red-600">
                    <Icon name="heroicons:exclamation-triangle" class="h-3.5 w-3.5" /> エラー
                  </span>
                  <span v-else-if="row.warnings.length > 0" class="inline-flex items-center gap-1 text-xs text-amber-700">
                    <Icon name="heroicons:exclamation-triangle" class="h-3.5 w-3.5" /> 警告
                  </span>
                  <span v-else class="inline-flex items-center gap-1 text-xs text-green-600">
                    <Icon name="heroicons:check" class="h-3.5 w-3.5" /> OK
                  </span>
                </td>
                <td class="px-3 py-2 font-medium text-gray-900">{{ row.customerName || '—' }}</td>
                <td class="px-3 py-2 text-xs" :class="!row.valid ? 'text-red-500' : 'text-amber-700'">{{ row.error || row.warnings.join(' / ') }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="flex justify-between">
          <button class="btn-secondary" @click="step = 2">← 戻る</button>
          <button class="btn-primary" :disabled="validCount === 0" @click="step = 4">
            インポート実行へ
            <Icon name="heroicons:arrow-right" class="h-4 w-4 ml-1" />
          </button>
        </div>
      </div>

      <!-- Step 4: インポート実行 -->
      <div v-if="step === 4" class="card p-6 space-y-6">
        <h2 class="font-semibold text-gray-900">インポート実行</h2>

        <div v-if="!importDone" class="space-y-4">
          <div class="rounded-xl bg-amber-50 border border-amber-200 p-4 text-sm text-amber-800">
            <Icon name="heroicons:exclamation-triangle" class="h-4 w-4 inline mr-1" />
            インポートを実行すると、<strong>{{ validCount }}件</strong>の案件が「{{ app?.name }}」に追加されます。この操作は取り消せません。
          </div>

          <div v-if="importing" class="space-y-1.5">
            <div class="h-2 rounded-full bg-gray-100 overflow-hidden">
              <div class="h-full bg-primary-500 transition-all" :style="{ width: `${importProgress}%` }" />
            </div>
            <p class="text-xs text-gray-500 text-center">{{ importProgress }}%</p>
          </div>

          <div class="flex justify-between">
            <button class="btn-secondary" :disabled="importing" @click="step = 3">← 戻る</button>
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
          <NuxtLink :to="`/services/${serviceType}`" class="btn-primary inline-flex">
            案件一覧を確認する
          </NuxtLink>
        </div>
      </div>

    </template>
  </div>
</template>
