<script setup lang="ts">
import { SERVICE_LABELS } from '~/types/service'
import { useCustomerStore } from '~/composables/useCustomerStore'
import { useLifeInsuranceCases } from '~/composables/useLifeInsuranceCases'
import { useServices } from '~/composables/useServices'
import type { ServiceCase } from '~/types/service'
import type { Customer } from '~/types/customer'
import type { LifeInsuranceCase } from '~/types/lifeInsurance'

definePageMeta({ middleware: ['auth'] })

interface ReminderItem {
  id: string
  date: Date
  label: string
  sourceLabel: string
  sourceIcon: string
  sourceColor: string
  subjectName: string
  link: string
}

const { fetchMyCustomers, fetchCustomersByIds } = useCustomerStore()
const { fetchCasesWithReminders: fetchLiCasesWithReminders } = useLifeInsuranceCases()
const { fetchCasesWithReminders: fetchGenericCasesWithReminders } = useServices()
const { user } = useCurrentUser()

const loading = ref(true)
const myCustomers = ref<Customer[]>([])
const liCases = ref<LifeInsuranceCase[]>([])
const genericCases = ref<ServiceCase[]>([])
// 自分の担当以外の顧客（案件の担当者・担当未来設計士・通知対象者として自分が
// 指定されている場合）の名前解決用。全顧客を取得せず、不足分だけをまとめて取得する
const extraCustomerNames = ref(new Map<string, string>())

// パーソナルデータのリマインダーは、自分が担当（assignedFpId・assignedFpName）の
// 顧客のみに絞り込む。以前は全顧客・全案件を取得してからクライアント側で絞り込んで
// いたが、Firestore側で自分の担当顧客だけ・リマインダーが設定された案件だけに
// 絞り込んで取得することで、読み込みを大幅に軽量化する
onMounted(async () => {
  loading.value = true
  try {
    const [myC, li, generic] = await Promise.all([
      fetchMyCustomers(user.value?.uid ?? '', user.value?.displayName),
      fetchLiCasesWithReminders(),
      fetchGenericCasesWithReminders(),
    ])
    myCustomers.value = myC
    liCases.value = li
    genericCases.value = generic

    const myIds = new Set(myC.map(c => c.id))
    const missingIds = [...new Set(generic.map(c => c.customerId).filter(id => !myIds.has(id)))]
    if (missingIds.length > 0) {
      const fetched = await fetchCustomersByIds(missingIds)
      extraCustomerNames.value = new Map(fetched.map(c => [c.id, c.name]))
    }
  } finally {
    loading.value = false
  }
})

const myCustomerIds = computed(() => new Set(myCustomers.value.map(c => c.id)))

// 各アプリ案件のリマインダーは、(1)担当者・担当未来設計士・リマインド対象者に
// 自分が指定されている場合、または(2)案件自体に担当者等が未設定で、かつ自分が
// その顧客の担当FPである場合に表示する
const isMyGenericCase = (c: ServiceCase) => {
  const uid = user.value?.uid
  if (uid && (c.assigneeUid === uid || c.plannerUid === uid || (c.reminderAudienceUids ?? []).includes(uid))) {
    return true
  }
  if (c.assigneeUid || c.plannerUid || (c.reminderAudienceUids ?? []).length > 0) return false
  return myCustomerIds.value.has(c.customerId)
}

// リマインダー日時（"YYYY-MM-DD"／"YYYY-MM-DDTHH:mm"／CSV由来の"YYYY-MM-DD HH:mm"）を統一的にDateへ変換
const parseFlexibleDate = (s?: string): Date | null => {
  if (!s) return null
  const normalized = s.includes('T') ? s : s.replace(' ', 'T')
  const d = new Date(normalized)
  return Number.isNaN(d.getTime()) ? null : d
}

// パーソナルデータ・生命保険・その他各アプリの3種類のリマインダーを1つの一覧に集約する
const reminderItems = computed<ReminderItem[]>(() => {
  const items: ReminderItem[] = []

  for (const c of myCustomers.value) {
    ;(c.reminders ?? []).forEach((r, i) => {
      const date = parseFlexibleDate(r.scheduledAt)
      if (!date) return
      items.push({
        id: `customer-${c.id}-${i}`,
        date,
        label: r.label || '（内容未設定）',
        sourceLabel: '顧客情報',
        sourceIcon: 'heroicons:identification',
        sourceColor: 'bg-blue-50 text-blue-700',
        subjectName: c.name,
        link: `/customers/${c.id}`,
      })
    })
  }

  for (const c of liCases.value) {
    if (!c.customerId || !myCustomerIds.value.has(c.customerId)) continue
    const date = parseFlexibleDate(c.reminderDate)
    if (!date) continue
    items.push({
      id: `li-${c.id}`,
      date,
      label: c.reminder || '（内容未設定）',
      sourceLabel: '生命保険',
      sourceIcon: 'heroicons:shield-check',
      sourceColor: 'bg-sky-50 text-sky-700',
      subjectName: c.name,
      link: `/services/lifeInsurance/${c.id}`,
    })
  }

  const customerNameById = new Map(myCustomers.value.map(c => [c.id, c.name]))
  for (const [id, name] of extraCustomerNames.value) customerNameById.set(id, name)
  for (const c of genericCases.value) {
    if (!isMyGenericCase(c)) continue
    const date = parseFlexibleDate(c.reminderDate)
    if (!date) continue
    items.push({
      id: `service-${c.id}`,
      date,
      label: c.reminderNote || '（内容未設定）',
      sourceLabel: SERVICE_LABELS[c.serviceType] ?? c.serviceType,
      sourceIcon: 'heroicons:squares-2x2',
      sourceColor: 'bg-amber-50 text-amber-700',
      subjectName: customerNameById.get(c.customerId) ?? '（顧客不明）',
      link: `/customers/${c.customerId}/services/${c.serviceType}/${c.id}`,
    })
  }

  return items
})

