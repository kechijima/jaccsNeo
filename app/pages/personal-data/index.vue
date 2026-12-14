<script setup lang="ts">
import type { QueryDocumentSnapshot } from 'firebase/firestore'
import { useCustomerStore } from '~/composables/useCustomerStore'
import { useSavedSearchStore } from '~/composables/useSavedSearchStore'
import { useDataScope } from '~/composables/useDataScope'
import { useOperationLog } from '~/composables/useOperationLog'
import { exportApoToExcel, downloadExcel } from '~/utils/csvCustomer'
import { getAnimalFortune } from '~/utils/animalFortune'
import type { Customer } from '~/types/customer'
import type { FilterOperator, FilterCondition, SavedSearch } from '~/types/savedSearch'

definePageMeta({ middleware: ['auth'] })

const store = useCustomerStore()
const router = useRouter()
const { user } = useCurrentUser()

// ── 閲覧範囲（ロールに応じて担当FPで絞り込む） ──────────────────────────
// 表示範囲トグルの既定値は「自分の担当のみ」のため、初期表示では自分の担当顧客
// だけをクエリで絞り込んで取得する（全件取得を避け、読み込みを軽量化する）。
// 「自分がサポートする範囲すべて」「全員」に切り替えた時だけ、その時点で初めて
// 広い範囲（EM2以上は配下を含む複数名、理事会・管理者は全件）を取得する
const { scopedFpNames, scopedFpUids, ensureScope } = useDataScope()
await ensureScope()

const myCustomers = ref<Customer[]>([])
myCustomers.value = await store.fetchMyCustomers(user.value?.uid ?? '', user.value?.displayName)

const broadScopeCustomers = ref<Customer[]>([])
const broadScopeLoaded = ref(false)
const broadScopeLoading = ref(false)
// 理事会・管理者（scopedFpNames === null、全顧客が対象）はページ単位で取得し、
// 「もっと見る」で追加取得する。EM2以上（配下を含む複数名）はuidのin検索で
// 元から絞り込まれており件数が限られるため、従来通り一括取得のままでよい
const broadScopeCursor = ref<QueryDocumentSnapshot | null>(null)
const broadScopeHasMore = ref(false)
const broadScopeFullyLoaded = ref(false)
const loadingMoreBroadScope = ref(false)

const loadBroadScope = async () => {
  if (broadScopeLoaded.value) return
  broadScopeLoading.value = true
  try {
    if (scopedFpNames.value === null) {
      const { customers, lastDoc, hasMore } = await store.fetchCustomersPage()
      broadScopeCustomers.value = customers
      broadScopeCursor.value = lastDoc
      broadScopeHasMore.value = hasMore
    } else {
      broadScopeCustomers.value = await store.fetchScopedCustomers([...(scopedFpUids.value ?? [])], [...scopedFpNames.value])
      broadScopeFullyLoaded.value = true
    }
    broadScopeLoaded.value = true
  } finally {
    broadScopeLoading.value = false
  }
}

const loadMoreBroadScope = async () => {
  if (!broadScopeHasMore.value || loadingMoreBroadScope.value || broadScopeFullyLoaded.value) return
  loadingMoreBroadScope.value = true
  try {
    const { customers, lastDoc, hasMore } = await store.fetchCustomersPage(broadScopeCursor.value ?? undefined)
    broadScopeCustomers.value = [...broadScopeCustomers.value, ...customers]
    broadScopeCursor.value = lastDoc
    broadScopeHasMore.value = hasMore
  } finally {
    loadingMoreBroadScope.value = false
  }
}

// 検索・詳細条件・リマインダー順ソートは読み込み済みの範囲でしか機能しないため、
// 「全員」表示時に実際に使われた時点で一度だけ全件へ読み込み直す
const loadAllBroadScope = async () => {
  if (broadScopeFullyLoaded.value || scopedFpNames.value !== null || broadScopeLoading.value) return
  broadScopeLoading.value = true
  try {
    await store.ensureLoaded()
    broadScopeCustomers.value = store.customers.value
    broadScopeFullyLoaded.value = true
    broadScopeHasMore.value = false
  } finally {
    broadScopeLoading.value = false
  }
}

// 「自分の担当のみ」/「自分の閲覧範囲すべて」の切り替え（デフォルトは自分の担当のみ）
const fpFilter = ref<'me' | 'scope'>('me')
const showFpScopeToggle = computed(() => scopedFpNames.value === null || (scopedFpNames.value?.size ?? 0) > 1)
watch(fpFilter, (val) => { if (val === 'scope') loadBroadScope() })

