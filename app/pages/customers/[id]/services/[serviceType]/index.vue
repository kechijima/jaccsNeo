<script setup lang="ts">
import { SERVICE_LABELS, STATUS_LABELS } from '~/types/service'
import type { ServiceCase, ServiceType } from '~/types/service'
import { LIFE_INSURANCE_FIELD_LABELS } from '~/types/lifeInsurance'
import { useCustomerStore } from '~/composables/useCustomerStore'
import { useServices } from '~/composables/useServices'
import { useLifeInsuranceCases } from '~/composables/useLifeInsuranceCases'
import { useAppDefs } from '~/composables/useAppDefs'
import { useUsers } from '~/composables/useUsers'

definePageMeta({ middleware: ['auth'] })

const route = useRoute()
const customerId = computed(() => route.params.id as string)
const serviceType = computed(() => route.params.serviceType as string)
const { canEditCustomer } = usePermission()

// アプリ管理（フォームビルダー）でこのserviceTypeに連携されたAppDefがあれば、
// その表示名を優先する（アプリ管理はデータ保存先の連携設定だが、表示名を
// 変更したい場合はそちらの設定を優先的に反映する）。連携が無い場合は
// SERVICE_LABELSの固定名にフォールバックする
const { appDefs, fetchAll: fetchAppDefs } = useAppDefs()
await fetchAppDefs()
const appDef = computed(() => appDefs.value.find(a => a.sourceServiceType === serviceType.value))
const serviceLabel = computed(() =>
  appDef.value?.name
  ?? SERVICE_LABELS[serviceType.value]
  ?? serviceType.value,
)
const isLifeInsurance = computed(() => serviceType.value === 'lifeInsurance')

// 会社名・成約日・金額・備考といった固定項目を使わないアプリ（アプリ管理で
// 作成したカスタムアプリ）では、一覧カードにステータス以外の情報が何も
// 表示されず、入力した内容が分からなかった。入力済みのカスタム項目から
// 単純なテキストとして表示できる種別だけを、ラベル付きで数件サマリ表示する
// （ファイル添付・関連レコード一覧・ルックアップ等、単純な文字列で表せない
// 項目は対象外）
const SUMMARY_FIELD_TYPES = ['text', 'textarea', 'date', 'time', 'datetime', 'radio', 'dropdown', 'checkbox', 'multi_select', 'yes_no', 'number']
const customFieldSummary = (c: ServiceCase) => {
  if (!appDef.value || !c.customFields) return []
  return appDef.value.fields
    .filter(f => SUMMARY_FIELD_TYPES.includes(f.type) && c.customFields![f.id] !== undefined && c.customFields![f.id] !== '')
    .map((f) => {
      const raw = c.customFields![f.id]
      return { label: f.label, value: Array.isArray(raw) ? raw.join('、') : raw }
    })
    .filter(e => e.value)
}

const { getById, ensureLoaded } = useCustomerStore()
await ensureLoaded()
const customer = getById(customerId)
const customerName = computed(() => customer.value?.name ?? '')
// EM2以上が「自分の配下グループの顧客」を編集できる判定に、担当FPの所属グループが
// 必要なため、担当FP（assignedFpId）のユーザー情報からgroupIdを解決する
const { fetchUser } = useUsers()
const assignedFp = customer.value?.assignedFpId ? await fetchUser(customer.value.assignedFpId) : null
const canEdit = computed(() =>
  customer.value ? canEditCustomer(customer.value.assignedFpId ?? '', assignedFp?.groupId) : false,
)

// ── 生命保険：Firestore連動の専用案件データ ──────────────────────────
const { getByCustomerId, fetchAll: fetchLiCases, loading: liLoading } = useLifeInsuranceCases()
if (isLifeInsurance.value) await fetchLiCases()
const liCases = getByCustomerId(customerId)

// ── その他アプリ：customers/{id}/services/{type}/cases の実データ ──────
const { fetchCases } = useServices()
const genericLoading = ref(false)
const rawCases = ref<ServiceCase[]>([])
if (!isLifeInsurance.value) {
  genericLoading.value = true
  rawCases.value = await fetchCases(customerId.value, serviceType.value as ServiceType)
  genericLoading.value = false
}

const sortBy = ref<'updated' | 'reminder'>('updated')

const toDate = (val: any): Date | null => {
  if (!val) return null
  const d = val?.toDate?.() ?? (val instanceof Date ? val : new Date(val))
  return Number.isNaN(d.getTime?.() ?? NaN) ? null : d
}

