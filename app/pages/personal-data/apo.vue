<script setup lang="ts">
import { exportApoToExcel, downloadExcel } from '~/utils/csvCustomer'
import { useCustomerStore } from '~/composables/useCustomerStore'
import { useOperationLog } from '~/composables/useOperationLog'
import { useUsers } from '~/composables/useUsers'
import { useDataScope } from '~/composables/useDataScope'
import { useServices } from '~/composables/useServices'
import { useLifeInsuranceCases } from '~/composables/useLifeInsuranceCases'
import { useAuthStore } from '~/stores/auth'
import type { Customer } from '~/types/customer'
import { SERVICE_LABELS } from '~/types/service'

definePageMeta({ middleware: ['auth'] })

const { fetchMyCustomers } = useCustomerStore()
const { fetchUsers } = useUsers()
const { fetchCaseLinksForCustomers } = useServices()
const { fetchCustomerIdsWithCases: fetchLifeInsuranceCustomerIds } = useLifeInsuranceCases()
const authStore = useAuthStore()

// ── 分析対象者の選択 ────────────────────────────────────────────────────
// 一般ユーザーは常に自分自身が分析対象（他人は選べない）。EM2以上は自分が
// サポートする配下メンバーから、理事会・システム管理者は全メンバーから選べる
const { scopedFpUids, ensureScope } = useDataScope()
await ensureScope()

const targetOptions = ref<{ uid: string; displayName: string }[]>([])
onMounted(async () => {
  if (scopedFpUids.value === null) {
    const users = await fetchUsers().catch(() => [])
    targetOptions.value = users.filter(u => !u.isWithdrawn).map(u => ({ uid: u.uid, displayName: u.displayName }))
  } else if (scopedFpUids.value.size > 1) {
    const users = await fetchUsers().catch(() => [])
    targetOptions.value = users.filter(u => !u.isWithdrawn && scopedFpUids.value!.has(u.uid)).map(u => ({ uid: u.uid, displayName: u.displayName }))
  }
})
const showTargetSelector = computed(() => targetOptions.value.length > 1)
const targetSelectOptions = computed(() => targetOptions.value.map(u => ({ id: u.uid, label: u.displayName })))

const targetUid = ref(authStore.user?.uid ?? '')
const targetDisplayName = computed(() =>
  targetOptions.value.find(u => u.uid === targetUid.value)?.displayName ?? authStore.user?.displayName ?? '',
)

// ── 選択中の対象者の顧客データ ──────────────────────────────────────────
// （全件取得だと読み込みが重いため、Firestore側でassignedFpId/assignedFpNameに
// よる絞り込みクエリを使う。顧客一覧全体の取得は行わない）
const customers = ref<Customer[]>([])
const customersLoading = ref(false)
const loadCustomersForTarget = async () => {
  customersLoading.value = true
  try {
    customers.value = await fetchMyCustomers(targetUid.value, targetDisplayName.value)
  } finally {
    customersLoading.value = false
  }
}
await loadCustomersForTarget()
watch(targetUid, loadCustomersForTarget)

const scopeMessage = computed(() =>
  targetUid.value === authStore.user?.uid
    ? '自分のアポ状況を分析できます'
    : `${targetDisplayName.value}さんのアポ状況を分析しています`,
)

const parse = (dateStr?: string) => (dateStr ? new Date(dateStr) : null)

// ── アポ対象顧客（appointment1 or appointment2 を持つ、またはアポ調整中） ────────
const apoCustomers = computed<Customer[]>(() => customers.value.filter(c =>
  c.appointment1?.place ||
  c.appointment2?.place ||
  c.status1 === 'アポ調整中',
))

// 分析対象（選択中の対象者の顧客そのもの。取得時点でFirestore側で既に
// 絞り込み済みのため、以前あったクライアント側の再絞り込みは不要）
const targetAllCustomers = computed<Customer[]>(() => customers.value)
const targetApoCustomers = computed<Customer[]>(() => apoCustomers.value)

const BAR_COLORS = ['bg-primary-500', 'bg-sky-500', 'bg-amber-400', 'bg-emerald-500', 'bg-rose-400', 'bg-purple-400', 'bg-gray-400']