const scopedCustomers = computed(() => fpFilter.value === 'me' ? myCustomers.value : broadScopeCustomers.value)

// ── 絞り込み条件（項目を選択 → 条件を入力） ─────────────────────────────
type Operator = FilterOperator

interface FieldOption {
  key: string
  label: string
  type: 'text' | 'select'
  options?: { value: string; label: string }[]
  getValue: (c: Customer) => string
}

const FIELD_OPTIONS: FieldOption[] = [
  { key: 'name',           label: '氏名',         type: 'text',   getValue: c => c.name ?? '' },
  { key: 'nameKana',       label: 'フリガナ',     type: 'text',   getValue: c => c.nameKana ?? '' },
  {
    key: 'type', label: '個人/法人区分', type: 'select',
    options: [{ value: 'individual', label: '個人' }, { value: 'corporate', label: '法人' }],
    getValue: c => c.type ?? '',
  },
  {
    key: 'gender', label: '性別', type: 'select',
    options: [{ value: '男', label: '男' }, { value: '女', label: '女' }],
    getValue: c => c.gender ?? '',
  },
  { key: 'tel',            label: 'TEL',          type: 'text',   getValue: c => c.tel ?? '' },
  { key: 'email',          label: 'メールアドレス', type: 'text', getValue: c => c.email ?? '' },
  { key: 'address',        label: '住所',         type: 'text',   getValue: c => c.address ?? '' },
  { key: 'employer',       label: '勤務先',       type: 'text',   getValue: c => c.employer ?? '' },
  { key: 'relationship',   label: '関係性',       type: 'text',   getValue: c => c.relationship ?? '' },
  { key: 'stage',          label: '段数',         type: 'text',   getValue: c => c.stage ?? '' },
  { key: 'referralSource', label: '紹介元',       type: 'text',   getValue: c => c.referralSource ?? '' },
  { key: 'status1',        label: '状況（ワン）', type: 'text',   getValue: c => c.status1 ?? '' },
  { key: 'status2',        label: '状況（ツー）', type: 'text',   getValue: c => c.status2 ?? '' },
  { key: 'assignedFpName', label: '担当未来設計士', type: 'text', getValue: c => c.assignedFpName ?? '' },
  { key: 'companyName',    label: '法人名',       type: 'text',   getValue: c => c.companyName ?? '' },
  { key: 'industry',       label: '業種',         type: 'text',   getValue: c => c.industry ?? '' },
]

const OPERATOR_OPTIONS: { value: Operator; label: string }[] = [
  { value: 'contains',    label: '次のいずれかを含む' },
  { value: 'notContains', label: '含まない' },
  { value: 'equals',      label: '等しい' },
  { value: 'notEmpty',    label: '空でない' },
  { value: 'empty',       label: '空' },
]

type ConditionRow = FilterCondition

const makeCondition = (): ConditionRow => ({ field: FIELD_OPTIONS[0].key, operator: 'contains', value: '' })

const showFilter  = ref(false)
const matchMode   = ref<'and' | 'or'>('and')
const conditions  = ref<ConditionRow[]>([])

const addCondition = () => {
  if (conditions.value.length >= 5) return
  conditions.value.push(makeCondition())
}
const removeCondition = (idx: number) => conditions.value.splice(idx, 1)
const clearConditions = () => { conditions.value = []; matchMode.value = 'and' }

const fieldOf = (key: string) => FIELD_OPTIONS.find(f => f.key === key)!

const matchCondition = (c: Customer, cond: ConditionRow): boolean => {
  const field = fieldOf(cond.field)
  const actual = field.getValue(c).toLowerCase()
  const expected = cond.value.trim().toLowerCase()
  switch (cond.operator) {
    case 'notEmpty': return actual !== ''
    case 'empty':    return actual === ''
    case 'equals':   return actual === expected
    case 'notContains': return expected === '' || !actual.includes(expected)
    case 'contains':
    default:         return expected === '' || actual.includes(expected)
  }
}

// ── 検索・区分フィルタ ──────────────────────────────────────────────────
const searchQuery = ref('')
const filterType  = ref<'all' | 'individual' | 'corporate'>('all')
const sortBy = ref<'updatedAt' | 'reminder'>('updatedAt')

// リマインダー日時（"YYYY-MM-DDTHH:mm"形式やCSV由来の自由記述文字列）をDateへ変換
const parseReminderDate = (s?: string) => {
  if (!s) return null
  const d = new Date(s.includes('T') ? s : s.replace(' ', 'T'))
  return Number.isNaN(d.getTime()) ? null : d
}