const cases = computed(() => {
  if (sortBy.value !== 'reminder') return rawCases.value
  return rawCases.value.slice().sort((a, b) => {
    const da = toDate(a.reminderDate)
    const db = toDate(b.reminderDate)
    if (da && db) return da.getTime() - db.getTime()
    if (da) return -1
    if (db) return 1
    return 0
  })
})

const statusClass = (status: string) => {
  if (/未成約|不成立|見送/.test(status)) return 'bg-red-100 text-red-600'
  if (/成約|○|済/.test(status))          return 'bg-green-100 text-green-700'
  if (/検討/.test(status))                return 'bg-amber-100 text-amber-700'
  if (/相談|確認/.test(status))           return 'bg-sky-100 text-sky-700'
  return 'bg-gray-100 text-gray-600'
}

// 生命保険案件の主要フィールドを表示用に整形
const liFieldEntries = (c: any, keys: (keyof typeof LIFE_INSURANCE_FIELD_LABELS)[]) =>
  keys
    .filter(k => c[k])
    .map(k => ({ label: LIFE_INSURANCE_FIELD_LABELS[k], value: c[k] }))

// 契約・プランニングの枠に表示する項目
const CONTRACT_PLANNING_KEYS: (keyof typeof LIFE_INSURANCE_FIELD_LABELS)[] = ['designRequest', 'monthlyBudget', 'bonus', 'savings']
// 進行状況の枠に表示する項目（担当者以外編集禁止）
const PROGRESS_RESTRICTED_KEYS: (keyof typeof LIFE_INSURANCE_FIELD_LABELS)[] = ['contractContent', 'planningContent', 'planningPurpose']
</script>