const toRatioRows = (list: Customer[], getLabel: (c: Customer) => string) => {
  const total = list.length
  const counts: Record<string, number> = {}
  for (const c of list) {
    const label = getLabel(c) || '未設定'
    counts[label] = (counts[label] ?? 0) + 1
  }
  return Object.entries(counts).map(([label, count]) => ({
    label, count, pct: total ? Math.round((count / total) * 1000) / 10 : 0,
  }))
}

// ── 性別構成（男 → 女 → その他の順、未設定は末尾） ────────────────────────
const GENDER_ORDER = ['男', '女']
const genderStats = computed(() => {
  const rows = toRatioRows(targetAllCustomers.value, c => c.gender ?? '')
  return rows.sort((a, b) => {
    const ai = GENDER_ORDER.indexOf(a.label)
    const bi = GENDER_ORDER.indexOf(b.label)
    if (ai >= 0 && bi >= 0) return ai - bi
    if (ai >= 0) return -1
    if (bi >= 0) return 1
    return b.count - a.count
  })
})

// ── 段数別構成（数字順、未設定は末尾） ────────────────────────────────────
const stageStats = computed(() => {
  const rows = toRatioRows(targetAllCustomers.value, c => c.stage ?? '')
  return rows.sort((a, b) => {
    const an = Number(a.label)
    const bn = Number(b.label)
    const aValid = a.label !== '未設定' && !Number.isNaN(an)
    const bValid = b.label !== '未設定' && !Number.isNaN(bn)
    if (aValid && bValid) return an - bn
    if (aValid) return -1
    if (bValid) return 1
    return a.label.localeCompare(b.label, 'ja')
  })
})

// ── 紹介元別構成（件数の多い順、未設定は末尾） ────────────────────────────
const referralStats = computed(() => {
  const rows = toRatioRows(targetAllCustomers.value, c => c.referralSource ?? '')
  return rows.sort((a, b) => {
    if (a.label === '未設定') return 1
    if (b.label === '未設定') return -1
    return b.count - a.count
  })
})

// ── 活動状況別構成（状況（ワン）・状況（ツー）、件数の多い順、未設定は末尾） ──
const sortByCountDesc = (rows: ReturnType<typeof toRatioRows>) => rows.sort((a, b) => {
  if (a.label === '未設定') return 1
  if (b.label === '未設定') return -1
  return b.count - a.count
})
const status1Stats = computed(() => sortByCountDesc(toRatioRows(targetAllCustomers.value, c => c.status1 ?? '')))
const status2Stats = computed(() => sortByCountDesc(toRatioRows(targetAllCustomers.value, c => c.status2 ?? '')))

// ── ワン→ツー移行率 ────────────────────────────────────────────────────
// ワンの状況・日付のいずれかが記載されていれば「ワンが記録されている」状態とし、
// そのうちツーの状況・日付のいずれかも記載されていれば「移行済み」とみなす
const hasOneRecorded = (c: Customer): boolean => !!(c.status1 || c.appointment1?.date)
const hasTwoRecorded = (c: Customer): boolean => !!(c.status2 || c.appointment2?.date)
const conversionStats = computed(() => {
  const base = targetAllCustomers.value.filter(hasOneRecorded)
  const converted = base.filter(hasTwoRecorded)
  return {
    base: base.length,
    converted: converted.length,
    notConverted: base.length - converted.length,
    rate: base.length ? Math.round((converted.length / base.length) * 1000) / 10 : 0,
  }
})

// ── 売上への移行率（各アプリへの紐づけ状況） ────────────────────────────
// 顧客の自己申告データ（services）ではなく、実際の案件レコード（customers/{id}/
// services/{type}/cases、生命保険のみ専用コレクション）の有無で「本当に売上に
// 繋がっているか」を集計する。対象者・対象顧客が変わるたびに取得し直す
const linkStatsLoading = ref(false)
const customerLinkedTypes = ref<Map<string, Set<string>>>(new Map())
const loadLinkStats = async () => {
  const ids = targetAllCustomers.value.map(c => c.id)
  linkStatsLoading.value = true
  try {
    const [caseLinks, liIds] = await Promise.all([
      fetchCaseLinksForCustomers(ids),
      fetchLifeInsuranceCustomerIds(ids),
    ])
    const merged = new Map<string, Set<string>>(caseLinks)
    for (const id of liIds) {
      if (!merged.has(id)) merged.set(id, new Set())
      merged.get(id)!.add('lifeInsurance')
    }
    customerLinkedTypes.value = merged
  } finally {
    linkStatsLoading.value = false
  }
}
watch(targetAllCustomers, loadLinkStats, { immediate: true })