// 顧客が持つリマインダーのうち、最も近い日時を返す（複数登録されている場合）
const nextReminder = (c: Customer): { label: string; date: Date } | null => {
  const withDates = (c.reminders ?? [])
    .map(r => ({ label: r.label, date: parseReminderDate(r.scheduledAt) }))
    .filter((r): r is { label: string; date: Date } => r.date !== null)
  if (withDates.length === 0) return null
  return withDates.reduce((soonest, r) => r.date < soonest.date ? r : soonest)
}

const activeConditionCount = computed(() =>
  conditions.value.filter(c => c.operator === 'notEmpty' || c.operator === 'empty' || c.value.trim() !== '').length
)

// 検索・詳細条件・リマインダー順ソートは「全員」表示時にページ単位で読み込んだ
// 範囲内だけでは正しく機能しないため、実際に使われた時点で全件読み込みへ切り替える
watch(searchQuery, (val) => { if (val.trim() && fpFilter.value === 'scope') loadAllBroadScope() })
watch(activeConditionCount, (count) => { if (count > 0 && fpFilter.value === 'scope') loadAllBroadScope() })
watch(sortBy, (val) => { if (val === 'reminder' && fpFilter.value === 'scope') loadAllBroadScope() })

const filtered = computed(() => {
  let list = scopedCustomers.value
  if (fpFilter.value === 'me' && user.value?.displayName) {
    list = list.filter(c => c.assignedFpName === user.value!.displayName)
  }
  if (filterType.value !== 'all') {
    list = list.filter(c => c.type === filterType.value)
  }
  const q = searchQuery.value.trim().toLowerCase()
  if (q) {
    list = list.filter(c =>
      c.name?.toLowerCase().includes(q) ||
      c.nameKana?.toLowerCase().includes(q) ||
      c.tel?.includes(q) ||
      c.email?.toLowerCase().includes(q),
    )
  }

  const activeConditions = conditions.value.filter(
    c => c.operator === 'notEmpty' || c.operator === 'empty' || c.value.trim() !== '',
  )
  if (activeConditions.length > 0) {
    list = list.filter(c => {
      const results = activeConditions.map(cond => matchCondition(c, cond))
      return matchMode.value === 'and' ? results.every(Boolean) : results.some(Boolean)
    })
  }

  // 並び替え（リマインダー順を選んだ場合のみ。設定なし顧客は末尾へ）
  if (sortBy.value === 'reminder') {
    list = list.slice().sort((a, b) => {
      const ra = nextReminder(a)
      const rb = nextReminder(b)
      if (ra && rb) return ra.date.getTime() - rb.date.getTime()
      if (ra) return -1
      if (rb) return 1
      return 0
    })
  }

  return list
})

// ── 保存した検索（ログインユーザーごとにlocalStorageへ永続化） ────────
const savedSearchStore = useSavedSearchStore()
const mySavedSearches = savedSearchStore.getForUser(computed(() => user.value?.uid))

const showSaveModal   = ref(false)
const saveSearchName  = ref('')

const openSaveModal = () => {
  saveSearchName.value = ''
  showSaveModal.value = true
}

const confirmSaveSearch = () => {
  const name = saveSearchName.value.trim()
  if (!name) return
  savedSearchStore.save({
    uid: user.value?.uid ?? 'mock-user-123',
    name,
    searchQuery: searchQuery.value,
    filterType: filterType.value,
    matchMode: matchMode.value,
    conditions: conditions.value.map(c => ({ ...c })),
  })
  showSaveModal.value = false
}

const applySavedSearch = (s: SavedSearch) => {
  searchQuery.value = s.searchQuery
  filterType.value  = s.filterType
  matchMode.value   = s.matchMode
  conditions.value  = s.conditions.map(c => ({ ...c }))
  showFilter.value  = conditions.value.length > 0
}

const removeSavedSearch = (s: SavedSearch) => {
  if (!confirm(`検索条件「${s.name}」を削除しますか？`)) return
  savedSearchStore.remove(s.id)
}

// ── ページネーション（大量データのため描画件数を制限） ────────────────
const pageSize = ref(25)
const currentPage = ref(1)

const totalPages = computed(() => Math.max(1, Math.ceil(filtered.value.length / pageSize.value)))

const pagedList = computed(() => {
  const start = (currentPage.value - 1) * pageSize.value
  return filtered.value.slice(start, start + pageSize.value)
})