<template>
  <div class="p-4 md:p-6 max-w-4xl mx-auto space-y-5">

    <!-- パンくず -->
    <div class="flex items-center gap-2 text-sm text-gray-400 flex-wrap">
      <NuxtLink to="/personal-data">顧客情報</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <NuxtLink :to="`/customers/${customerId}`">{{ customerName }}</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <NuxtLink :to="`/customers/${customerId}/services`">アプリ連携</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <span class="text-gray-600">{{ serviceLabel }}</span>
    </div>

    <!-- ヘッダー -->
    <div class="flex items-start justify-between gap-3">
      <div>
        <h1 class="text-xl font-bold text-gray-900">{{ serviceLabel }}</h1>
        <p class="text-sm text-gray-500 mt-0.5">
          {{ customerName }} さん — {{ isLifeInsurance ? liCases.length : cases.length }}件の案件
        </p>
      </div>
      <div class="flex items-center gap-2 shrink-0">
        <select v-if="!isLifeInsurance && cases.length > 1" v-model="sortBy" class="input-field text-sm py-1.5 w-auto">
          <option value="updated">更新日順</option>
          <option value="reminder">リマインダー順</option>
        </select>
        <NuxtLink
          v-if="canEdit"
          :to="`/customers/${customerId}/services/${serviceType}/new`"
          class="btn-primary text-sm flex items-center gap-1.5"
        >
          <Icon name="heroicons:plus" class="h-4 w-4" />
          案件を追加
        </NuxtLink>
      </div>
    </div>

    <!-- ===== 生命保険：Firestore連動の詳細案件表示 ===== -->
    <template v-if="isLifeInsurance">
      <div v-if="liLoading" class="card p-10 text-center">
        <Icon name="heroicons:arrow-path" class="h-8 w-8 text-gray-300 mx-auto mb-2 animate-spin" />
        <p class="text-sm text-gray-400">読み込み中...</p>
      </div>
      <div v-else-if="liCases.length === 0" class="card p-10 text-center">
        <Icon name="heroicons:shield-check" class="h-10 w-10 text-gray-300 mx-auto mb-2" />
        <p class="text-sm text-gray-400">生命保険アプリと連携した案件がありません</p>
      </div>

      <div v-else class="space-y-4">
        <div v-for="c in liCases" :key="c.id" class="card p-5 space-y-4">
          <!-- ヘッダー行 -->
          <div class="flex items-start justify-between gap-3 flex-wrap">
            <div class="flex items-center gap-2 flex-wrap">
              <span v-if="c.progressStatus" class="badge text-xs" :class="statusClass(c.progressStatus)">{{ c.progressStatus }}</span>
              <span v-if="c.newOrSwitch" class="badge text-xs bg-indigo-50 text-indigo-600">{{ c.newOrSwitch }}</span>
              <span class="text-xs text-gray-400">レコード#{{ c.recordNumber }}</span>
            </div>
            <div class="flex items-start gap-3 shrink-0">
              <div class="text-right text-xs text-gray-400">
                <p v-if="c.assignedFpName">担当: {{ c.assignedFpName }}</p>
                <p v-if="c.faceToFaceStaffName">面前担当: {{ c.faceToFaceStaffName }}</p>
              </div>
              <NuxtLink
                :to="`/services/${serviceType}/${c.id}/edit`"
                class="text-xs text-primary-600 hover:underline flex items-center gap-0.5 shrink-0"
              >
                <Icon name="heroicons:pencil" class="h-3.5 w-3.5" />
                編集
              </NuxtLink>
            </div>
          </div>

          <!-- 契約・プランニング -->
          <div
            v-if="liFieldEntries(c, CONTRACT_PLANNING_KEYS).length > 0 || c.policyCopies?.length"
            class="space-y-3"
          >
            <h3 class="text-sm font-semibold text-gray-700 flex items-center gap-1.5">
              <Icon name="heroicons:document-text" class="h-4 w-4 text-primary-600" />
              契約・プランニング
            </h3>
            <dl class="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
              <div v-for="f in liFieldEntries(c, CONTRACT_PLANNING_KEYS)" :key="f.label">
                <dt class="text-gray-500 text-xs">{{ f.label }}</dt>
                <dd class="font-medium text-gray-900 whitespace-pre-line mt-0.5">{{ f.value }}</dd>
              </div>
            </dl>
            <div v-if="c.policyCopies?.length">
              <dt class="text-gray-500 text-xs mb-2">保険証券コピー</dt>
              <dd class="flex flex-wrap gap-2">
                <a
                  v-for="(f, i) in c.policyCopies"
                  :key="i"
                  :href="f.url"
                  target="_blank"
                  rel="noopener"
                  class="inline-flex items-center gap-1.5 rounded-lg bg-gray-100 hover:bg-gray-200 px-3 py-1.5 text-xs text-gray-600 hover:text-primary-700 transition"
                >
                  <Icon name="heroicons:document" class="h-3.5 w-3.5" />
                  {{ f.name }}
                </a>
              </dd>
            </div>
          </div>

          <!-- アポ・活動状況 -->
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-4 text-sm border-t border-gray-100 pt-4">
            <div v-if="c.desiredApptDates?.length">
              <dt class="text-gray-500 text-xs">アポ希望日</dt>
              <dd class="font-medium text-gray-900 mt-0.5 space-y-0.5">
                <p v-for="(d, i) in c.desiredApptDates" :key="i" class="text-xs">{{ d }}</p>
              </dd>
            </div>
            <div v-if="c.availableWeekdays?.length">
              <dt class="text-gray-500 text-xs">アポ可能曜日</dt>
              <dd class="font-medium text-gray-900 mt-0.5 text-xs">{{ c.availableWeekdays.join('・') }}</dd>
            </div>
            <div v-if="c.residenceTypes?.length">
              <dt class="text-gray-500 text-xs">住居</dt>
              <dd class="font-medium text-gray-900 mt-0.5 text-xs">{{ c.residenceTypes.join('・') }}</dd>
            </div>
            <div v-if="c.metParents">
              <dt class="text-gray-500 text-xs">親などに会ったか</dt>
              <dd class="font-medium text-gray-900 mt-0.5 text-xs">{{ c.metParents }}</dd>
            </div>
            <div v-if="c.tel">
              <dt class="text-gray-500 text-xs">TEL</dt>
              <dd class="font-medium text-gray-900 mt-0.5 text-xs">{{ c.tel }}</dd>
            </div>
          </div>

          <!-- 進行状況 -->
          <div class="border-t border-gray-100 pt-4 space-y-3">
            <h3 class="text-sm font-semibold text-gray-700 flex items-center gap-1.5">
              <Icon name="heroicons:shield-check" class="h-4 w-4 text-primary-600" />
              進行状況
            </h3>
            <dl class="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
              <div v-if="c.meetingDate">
                <dt class="text-gray-500 text-xs">面前日</dt>
                <dd class="font-medium text-gray-900 mt-0.5 text-xs">{{ c.meetingDate }}{{ c.scheduledTime ? ` ${c.scheduledTime}` : '' }}</dd>
              </div>
              <div v-if="c.reminder || c.reminderDate">
                <dt class="text-gray-500 text-xs">リマインダー</dt>
                <dd class="font-medium text-gray-900 mt-0.5 text-xs">
                  {{ c.reminder }}
                  <span v-if="c.reminderDate" class="text-rose-600">（{{ c.reminderDate.replace(/-/g, '/') }}）</span>
                </dd>
              </div>
            </dl>

            <template v-if="liFieldEntries(c, PROGRESS_RESTRICTED_KEYS).length > 0">
              <p class="text-xs font-bold text-red-600">担当者以外編集禁止</p>
              <dl class="space-y-3 text-sm">
                <div v-for="f in liFieldEntries(c, PROGRESS_RESTRICTED_KEYS)" :key="f.label">
                  <dt class="text-gray-500 text-xs">{{ f.label }}</dt>
                  <dd class="font-medium text-gray-900 whitespace-pre-line mt-0.5">{{ f.value }}</dd>
                </div>
              </dl>
            </template>
          </div>

          <!-- ワン/ツー/フォロー -->
          <div v-if="c.oneStatus || c.twoStatus || c.followStatus" class="border-t border-gray-100 pt-4 space-y-2 text-sm">
            <div v-if="c.oneStatus">
              <dt class="text-gray-500 text-xs">ワン（状況）</dt>
              <dd class="text-gray-800 text-xs whitespace-pre-line mt-0.5">{{ c.oneStatus }}</dd>
            </div>
            <div v-if="c.twoStatus">
              <dt class="text-gray-500 text-xs">ツー（状況）</dt>
              <dd class="text-gray-800 text-xs whitespace-pre-line mt-0.5">{{ c.twoStatus }}</dd>
            </div>
            <div v-if="c.followStatus">
              <dt class="text-gray-500 text-xs">フォロー（状況）</dt>
              <dd class="text-gray-800 text-xs whitespace-pre-line mt-0.5">{{ c.followStatus }}</dd>
            </div>
          </div>
        </div>
      </div>
    </template>

    <!-- ===== その他アプリ：Firestore連動の案件一覧 ===== -->
    <template v-else>
      <div v-if="genericLoading" class="card p-10 text-center">
        <Icon name="heroicons:arrow-path" class="h-8 w-8 text-gray-300 mx-auto mb-2 animate-spin" />
        <p class="text-sm text-gray-400">読み込み中...</p>
      </div>

      <div v-else-if="cases.length === 0" class="card p-10 text-center">
        <Icon name="heroicons:document-text" class="h-10 w-10 text-gray-300 mx-auto mb-2" />
        <p class="text-sm text-gray-400">案件がまだありません</p>
        <NuxtLink
          v-if="canEdit"
          :to="`/customers/${customerId}/services/${serviceType}/new`"
          class="mt-3 inline-block btn-primary text-sm"
        >
          最初の案件を作成
        </NuxtLink>
      </div>

      <div v-else class="space-y-3">
        <NuxtLink
          v-for="c in cases"
          :key="c.id"
          :to="`/customers/${customerId}/services/${serviceType}/${c.id}`"
          class="card p-5 block hover:shadow-md transition"
        >
          <div class="flex items-start justify-between gap-3">
            <div class="space-y-2 min-w-0">
              <div class="flex items-center gap-2">
                <span class="badge text-xs" :class="statusClass(STATUS_LABELS[c.status] ?? c.status)">{{ STATUS_LABELS[c.status] ?? c.status }}</span>
                <span v-if="c.company" class="text-sm font-medium text-gray-900">{{ c.company }}</span>
              </div>
              <div class="text-sm text-gray-600 space-y-0.5">
                <p v-if="c.contractDate">成約日: {{ c.contractDate }}</p>
                <p v-if="c.amount">金額: {{ c.amount }}</p>
                <p v-if="c.notes" class="text-gray-400 text-xs line-clamp-1">{{ c.notes }}</p>
              </div>
              <!-- アプリ管理で作成したカスタム項目のサマリ（会社名・金額等の固定項目を
                   使わないアプリでも、入力内容の概要が一覧で分かるようにする） -->
              <dl v-if="customFieldSummary(c).length" class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
                <div v-for="f in customFieldSummary(c).slice(0, 3)" :key="f.label" class="flex items-baseline gap-1 max-w-full">
                  <dt class="text-gray-400 shrink-0">{{ f.label }}:</dt>
                  <dd class="text-gray-700 truncate">{{ f.value }}</dd>
                </div>
              </dl>
            </div>
            <div class="text-right shrink-0 space-y-1">
              <span v-if="c.reminderDate" class="badge text-xs bg-rose-50 text-rose-600 flex items-center gap-1 w-fit ml-auto">
                <Icon name="heroicons:bell-alert" class="h-3 w-3" />
                {{ c.reminderDate.replace(/-/g, '/') }}
              </span>
            </div>
          </div>
        </NuxtLink>
      </div>
    </template>

  </div>
</template>