const linkOverallStats = computed(() => {
  const total = targetAllCustomers.value.length
  const linked = targetAllCustomers.value.filter(c => (customerLinkedTypes.value.get(c.id)?.size ?? 0) > 0).length
  return { total, linked, rate: total ? Math.round((linked / total) * 1000) / 10 : 0 }
})

const linkByAppStats = computed(() => {
  const total = targetAllCustomers.value.length
  const counts: Record<string, number> = {}
  for (const c of targetAllCustomers.value) {
    for (const type of customerLinkedTypes.value.get(c.id) ?? []) {
      counts[type] = (counts[type] ?? 0) + 1
    }
  }
  return Object.entries(counts)
    .map(([key, count]) => ({
      label: SERVICE_LABELS[key] ?? key,
      count,
      pct: total ? Math.round((count / total) * 1000) / 10 : 0,
    }))
    .sort((a, b) => b.count - a.count)
})

// ── アポ一覧（分析対象で絞り込み済み。画面には表示せず、Excel出力のみで使用） ──
const filteredList = computed<Customer[]>(() => {
  const list = targetApoCustomers.value

  // 日付順にソート（確定分は近い順、調整中は末尾）
  return [...list].sort((a, b) => {
    const da = parse(a.appointment2?.date) ?? parse(a.appointment1?.date)
    const db = parse(b.appointment2?.date) ?? parse(b.appointment1?.date)
    if (!da && !db) return 0
    if (!da) return 1
    if (!db) return -1
    return da.getTime() - db.getTime()
  })
})

// ── Excel出力（格子付き） ──────────────────────────────────────────────────────
const handleExport = async () => {
  const buffer = await exportApoToExcel(filteredList.value)
  const label = new Date().toLocaleDateString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit' }).replace(/\//g, '')
  downloadExcel(buffer, `apo_report_${label}.xlsx`)
  useOperationLog().log('csv_export', `アポ確認Excel（${filteredList.value.length}件）`).catch(() => {})
}

</script>