const pageRangeLabel = computed(() => {
  if (filtered.value.length === 0) return '0件'
  const start = (currentPage.value - 1) * pageSize.value + 1
  const end = Math.min(currentPage.value * pageSize.value, filtered.value.length)
  return `${start}〜${end}件 / 全${filtered.value.length}件`
})

// 絞り込み条件が変わったら1ページ目に戻す
watch([searchQuery, filterType, conditions, matchMode, pageSize, fpFilter, sortBy], () => {
  currentPage.value = 1
}, { deep: true })

// データ件数が減ってページ範囲外になった場合は末尾ページへ調整
watch(totalPages, (tp) => {
  if (currentPage.value > tp) currentPage.value = tp
})

const goToPage = (p: number) => {
  currentPage.value = Math.min(Math.max(1, p), totalPages.value)
}

// ── フォロー表出力（絞り込み結果全件を出力。格子付きExcelファイル） ──────────
const handleExportApo = async () => {
  const buffer = await exportApoToExcel(filtered.value)
  const label = new Date().toLocaleDateString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '')
  downloadExcel(buffer, `apo_report_${label}.xlsx`)
  useOperationLog().log('csv_export', `アポ確認Excel（${filtered.value.length}件）`).catch(() => {})
}

// ── ステータス色 ──────────────────────────────────────────────────────────
const statusColor = (s: string) => {
  const map: Record<string, string> = {
    'ワン中':       'bg-sky-100 text-sky-700',
    'ワン済み':     'bg-blue-100 text-blue-700',
    'ツー中':       'bg-indigo-100 text-indigo-700',
    'ツー済み':     'bg-purple-100 text-purple-700',
    'アポ調整中':   'bg-amber-100 text-amber-700',
    '成約':         'bg-green-100 text-green-700',
    '完了':         'bg-gray-100 text-gray-500',
    '不成立':       'bg-red-100 text-red-600',
  }
  return map[s] ?? 'bg-gray-100 text-gray-500'
}
</script>

