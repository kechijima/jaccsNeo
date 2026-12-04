<script setup lang="ts">
import { exportApoToExcel, downloadExcel } from '~/utils/csvCustomer'
import { useCustomerStore } from '~/composables/useCustomerStore'
import { useOperationLog } from '~/composables/useOperationLog'
import { useUsers } from '~/composables/useUsers'
import { useAuthStore } from '~/stores/auth'
import type { Customer } from '~/types/customer'

definePageMeta({ middleware: ['auth'] })

const { fetchMyCustomers } = useCustomerStore()
const { fetchUsers } = useUsers()
const authStore = useAuthStore()

// ── 閲覧範囲はロールによらず常にログインユーザー自身の担当顧客のみ ──────────
// （全件取得だと読み込みが重いため、Firestore側でassignedFpId/assignedFpNameに
// よる絞り込みクエリを使う。顧客一覧全体の取得は行わない）
const customers = ref<Customer[]>([])
customers.value = await fetchMyCustomers(authStore.user?.uid ?? '', authStore.user?.displayName)
const scopeMessage = '自分のアポ状況を分析できます'

const parse = (dateStr?: string) => (dateStr ? new Date(dateStr) : null)

// ── アポ対象顧客（appointment1 or appointment2 を持つ、またはアポ調整中） ────────
const apoCustomers = computed<Customer[]>(() => customers.value.filter(c =>
  c.appointment1?.place ||
  c.appointment2?.place ||
  c.status1 === 'アポ調整中',
))

// ── 自分の全顧客（アポの有無に関わらず、属性分析の母集団） ──────────────────
const scopedAllCustomers = computed<Customer[]>(() => customers.value)

// 担当者名の解決: assignedFpNameには、CSVインポート時にメールアドレスが
// ユーザーと突き合わせできなかった場合の名残で、名前ではなくメールアドレスの
// 文字列がそのまま入っている古いデータが混在している。assignedFpId（UID）が
// 現在のユーザーと一致すればそちらの表示名を優先し、一致しない場合のみ
// assignedFpNameの値（メールアドレスの場合もある）にフォールバックする
const usersByUid = ref(new Map<string, string>())
onMounted(async () => {
  const users = await fetchUsers().catch(() => [])
  usersByUid.value = new Map(users.map(u => [u.uid, u.displayName]))
})
const resolvedFpName = (c: Customer): string =>
  (c.assignedFpId && usersByUid.value.get(c.assignedFpId)) || c.assignedFpName || '担当未設定'

// 分析対象は常に自分のみのため、FP選択は不要（showFpSelectorは常にfalse）
const selectedFp = ref('')
const fpOptions = computed(() =>
  [...new Set(scopedAllCustomers.value.map(resolvedFpName))].sort()
)
const showFpSelector = computed(() => fpOptions.value.length > 1)
const fpSelectOptions = computed(() => fpOptions.value.map(fp => ({ id: fp, label: fp })))

// 分析対象FPが選択されている場合のみ、その担当者の顧客に絞り込む
// （showFpSelectorがtrue、かつ実際に選んだ場合のみ発生する）
const targetAllCustomers = computed<Customer[]>(() =>
  selectedFp.value ? scopedAllCustomers.value.filter(c => resolvedFpName(c) === selectedFp.value) : scopedAllCustomers.value,
)
const targetApoCustomers = computed<Customer[]>(() =>
  selectedFp.value ? apoCustomers.value.filter(c => resolvedFpName(c) === selectedFp.value) : apoCustomers.value,
)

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

// ── 加入済みサービスの内訳（クロスセル分析）。保有している（値が設定されている）
// 顧客数が多い順に表示する。表示名は顧客詳細ページ（customers/[id]/index.vue）の
// サービスラベルと揃える
const SERVICE_LABELS_FOR_ANALYSIS: Record<string, string> = {
  lifeInsurance: '生命保険', fireInsurance: '火災保険', autoInsurance: '自動車保険',
  realEstateRental: '不動産（賃貸）', realEstateSale: '不動産（売買）',
  communication: '通信', travel: '旅行', auto: '自動車', utilities: '光熱費',
  solar: '太陽光', moving: '引越し', furniture: '家具・家電', jobChange: '転職',
  renovation: '住宅リフォーム', carInspection: '車検', legal: '法務関係',
  inheritance: '相続関係', bridal: 'ブライダル', funeral: 'お葬式', grave: 'お墓',
  will: '公正証書遺言', inheritanceMeasures: '相続対策', loanSupport: '融資申請サポート',
  ma: 'M&A', waterServer: 'ウォーターサーバー',
}
const serviceStats = computed(() => {
  const total = targetAllCustomers.value.length
  const counts: Record<string, number> = {}
  for (const c of targetAllCustomers.value) {
    for (const [key, value] of Object.entries(c.services ?? {})) {
      if (!value) continue
      counts[key] = (counts[key] ?? 0) + 1
    }
  }
  return Object.entries(counts)
    .map(([key, count]) => ({
      label: SERVICE_LABELS_FOR_ANALYSIS[key] ?? key,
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

    <!-- 分析対象FP（閲覧範囲内で複数人いる場合のみ表示。件数が多くても検索できるコンボボックス） -->
    <div v-if="showFpSelector" class="flex items-center gap-2">
      <span class="text-xs text-gray-400 shrink-0">分析対象</span>
      <div class="w-64">
        <SearchableSelect
          v-model="selectedFp"
          :items="fpSelectOptions"
          placeholder="自分の担当すべて"
          clear-label="自分の担当すべて"
          search-placeholder="担当者名で検索..."
        />
      </div>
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

    <!-- 加入済みサービスの内訳（クロスセル分析） -->
    <div class="card p-5 space-y-4">
      <h2 class="font-semibold text-gray-900 flex items-center gap-2">
        <Icon name="heroicons:squares-2x2" class="h-5 w-5 text-primary-500" />
        加入済みサービスの内訳
        <span class="text-gray-400 font-normal text-xs ml-1">{{ targetAllCustomers.length }}件中</span>
      </h2>
      <div v-if="serviceStats.length === 0" class="text-sm text-gray-400 text-center py-6">データがありません</div>
      <div v-else class="grid sm:grid-cols-2 gap-x-6 gap-y-2.5">
        <div v-for="s in serviceStats" :key="s.label">
          <div class="flex items-center justify-between text-xs text-gray-600 mb-1">
            <span class="font-medium">{{ s.label }}</span>
            <span>{{ s.count }}件（{{ s.pct }}%）</span>
          </div>
          <div class="h-2 rounded-full bg-gray-100 overflow-hidden">
            <div class="h-full rounded-full bg-primary-500 transition-all" :style="{ width: `${s.pct}%` }" />
          </div>
        </div>
      </div>
    </div>

  </div>
</template>