// ── 検索・絞り込み ────────────────────────────────────────────────────
const searchQuery = ref('')
const onlyUpcoming = ref(true)

const todayStart = () => {
  const d = new Date()
  d.setHours(0, 0, 0, 0)
  return d
}

const filteredItems = computed(() => {
  let list = reminderItems.value
  if (onlyUpcoming.value) {
    const today = todayStart()
    list = list.filter(i => i.date >= today)
  }
  const q = searchQuery.value.trim().toLowerCase()
  if (q) {
    list = list.filter(i =>
      i.label.toLowerCase().includes(q) ||
      i.subjectName.toLowerCase().includes(q) ||
      i.sourceLabel.toLowerCase().includes(q),
    )
  }
  return list.slice().sort((a, b) => a.date.getTime() - b.date.getTime())
})

const isOverdue = (date: Date) => date < todayStart()

const formatDateTime = (d: Date) =>
  d.toLocaleString('ja-JP', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
</script>

<template>
  <div class="p-4 md:p-6 max-w-4xl mx-auto space-y-5">

    <div class="flex items-start justify-between gap-3 flex-wrap">
      <div>
        <h1 class="text-xl md:text-2xl font-bold text-gray-900 flex items-center gap-2">
          <Icon name="heroicons:bell-alert" class="h-6 w-6 text-primary-600" />
          リマインダー
        </h1>
        <p class="mt-1 text-sm text-gray-500">顧客情報・各アプリに登録されたリマインダーをまとめて表示します</p>
      </div>
    </div>

    <!-- 検索・絞り込み -->
    <div class="flex flex-wrap items-center gap-2">
      <div class="relative flex-1 min-w-[220px]">
        <Icon name="heroicons:magnifying-glass" class="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
        <input
          v-model="searchQuery"
          type="text"
          placeholder="内容・対象名・種別で検索..."
          class="input-field pl-9 text-sm"
        />
      </div>
      <label class="flex items-center gap-2 cursor-pointer shrink-0 text-sm text-gray-600 rounded-lg border border-gray-200 bg-white px-3 py-1.5">
        <input v-model="onlyUpcoming" type="checkbox" class="h-4 w-4 rounded text-primary-600" />
        今後のみ表示
      </label>
    </div>

    <!-- 読み込み中 -->
    <div v-if="loading" class="card p-12 text-center">
      <Icon name="heroicons:arrow-path" class="h-8 w-8 text-gray-300 mx-auto mb-2 animate-spin" />
      <p class="text-sm text-gray-400">読み込み中...</p>
    </div>

    <!-- 0件 -->
    <div v-else-if="filteredItems.length === 0" class="card p-12 text-center">
      <Icon name="heroicons:bell-slash" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
      <p class="text-sm text-gray-400">該当するリマインダーはありません</p>
    </div>

    <!-- 一覧 -->
    <div v-else class="card overflow-hidden">
      <div class="divide-y divide-gray-50">
        <NuxtLink
          v-for="item in filteredItems"
          :key="item.id"
          :to="item.link"
          class="flex items-start justify-between gap-3 px-5 py-4 hover:bg-gray-50 transition"
        >
          <div class="flex items-start gap-3 min-w-0">
            <div
              class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full mt-0.5"
              :class="isOverdue(item.date) ? 'bg-red-50 text-red-500' : 'bg-rose-50 text-rose-500'"
            >
              <Icon name="heroicons:bell-alert" class="h-4 w-4" />
            </div>
            <div class="min-w-0">
              <div class="flex items-center gap-2 flex-wrap mb-0.5">
                <span class="badge text-xs" :class="item.sourceColor">
                  <Icon :name="item.sourceIcon" class="h-3 w-3 mr-0.5" />
                  {{ item.sourceLabel }}
                </span>
                <span class="text-xs text-gray-400">{{ item.subjectName }}</span>
              </div>
              <p class="text-sm font-medium text-gray-900 truncate">{{ item.label }}</p>
            </div>
          </div>
          <div class="text-right shrink-0">
            <p class="text-sm font-semibold" :class="isOverdue(item.date) ? 'text-red-500' : 'text-gray-700'">
              {{ formatDateTime(item.date) }}
            </p>
            <p v-if="isOverdue(item.date)" class="text-xs text-red-400 mt-0.5">期限超過</p>
          </div>
        </NuxtLink>
      </div>
    </div>

    <p v-if="!loading" class="text-xs text-gray-400 text-right">{{ filteredItems.length }}件のリマインダー</p>

  </div>
</template>