<template>
  <div class="p-4 md:p-6 max-w-7xl mx-auto space-y-5">

    <!-- ===== ページヘッダー ===== -->
    <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
      <div>
        <h1 class="text-xl md:text-2xl font-bold text-gray-900 flex items-center gap-2">
          <Icon name="heroicons:identification" class="h-6 w-6 text-primary-600" />
          顧客情報
        </h1>
        <p class="mt-1 text-sm text-gray-500">顧客の詳細情報管理・CSV連携</p>
      </div>
      <div class="flex items-center gap-2 flex-wrap">
        <!-- アポ分析 -->
        <NuxtLink to="/personal-data/apo" class="btn-secondary text-sm flex items-center gap-1.5">
          <Icon name="heroicons:chart-bar" class="h-4 w-4" />
          アポ分析
        </NuxtLink>
        <!-- フォロー表出力 -->
        <button class="btn-secondary text-sm flex items-center gap-1.5" @click="handleExportApo">
          <Icon name="heroicons:calendar-days" class="h-4 w-4" />
          フォロー表出力
        </button>
        <NuxtLink to="/customers/import" class="btn-secondary text-sm flex items-center gap-1.5">
          <Icon name="heroicons:arrow-up-tray" class="h-4 w-4" />
          CSVインポート
        </NuxtLink>
        <NuxtLink to="/customers/new" class="btn-primary text-sm flex items-center gap-1.5">
          <Icon name="heroicons:plus" class="h-4 w-4" />
          新規登録
        </NuxtLink>
      </div>
    </div>

    <!-- ===== サマリーカード ===== -->
    <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
      <div class="card p-4">
        <p class="text-xs text-gray-500">総件数</p>
        <p class="mt-1 text-2xl font-bold text-gray-900">{{ scopedCustomers.length }}<span class="text-xs font-normal text-gray-400 ml-1">件</span></p>
      </div>
      <div class="card p-4">
        <p class="text-xs text-gray-500">個人</p>
        <p class="mt-1 text-2xl font-bold text-gray-900">{{ scopedCustomers.filter(c => c.type !== 'corporate').length }}<span class="text-xs font-normal text-gray-400 ml-1">件</span></p>
      </div>
      <div class="card p-4">
        <p class="text-xs text-gray-500">法人</p>
        <p class="mt-1 text-2xl font-bold text-gray-900">{{ scopedCustomers.filter(c => c.type === 'corporate').length }}<span class="text-xs font-normal text-gray-400 ml-1">件</span></p>
      </div>
      <div class="card p-4">
        <p class="text-xs text-gray-500">絞り込み結果</p>
        <p class="mt-1 text-2xl font-bold text-primary-600">{{ filtered.length }}<span class="text-xs font-normal text-gray-400 ml-1">件</span></p>
      </div>
    </div>

    <!-- ===== 担当FP範囲トグル ===== -->
    <div v-if="showFpScopeToggle" class="flex items-center gap-2">
      <span class="text-xs text-gray-400 shrink-0">表示範囲</span>
      <button
        class="px-3 py-1.5 rounded-full text-sm font-medium transition"
        :class="fpFilter === 'me' ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'"
        @click="fpFilter = 'me'"
      >自分の担当のみ</button>
      <button
        class="px-3 py-1.5 rounded-full text-sm font-medium transition"
        :class="fpFilter === 'scope' ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'"
        @click="fpFilter = 'scope'"
      >{{ scopedFpNames === null ? '全員' : '自分がサポートする範囲すべて' }}</button>
      <Icon v-if="broadScopeLoading" name="heroicons:arrow-path" class="h-4 w-4 text-gray-400 animate-spin" />
      <button
        v-if="fpFilter === 'scope' && broadScopeHasMore && !broadScopeFullyLoaded"
        type="button"
        class="text-xs text-primary-600 hover:underline shrink-0 disabled:opacity-40"
        :disabled="broadScopeLoading"
        @click="loadMoreBroadScope"
      >続きを読み込む（{{ broadScopeCustomers.length }}件読み込み済み）</button>
    </div>
    <p v-else class="text-xs text-gray-400">自分（{{ user?.displayName }}）の担当データのみ表示しています</p>

    <!-- ===== 検索・区分フィルタ ===== -->
    <div class="flex flex-col sm:flex-row gap-2">
      <div class="relative flex-1">
        <Icon name="heroicons:magnifying-glass" class="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
        <input
          v-model="searchQuery"
          type="text"
          placeholder="氏名・フリガナ・電話・メールで検索..."
          class="input-field pl-9 text-sm"
        />
      </div>
      <div class="flex items-center gap-2 flex-wrap">
        <button
          v-for="btn in [{ key: 'all', label: 'すべて' }, { key: 'individual', label: '個人' }, { key: 'corporate', label: '法人' }]"
          :key="btn.key"
          class="px-3 py-1.5 rounded-full text-sm font-medium transition"
          :class="filterType === btn.key
            ? 'bg-primary-600 text-white'
            : 'bg-gray-100 text-gray-600 hover:bg-gray-200'"
          @click="filterType = btn.key as any"
        >{{ btn.label }}</button>
        <!-- 並び替え -->
        <select v-model="sortBy" class="input-field text-sm py-1.5 w-auto">
          <option value="updatedAt">更新日順</option>
          <option value="reminder">リマインダー順</option>
        </select>
        <!-- 詳細条件トグル -->
        <button
          class="relative flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition shrink-0"
          :class="activeConditionCount > 0
            ? 'border-primary-400 bg-primary-50 text-primary-700'
            : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'"
          @click="showFilter = !showFilter"
        >
          <Icon name="heroicons:adjustments-horizontal" class="h-4 w-4" />
          詳細条件
          <span
            v-if="activeConditionCount > 0"
            class="flex h-4 w-4 items-center justify-center rounded-full bg-primary-500 text-[10px] text-white font-bold"
          >{{ activeConditionCount }}</span>
        </button>
        <!-- 現在の条件を保存 -->
        <button
          class="flex items-center gap-1.5 rounded-lg border border-gray-200 bg-white px-3 py-1.5 text-sm font-medium text-gray-600 hover:bg-gray-50 transition shrink-0"
          @click="openSaveModal"
        >
          <Icon name="heroicons:bookmark" class="h-4 w-4" />
          保存
        </button>
      </div>
    </div>

    <!-- ===== 保存した検索（ログインユーザーごと） ===== -->
    <div v-if="mySavedSearches.length > 0" class="flex flex-wrap items-center gap-2">
      <span class="text-xs text-gray-400 shrink-0 flex items-center gap-1">
        <Icon name="heroicons:bookmark-square" class="h-3.5 w-3.5" />
        保存した検索
      </span>
      <span
        v-for="s in mySavedSearches"
        :key="s.id"
        class="inline-flex items-center gap-1 rounded-full bg-gray-100 pl-3 pr-1.5 py-1 text-xs text-gray-700 hover:bg-gray-200 transition"
      >
        <button class="hover:text-primary-700 transition" @click="applySavedSearch(s)">{{ s.name }}</button>
        <button class="p-0.5 rounded-full hover:bg-gray-300 text-gray-400 hover:text-red-500 transition" @click="removeSavedSearch(s)">
          <Icon name="heroicons:x-mark" class="h-3 w-3" />
        </button>
      </span>
    </div>

    <!-- ===== 詳細条件パネル（項目を選択して条件を入れる） ===== -->
    <Transition
      enter-active-class="transition duration-150"
      enter-from-class="opacity-0 -translate-y-2"
      enter-to-class="opacity-100 translate-y-0"
      leave-active-class="transition duration-100"
      leave-from-class="opacity-100 translate-y-0"
      leave-to-class="opacity-0 -translate-y-2"
    >
      <div v-if="showFilter" class="card p-4 space-y-3">
        <div class="flex items-center justify-between">
          <p class="text-xs font-semibold text-gray-500">条件</p>
          <p class="text-xs text-gray-500">
            <span class="font-bold text-primary-600">{{ filtered.length }}</span>件が該当
          </p>
        </div>

        <div v-if="conditions.length === 0" class="text-sm text-gray-400 py-2">
          条件がありません。「＋条件を追加」から項目を選択して条件を設定してください。
        </div>

        <div
          v-for="(cond, idx) in conditions"
          :key="idx"
          class="flex flex-wrap items-center gap-2"
        >
          <!-- 項目選択 -->
          <select v-model="cond.field" class="input-field text-sm py-1.5 w-auto min-w-[140px]">
            <option v-for="f in FIELD_OPTIONS" :key="f.key" :value="f.key">{{ f.label }}</option>
          </select>
          <!-- 演算子選択 -->
          <select v-model="cond.operator" class="input-field text-sm py-1.5 w-auto min-w-[140px]">
            <option v-for="op in OPERATOR_OPTIONS" :key="op.value" :value="op.value">{{ op.label }}</option>
          </select>
          <!-- 値入力（空/空でない の場合は不要） -->
          <template v-if="cond.operator !== 'notEmpty' && cond.operator !== 'empty'">
            <select
              v-if="fieldOf(cond.field).type === 'select'"
              v-model="cond.value"
              class="input-field text-sm py-1.5 w-auto min-w-[120px]"
            >
              <option value="">選択してください</option>
              <option v-for="opt in fieldOf(cond.field).options" :key="opt.value" :value="opt.value">{{ opt.label }}</option>
            </select>
            <input
              v-else
              v-model="cond.value"
              type="text"
              placeholder="値を入力..."
              class="input-field text-sm py-1.5 flex-1 min-w-[140px]"
            />
          </template>
          <button
            class="text-gray-400 hover:text-red-500 transition shrink-0"
            @click="removeCondition(idx)"
          >
            <Icon name="heroicons:minus-circle" class="h-5 w-5" />
          </button>
        </div>

        <button
          v-if="conditions.length < 5"
          class="text-sm text-primary-600 hover:underline flex items-center gap-1"
          @click="addCondition"
        >
          <Icon name="heroicons:plus" class="h-4 w-4" />
          条件を追加
        </button>

        <div v-if="conditions.length > 0" class="flex items-center justify-between pt-2 border-t border-gray-100">
          <div class="flex items-center gap-4">
            <label class="flex items-center gap-1.5 text-sm text-gray-600 cursor-pointer">
              <input type="radio" value="and" v-model="matchMode" class="text-primary-600" />
              すべての条件を満たす
            </label>
            <label class="flex items-center gap-1.5 text-sm text-gray-600 cursor-pointer">
              <input type="radio" value="or" v-model="matchMode" class="text-primary-600" />
              いずれかの条件を満たす
            </label>
          </div>
          <button class="text-xs text-gray-400 hover:text-red-500 transition" @click="clearConditions">
            すべてクリア
          </button>
        </div>
      </div>
    </Transition>

    <!-- ===== テーブル（PC） ===== -->
    <div class="hidden md:block card overflow-hidden">
      <div class="overflow-x-auto">
        <table class="w-full text-sm">
          <thead>
            <tr class="border-b border-gray-100 bg-gray-50">
              <th class="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">氏名</th>
              <th class="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">性別</th>
              <th class="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">生年月日</th>
              <th class="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">動物占い</th>
              <th class="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">電話</th>
              <th class="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">住所</th>
              <th class="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">ステータス</th>
              <th class="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">リマインダー</th>
              <th class="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">区分</th>
              <th class="px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider whitespace-nowrap">詳細</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-50">
            <tr
              v-for="c in pagedList"
              :key="c.id"
              class="hover:bg-gray-50 transition-colors cursor-pointer"
              @click="router.push(`/customers/${c.id}`)"
            >
              <td class="px-4 py-3">
                <div class="font-medium text-gray-900 whitespace-nowrap">{{ c.name }}</div>
                <div class="text-xs text-gray-400 mt-0.5">{{ c.nameKana }}</div>
              </td>
              <td class="px-4 py-3 text-gray-600 text-xs whitespace-nowrap">{{ c.gender ?? '—' }}</td>
              <td class="px-4 py-3 text-gray-600 text-xs whitespace-nowrap">{{ c.dob?.replace(/-/g, '/') ?? '—' }}</td>
              <td class="px-4 py-3 text-gray-600 text-xs whitespace-nowrap">
                <span v-if="getAnimalFortune(c.dob)" class="inline-flex items-center gap-1">
                  <span>{{ getAnimalFortune(c.dob)!.emoji }}</span>
                  <span>{{ getAnimalFortune(c.dob)!.color }}の{{ getAnimalFortune(c.dob)!.animal }}</span>
                </span>
                <span v-else class="text-gray-300">—</span>
              </td>
              <td class="px-4 py-3 text-gray-600 text-xs whitespace-nowrap">{{ c.tel ?? '—' }}</td>
              <td class="px-4 py-3 text-gray-500 text-xs max-w-[160px]">
                <span class="line-clamp-1">{{ c.address ?? '—' }}</span>
              </td>
              <td class="px-4 py-3 whitespace-nowrap">
                <span v-if="c.status1" class="badge text-xs" :class="statusColor(c.status1)">
                  {{ c.status1.length > 20 ? c.status1.slice(0, 20) + '...' : c.status1 }}
                </span>
                <span v-else class="text-xs text-gray-300">—</span>
              </td>
              <td class="px-4 py-3 whitespace-nowrap">
                <span v-if="nextReminder(c)" class="badge text-xs bg-rose-50 text-rose-600 flex items-center gap-1 w-fit">
                  <Icon name="heroicons:bell-alert" class="h-3 w-3" />
                  {{ nextReminder(c)!.date.toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' }) }}
                </span>
                <span v-else class="text-xs text-gray-300">—</span>
              </td>
              <td class="px-4 py-3 whitespace-nowrap">
                <span
                  class="badge text-xs"
                  :class="c.type === 'corporate' ? 'bg-amber-50 text-amber-700' : 'bg-blue-50 text-blue-700'"
                >
                  {{ c.type === 'corporate' ? '法人' : '個人' }}
                </span>
              </td>
              <td class="px-4 py-3 whitespace-nowrap">
                <NuxtLink
                  :to="`/customers/${c.id}`"
                  class="inline-flex items-center gap-0.5 text-xs text-primary-600 hover:underline"
                  @click.stop
                >
                  詳細
                  <Icon name="heroicons:arrow-top-right-on-square" class="h-3 w-3" />
                </NuxtLink>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <div v-if="filtered.length === 0" class="p-12 text-center">
        <Icon name="heroicons:magnifying-glass" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
        <p class="text-gray-400 text-sm">該当するデータが見つかりませんでした</p>
      </div>
    </div>

    <!-- ===== カード一覧（SP） ===== -->
    <div class="md:hidden space-y-3">
      <div
        v-for="c in pagedList"
        :key="c.id"
        class="card p-4"
      >
        <div class="flex items-start justify-between gap-3 mb-2">
          <div>
            <p class="font-semibold text-gray-900">{{ c.name }}</p>
            <p class="text-xs text-gray-400 mt-0.5">{{ c.nameKana }}</p>
          </div>
          <div class="flex items-center gap-1.5">
            <span v-if="c.status1" class="badge text-xs" :class="statusColor(c.status1)">{{ c.status1.length > 15 ? c.status1.slice(0, 15) + '...' : c.status1 }}</span>
            <span
              class="badge text-xs"
              :class="c.type === 'corporate' ? 'bg-amber-50 text-amber-700' : 'bg-blue-50 text-blue-700'"
            >{{ c.type === 'corporate' ? '法人' : '個人' }}</span>
          </div>
        </div>
        <div class="grid grid-cols-2 gap-1 text-xs text-gray-500 mb-3">
          <div v-if="c.tel"><Icon name="heroicons:phone" class="h-3 w-3 inline mr-1" />{{ c.tel }}</div>
          <div v-if="c.dob"><Icon name="heroicons:calendar" class="h-3 w-3 inline mr-1" />{{ c.dob?.replace(/-/g, '/') }}</div>
          <div v-if="getAnimalFortune(c.dob)">{{ getAnimalFortune(c.dob)!.emoji }} {{ getAnimalFortune(c.dob)!.color }}の{{ getAnimalFortune(c.dob)!.animal }}</div>
          <div v-if="c.address" class="col-span-2 truncate"><Icon name="heroicons:map-pin" class="h-3 w-3 inline mr-1" />{{ c.address }}</div>
          <div v-if="nextReminder(c)" class="col-span-2 text-rose-600">
            <Icon name="heroicons:bell-alert" class="h-3 w-3 inline mr-1" />
            {{ nextReminder(c)!.label || 'リマインダー' }}（{{ nextReminder(c)!.date.toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric' }) }}）
          </div>
        </div>
        <NuxtLink
          :to="`/customers/${c.id}`"
          class="block w-full text-center text-xs text-primary-600 font-medium py-2 rounded-lg border border-primary-200 hover:bg-primary-50 transition"
        >
          詳細を見る →
        </NuxtLink>
      </div>
      <div v-if="filtered.length === 0" class="card p-12 text-center">
        <Icon name="heroicons:magnifying-glass" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
        <p class="text-gray-400 text-sm">該当するデータが見つかりませんでした</p>
      </div>
    </div>

    <!-- ===== ページネーション ===== -->
    <div v-if="filtered.length > 0" class="flex flex-col sm:flex-row items-center justify-between gap-3">
      <p class="text-xs text-gray-400">{{ pageRangeLabel }}</p>
      <div class="flex items-center gap-1">
        <button
          class="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition"
          :disabled="currentPage <= 1"
          @click="goToPage(1)"
        >
          <Icon name="heroicons:chevron-double-left" class="h-4 w-4" />
        </button>
        <button
          class="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition"
          :disabled="currentPage <= 1"
          @click="goToPage(currentPage - 1)"
        >
          <Icon name="heroicons:chevron-left" class="h-4 w-4" />
        </button>
        <span class="px-3 text-sm text-gray-600 font-medium whitespace-nowrap">
          {{ currentPage }} / {{ totalPages }} ページ
        </span>
        <button
          class="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition"
          :disabled="currentPage >= totalPages"
          @click="goToPage(currentPage + 1)"
        >
          <Icon name="heroicons:chevron-right" class="h-4 w-4" />
        </button>
        <button
          class="rounded-lg p-1.5 text-gray-500 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition"
          :disabled="currentPage >= totalPages"
          @click="goToPage(totalPages)"
        >
          <Icon name="heroicons:chevron-double-right" class="h-4 w-4" />
        </button>
        <select v-model.number="pageSize" class="input-field text-xs py-1.5 ml-2 w-auto">
          <option :value="25">25件/ページ</option>
          <option :value="50">50件/ページ</option>
          <option :value="100">100件/ページ</option>
        </select>
      </div>
    </div>

    <!-- ===== 検索条件保存モーダル ===== -->
    <Teleport to="body">
      <div
        v-if="showSaveModal"
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/40"
        @click.self="showSaveModal = false"
      >
        <div class="bg-white w-full max-w-sm rounded-2xl p-6 space-y-4 shadow-xl mx-4 max-h-[85vh] overflow-y-auto">
          <div class="flex items-center justify-between">
            <h3 class="font-bold text-gray-900 flex items-center gap-2">
              <Icon name="heroicons:bookmark" class="h-5 w-5 text-primary-600" />
              検索条件を保存
            </h3>
            <button class="p-1.5 rounded-lg hover:bg-gray-100 transition" @click="showSaveModal = false">
              <Icon name="heroicons:x-mark" class="h-5 w-5 text-gray-500" />
            </button>
          </div>

          <div>
            <label class="block text-xs font-medium text-gray-500 mb-1.5">検索条件の名前</label>
            <input
              v-model="saveSearchName"
              type="text"
              placeholder="例：担当顧客・アポ調整中"
              class="input-field text-sm"
              @keydown.enter="confirmSaveSearch"
            />
          </div>

          <p class="text-xs text-gray-400">現在のキーワード・区分・詳細条件がこの名前で保存され、次回以降ワンクリックで呼び出せます。</p>

          <div class="flex gap-3 pt-1">
            <button class="flex-1 btn-secondary" @click="showSaveModal = false">キャンセル</button>
            <button class="flex-1 btn-primary" :disabled="!saveSearchName.trim()" @click="confirmSaveSearch">保存する</button>
          </div>
        </div>
      </div>
    </Teleport>

  </div>
</template>