<template>
  <div class="p-4 md:p-6 max-w-5xl mx-auto space-y-6">

    <!-- ヘッダー -->
    <div class="flex items-start justify-between gap-3 flex-wrap">
      <div>
        <div class="flex items-center gap-2">
          <NuxtLink to="/personal-data" class="text-sm text-gray-400 hover:text-gray-600 flex items-center gap-1">
            <Icon name="heroicons:chevron-left" class="h-4 w-4" />顧客情報
          </NuxtLink>
        </div>
        <h1 class="text-xl font-bold text-gray-900 mt-1 flex items-center gap-2">
          <Icon name="heroicons:chart-bar" class="h-5 w-5 text-primary-500" />
          アポ状況分析
        </h1>
        <p class="text-sm text-gray-500 mt-0.5">アポの状況をサポート者と確認・共有する</p>
        <p class="text-xs text-gray-400 mt-0.5">{{ scopeMessage }}</p>
      </div>
      <button class="btn-primary text-sm flex items-center gap-1.5" @click="handleExport">
        <Icon name="heroicons:arrow-down-tray" class="h-4 w-4" />
        フォロー表出力
      </button>
    </div>
    <p class="text-xs text-gray-400 -mt-2">このページでは集計結果のみを表示します。1件ずつの詳細な確認は「フォロー表出力」のExcelをご利用ください</p>

    <!-- 分析対象者（EM2以上は配下メンバー、理事会・管理者は全員から選べる。一般は自分のみのため非表示） -->
    <div v-if="showTargetSelector" class="flex items-center gap-2">
      <span class="text-xs text-gray-400 shrink-0">分析対象</span>
      <div class="w-64">
        <SearchableSelect
          v-model="targetUid"
          :items="targetSelectOptions"
          placeholder="対象者を選択..."
          search-placeholder="名前で検索..."
        />
      </div>
      <Icon v-if="customersLoading" name="heroicons:arrow-path" class="h-4 w-4 text-gray-400 animate-spin" />
    </div>

    <!-- 顧客属性分析（性別・段数） -->
    <div class="grid sm:grid-cols-2 gap-4">
      <div class="card p-5 space-y-4">
        <h2 class="font-semibold text-gray-900 flex items-center gap-2">
          <Icon name="heroicons:user-group" class="h-5 w-5 text-primary-500" />
          性別構成
          <span class="text-gray-400 font-normal text-xs ml-1">{{ targetAllCustomers.length }}件</span>
        </h2>
        <div v-if="genderStats.length === 0" class="text-sm text-gray-400 text-center py-6">データがありません</div>
        <div v-else class="space-y-2.5">
          <div v-for="(g, i) in genderStats" :key="g.label">
            <div class="flex items-center justify-between text-xs text-gray-600 mb-1">
              <span class="font-medium">{{ g.label }}</span>
              <span>{{ g.count }}件（{{ g.pct }}%）</span>
            </div>
            <div class="h-2.5 rounded-full bg-gray-100 overflow-hidden">
              <div
                class="h-full rounded-full transition-all"
                :class="BAR_COLORS[i % BAR_COLORS.length]"
                :style="{ width: `${g.pct}%` }"
              />
            </div>
          </div>
        </div>
      </div>

      <div class="card p-5 space-y-4">
        <h2 class="font-semibold text-gray-900 flex items-center gap-2">
          <Icon name="heroicons:chart-pie" class="h-5 w-5 text-primary-500" />
          段数別構成
          <span class="text-gray-400 font-normal text-xs ml-1">{{ targetAllCustomers.length }}件</span>
        </h2>
        <div v-if="stageStats.length === 0" class="text-sm text-gray-400 text-center py-6">データがありません</div>
        <div v-else class="space-y-2.5">
          <div v-for="(s, i) in stageStats" :key="s.label">
            <div class="flex items-center justify-between text-xs text-gray-600 mb-1">
              <span class="font-medium">{{ s.label === '未設定' ? s.label : `${s.label}段` }}</span>
              <span>{{ s.count }}件（{{ s.pct }}%）</span>
            </div>
            <div class="h-2.5 rounded-full bg-gray-100 overflow-hidden">
              <div
                class="h-full rounded-full transition-all"
                :class="BAR_COLORS[i % BAR_COLORS.length]"
                :style="{ width: `${s.pct}%` }"
              />
            </div>
          </div>
        </div>
      </div>

      <div class="card p-5 space-y-4">
        <h2 class="font-semibold text-gray-900 flex items-center gap-2">
          <Icon name="heroicons:megaphone" class="h-5 w-5 text-primary-500" />
          紹介元別構成
          <span class="text-gray-400 font-normal text-xs ml-1">{{ targetAllCustomers.length }}件</span>
        </h2>
        <div v-if="referralStats.length === 0" class="text-sm text-gray-400 text-center py-6">データがありません</div>
        <div v-else class="space-y-2.5">
          <div v-for="(r, i) in referralStats" :key="r.label">
            <div class="flex items-center justify-between text-xs text-gray-600 mb-1">
              <span class="font-medium">{{ r.label }}</span>
              <span>{{ r.count }}件（{{ r.pct }}%）</span>
            </div>
            <div class="h-2.5 rounded-full bg-gray-100 overflow-hidden">
              <div
                class="h-full rounded-full transition-all"
                :class="BAR_COLORS[i % BAR_COLORS.length]"
                :style="{ width: `${r.pct}%` }"
              />
            </div>
          </div>
        </div>
      </div>

      <div class="card p-5 space-y-4">
        <h2 class="font-semibold text-gray-900 flex items-center gap-2">
          <Icon name="heroicons:flag" class="h-5 w-5 text-primary-500" />
          状況（ワン）別構成
          <span class="text-gray-400 font-normal text-xs ml-1">{{ targetAllCustomers.length }}件</span>
        </h2>
        <div v-if="status1Stats.length === 0" class="text-sm text-gray-400 text-center py-6">データがありません</div>
        <div v-else class="space-y-2.5">
          <div v-for="(s, i) in status1Stats" :key="s.label">
            <div class="flex items-center justify-between text-xs text-gray-600 mb-1">
              <span class="font-medium">{{ s.label }}</span>
              <span>{{ s.count }}件（{{ s.pct }}%）</span>
            </div>
            <div class="h-2.5 rounded-full bg-gray-100 overflow-hidden">
              <div
                class="h-full rounded-full transition-all"
                :class="BAR_COLORS[i % BAR_COLORS.length]"
                :style="{ width: `${s.pct}%` }"
              />
            </div>
          </div>
        </div>
      </div>

      <div class="card p-5 space-y-4">
        <h2 class="font-semibold text-gray-900 flex items-center gap-2">
          <Icon name="heroicons:flag" class="h-5 w-5 text-primary-500" />
          状況（ツー）別構成
          <span class="text-gray-400 font-normal text-xs ml-1">{{ targetAllCustomers.length }}件</span>
        </h2>
        <div v-if="status2Stats.length === 0" class="text-sm text-gray-400 text-center py-6">データがありません</div>
        <div v-else class="space-y-2.5">
          <div v-for="(s, i) in status2Stats" :key="s.label">
            <div class="flex items-center justify-between text-xs text-gray-600 mb-1">
              <span class="font-medium">{{ s.label }}</span>
              <span>{{ s.count }}件（{{ s.pct }}%）</span>
            </div>
            <div class="h-2.5 rounded-full bg-gray-100 overflow-hidden">
              <div
                class="h-full rounded-full transition-all"
                :class="BAR_COLORS[i % BAR_COLORS.length]"
                :style="{ width: `${s.pct}%` }"
              />
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- ワン→ツー移行率 -->
    <div class="card p-5 space-y-4">
      <h2 class="font-semibold text-gray-900 flex items-center gap-2">
        <Icon name="heroicons:arrow-trending-up" class="h-5 w-5 text-primary-500" />
        ワン→ツー移行率
      </h2>
      <div v-if="conversionStats.base === 0" class="text-sm text-gray-400 text-center py-6">ワンが記録されている顧客がいません</div>
      <template v-else>
        <div class="flex items-end gap-4">
          <p class="text-4xl font-bold text-primary-600">{{ conversionStats.rate }}<span class="text-lg font-normal text-gray-400 ml-0.5">%</span></p>
          <p class="text-xs text-gray-500 pb-1.5">ワン記録 {{ conversionStats.base }}件中 {{ conversionStats.converted }}件がツーへ移行済み（未移行 {{ conversionStats.notConverted }}件）</p>
        </div>
        <div class="h-2.5 rounded-full bg-gray-100 overflow-hidden">
          <div class="h-full rounded-full bg-primary-500 transition-all" :style="{ width: `${conversionStats.rate}%` }" />
        </div>
      </template>
    </div>

    <!-- 売上への移行率（各アプリへの紐づけ状況） -->
    <div class="card p-5 space-y-4">
      <h2 class="font-semibold text-gray-900 flex items-center gap-2">
        <Icon name="heroicons:squares-2x2" class="h-5 w-5 text-primary-500" />
        売上への移行率
        <Icon v-if="linkStatsLoading" name="heroicons:arrow-path" class="h-4 w-4 text-gray-400 animate-spin" />
        <span class="text-gray-400 font-normal text-xs ml-1">いずれかのアプリに案件がある顧客の割合</span>
      </h2>
      <div v-if="linkOverallStats.total === 0" class="text-sm text-gray-400 text-center py-6">データがありません</div>
      <template v-else>
        <div class="flex items-end gap-4">
          <p class="text-4xl font-bold text-primary-600">{{ linkOverallStats.rate }}<span class="text-lg font-normal text-gray-400 ml-0.5">%</span></p>
          <p class="text-xs text-gray-500 pb-1.5">{{ linkOverallStats.total }}件中 {{ linkOverallStats.linked }}件が何らかのアプリに紐づいています</p>
        </div>
        <div v-if="linkByAppStats.length > 0" class="grid sm:grid-cols-2 gap-x-6 gap-y-2.5 pt-2 border-t border-gray-100">
          <div v-for="s in linkByAppStats" :key="s.label">
            <div class="flex items-center justify-between text-xs text-gray-600 mb-1">
              <span class="font-medium">{{ s.label }}</span>
              <span>{{ s.count }}件（{{ s.pct }}%）</span>
            </div>
            <div class="h-2 rounded-full bg-gray-100 overflow-hidden">
              <div class="h-full rounded-full bg-primary-500 transition-all" :style="{ width: `${s.pct}%` }" />
            </div>
          </div>
        </div>
      </template>
    </div>

  </div>
</template>
