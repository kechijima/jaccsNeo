<script setup lang="ts">
import { useKumiaiTransfers } from '~/composables/useKumiaiTransfers'
import { useGroups } from '~/composables/useGroups'
import { useUsers } from '~/composables/useUsers'
import { KUMIAI_TRANSFER_TYPE_LABELS } from '~/types/tools'
import type { KumiaiTransferRecord, KumiaiTransferForm, KumiaiTransferType, KumiaiTransferProgress } from '~/types/tools'

definePageMeta({ middleware: ['auth'] })

const { fetchAll, create, update, remove } = useKumiaiTransfers()
const { fetchGroups } = useGroups()
const { fetchUsers } = useUsers()
const { isSystemAdmin, isEm2OrAbove } = usePermission()
const { user: currentUser } = useCurrentUser()
const canManage = computed(() => isSystemAdmin.value || isEm2OrAbove.value)

const loading = ref(true)
const loadError = ref('')
const records = ref<KumiaiTransferRecord[]>([])
const groupOptions = ref<string[]>([])
const memberNameSuggestions = ref<string[]>([])

const load = async () => {
  loading.value = true
  loadError.value = ''
  try {
    const [r, groups, users] = await Promise.all([fetchAll(), fetchGroups(), fetchUsers()])
    records.value = r
    groupOptions.value = groups.map(g => g.name)
    memberNameSuggestions.value = users.filter(u => !u.isWithdrawn).map(u => u.displayName)
  } catch (e: any) {
    loadError.value = e.message ?? '組合所属変更の取得に失敗しました'
  } finally {
    loading.value = false
  }
}
onMounted(load)

// 組合名の候補は、過去に入力された組合名から集める（正式な組合マスタに縛られず、
// 準備室・旧組合名等も自由に入力できるようにするため）
const kumiaiNameSuggestions = computed(() =>
  [...new Set(records.value.map(r => r.kumiaiName).filter(Boolean))],
)

// ── 絞り込み ──────────────────────────────────────────────────────────
const filterType = ref<KumiaiTransferType | ''>('')
const searchQuery = ref('')
const filteredRecords = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return records.value.filter((r) => {
    if (filterType.value && r.requestType !== filterType.value) return false
    if (q && !r.kumiaiName.toLowerCase().includes(q) && !r.memberName.toLowerCase().includes(q)) return false
    return true
  })
})

const fmt = (ts: any) =>
  ts?.toDate?.().toLocaleDateString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) ?? ''

// 適用年月はinput type="month"のYYYY-MM形式で保持し、一覧表示は「YYYY年M月」にする
const formatApplyMonth = (raw?: string) => {
  if (!raw) return ''
  const m = /^(\d{4})-(\d{2})$/.exec(raw)
  if (!m) return raw
  return `${m[1]}年${Number(m[2])}月`
}

// N日後の日付（YYYY-MM-DD）を求める
const addDays = (base: string, days: number): string => {
  const d = base ? new Date(`${base}T00:00:00`) : new Date()
  d.setDate(d.getDate() + days)
  return d.toISOString().slice(0, 10)
}

// ── フォーム ──────────────────────────────────────────────────────────
const showForm = ref(false)
const editingId = ref('')
const submitting = ref(false)
const formError = ref('')

const emptyForm = (): KumiaiTransferForm => ({
  requestType: 'new',
  kumiaiName: '',
  memberName: '',
  kana: '',
  age: undefined,
  applyMonth: '',
  priorOccupation: '',
  groupNames: [],
  mainDirector: '',
  subDirector: '',
  referrer: '',
  newPlan: '',
  launchDate: '',
  day100Date: '',
  jaccsRegistered: '未済',
  selfIntroPosted: '未済',
  profileEdited: '未済',
  invoiceRegistered: '無',
  invoiceNumber: '',
  billingAddress: '',
  currentPlan: '',
  planChangeEmail: '',
  priorMainDirector: '',
  newMainDirector: '',
  priorSubDirector: '',
  newSubDirector: '',
  day50Date: '',
  priorKumiaiName: '',
  newKumiaiName: '',
  priorGroupName: '',
  newGroupName: '',
  note: '',
})

const form = reactive<KumiaiTransferForm>(emptyForm())

const resetForm = () => Object.assign(form, emptyForm())

const startCreate = () => {
  editingId.value = ''
  resetForm()
  formError.value = ''
  showForm.value = true
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

const startEdit = (r: KumiaiTransferRecord) => {
  editingId.value = r.id
  Object.assign(form, emptyForm(), {
    requestType: r.requestType,
    kumiaiName: r.kumiaiName,
    memberName: r.memberName,
    kana: r.kana ?? '',
    age: r.age,
    applyMonth: r.applyMonth ?? '',
    priorOccupation: r.priorOccupation ?? '',
    groupNames: [...r.groupNames],
    mainDirector: r.mainDirector ?? '',
    subDirector: r.subDirector ?? '',
    referrer: r.referrer ?? '',
    newPlan: r.newPlan ?? '',
    launchDate: r.launchDate ?? '',
    day100Date: r.day100Date ?? '',
    jaccsRegistered: r.jaccsRegistered ?? '未済',
    selfIntroPosted: r.selfIntroPosted ?? '未済',
    profileEdited: r.profileEdited ?? '未済',
    invoiceRegistered: r.invoiceRegistered ?? '無',
    invoiceNumber: r.invoiceNumber ?? '',
    billingAddress: r.billingAddress ?? '',
    currentPlan: r.currentPlan ?? '',
    planChangeEmail: r.planChangeEmail ?? '',
    priorMainDirector: r.priorMainDirector ?? '',
    newMainDirector: r.newMainDirector ?? '',
    priorSubDirector: r.priorSubDirector ?? '',
    newSubDirector: r.newSubDirector ?? '',
    day50Date: r.day50Date ?? '',
    priorKumiaiName: r.priorKumiaiName ?? '',
    newKumiaiName: r.newKumiaiName ?? '',
    priorGroupName: r.priorGroupName ?? '',
    newGroupName: r.newGroupName ?? '',
    note: r.note ?? '',
  })
  formError.value = ''
  showForm.value = true
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

const cancelForm = () => {
  showForm.value = false
  editingId.value = ''
  resetForm()
}

const toggleGroupName = (name: string) => {
  form.groupNames = form.groupNames.includes(name)
    ? form.groupNames.filter(n => n !== name)
    : [...form.groupNames, name]
}

// 立上げ日を入力したら、100日後の日付が空であれば自動入力する（手動修正も可能）
watch(() => form.launchDate, (val) => {
  if (val && !form.day100Date) form.day100Date = addDays(val, 100)
})
// ディレクター変更セクションを開いたタイミングで、50日後の日付が空なら今日基準で自動入力する
watch(() => form.requestType, (val) => {
  if (val === 'director_change' && !form.day50Date) form.day50Date = addDays('', 50)
})

const isValid = computed(() =>
  !!form.kumiaiName.trim() && !!form.memberName.trim() && !!form.kana?.trim() &&
  !!form.age && !!form.applyMonth && form.groupNames.length > 0,
)

const handleSubmit = async () => {
  if (!isValid.value || submitting.value) return
  submitting.value = true
  formError.value = ''
  try {
    if (editingId.value) {
      await update(editingId.value, { ...form })
    } else {
      await create({ ...form })
    }
    showForm.value = false
    editingId.value = ''
    resetForm()
    await load()
  } catch (e: any) {
    formError.value = e.message ?? '保存に失敗しました'
  } finally {
    submitting.value = false
  }
}

const handleDelete = async (id: string) => {
  if (!confirm('このレコードを削除しますか？')) return
  await remove(id)
  records.value = records.value.filter(r => r.id !== id)
}

const typeBadgeClass = (t: KumiaiTransferType) => ({
  new:              'bg-green-100 text-green-700',
  plan_change:      'bg-blue-100 text-blue-700',
  director_change:  'bg-purple-100 text-purple-700',
  kumiai_change:    'bg-amber-100 text-amber-700',
  invoice_register: 'bg-cyan-100 text-cyan-700',
  withdraw:         'bg-red-100 text-red-700',
  group_change:     'bg-indigo-100 text-indigo-700',
}[t])

const PROGRESS_OPTIONS: KumiaiTransferProgress[] = ['未済', '済']
</script>

<template>
  <div class="p-4 md:p-6 max-w-4xl mx-auto space-y-5">

    <div class="flex items-center gap-2 text-sm text-gray-400">
      <NuxtLink to="/tools">業務ツールアプリ</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <span class="text-gray-600">組合所属変更</span>
    </div>

    <div class="flex items-start justify-between gap-3 flex-wrap">
      <h1 class="text-xl font-bold text-gray-900">組合所属変更</h1>
      <div class="flex items-center gap-2 shrink-0">
        <NuxtLink v-if="isSystemAdmin" to="/tools/kumiai-transfers/import" class="btn-secondary text-sm flex items-center gap-1.5">
          <Icon name="heroicons:arrow-up-tray" class="h-4 w-4" />
          CSVインポート
        </NuxtLink>
        <button type="button" class="btn-primary text-sm" @click="startCreate">
          <Icon name="heroicons:plus" class="h-4 w-4" />
          新規登録
        </button>
      </div>
    </div>

    <!-- 登録・編集フォーム -->
    <div v-if="showForm" class="card p-5 space-y-5">
      <div class="flex items-center justify-between">
        <h2 class="font-semibold text-gray-900">{{ editingId ? '編集' : '新規登録' }}</h2>
        <button class="text-gray-400 hover:text-gray-600" @click="cancelForm"><Icon name="heroicons:x-mark" class="h-5 w-5" /></button>
      </div>

      <p v-if="formError" class="text-sm text-red-600 bg-red-50 rounded-lg px-3 py-2">{{ formError }}</p>

      <!-- 依頼内容 -->
      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1.5">依頼内容 <span class="text-red-500">*</span></label>
        <div class="flex flex-wrap gap-2">
          <label
            v-for="(label, key) in KUMIAI_TRANSFER_TYPE_LABELS" :key="key"
            class="flex items-center gap-1.5 cursor-pointer rounded-lg border px-3 py-1.5 text-sm transition"
            :class="form.requestType === key ? 'border-primary-400 bg-primary-50 text-primary-700' : 'border-gray-200 text-gray-600 hover:border-gray-300'"
          >
            <input v-model="form.requestType" type="radio" :value="key" class="hidden" />
            {{ label }}
          </label>
        </div>
      </div>

      <!-- 共通項目 -->
      <div class="grid sm:grid-cols-2 gap-4">
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">組合名 <span class="text-red-500">*</span></label>
          <ComboBox v-model="form.kumiaiName" :items="kumiaiNameSuggestions" placeholder="例: りらくす組合" />
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">組合員名 <span class="text-red-500">*</span></label>
          <ComboBox v-model="form.memberName" :items="memberNameSuggestions" placeholder="例: 山田 一郎" />
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">ふりがな <span class="text-red-500">*</span></label>
          <input v-model="form.kana" type="text" class="input-field" placeholder="やまだ いちろう" />
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">年齢 <span class="text-red-500">*</span></label>
          <input v-model.number="form.age" type="number" min="0" class="input-field" />
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">適用年月 <span class="text-red-500">*</span></label>
          <input v-model="form.applyMonth" type="month" class="input-field" />
        </div>
      </div>

      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1.5">所属グループ <span class="text-red-500">*</span></label>
        <div class="flex flex-wrap gap-3">
          <label v-for="g in groupOptions" :key="g" class="flex items-center gap-1.5 cursor-pointer text-sm text-gray-700">
            <input
              type="checkbox"
              class="h-4 w-4 rounded text-primary-600"
              :checked="form.groupNames.includes(g)"
              @change="toggleGroupName(g)"
            />
            {{ g }}
          </label>
        </div>
      </div>

      <!-- 新規組合員 -->
      <template v-if="form.requestType === 'new'">
        <div class="border-t border-gray-100 pt-4 space-y-4">
          <p class="text-xs font-semibold text-gray-400 uppercase tracking-wider">新規組合員</p>
          <div class="grid sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">メインディレクター</label>
              <ComboBox v-model="form.mainDirector" :items="memberNameSuggestions" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">サブディレクター</label>
              <ComboBox v-model="form.subDirector" :items="memberNameSuggestions" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">紹介者</label>
              <ComboBox v-model="form.referrer" :items="memberNameSuggestions" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">適用プラン</label>
              <input v-model="form.newPlan" type="text" class="input-field" placeholder="例: Sプラン" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">サラリーの職業（新規登録時）</label>
              <input v-model="form.priorOccupation" type="text" class="input-field" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">立上げ日</label>
              <input v-model="form.launchDate" type="date" class="input-field" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">100日後の日付</label>
              <input v-model="form.day100Date" type="date" class="input-field" />
            </div>
          </div>
          <div class="grid sm:grid-cols-3 gap-4">
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">JACCS登録</label>
              <select v-model="form.jaccsRegistered" class="input-field">
                <option v-for="p in PROGRESS_OPTIONS" :key="p" :value="p">{{ p }}</option>
              </select>
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">自己紹介投稿</label>
              <select v-model="form.selfIntroPosted" class="input-field">
                <option v-for="p in PROGRESS_OPTIONS" :key="p" :value="p">{{ p }}</option>
              </select>
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">プロフィール編集</label>
              <select v-model="form.profileEdited" class="input-field">
                <option v-for="p in PROGRESS_OPTIONS" :key="p" :value="p">{{ p }}</option>
              </select>
            </div>
          </div>
        </div>
      </template>

      <!-- インボイス・請求書（新規・インボイス登録で共通） -->
      <template v-if="form.requestType === 'new' || form.requestType === 'invoice_register'">
        <div class="border-t border-gray-100 pt-4 space-y-4">
          <p class="text-xs font-semibold text-gray-400 uppercase tracking-wider">インボイスおよび請求書関連</p>
          <div class="grid sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">インボイスの登録</label>
              <select v-model="form.invoiceRegistered" class="input-field">
                <option value="無">無</option>
                <option value="有">有</option>
              </select>
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">インボイス番号</label>
              <input v-model="form.invoiceNumber" type="text" class="input-field" placeholder="T0000000000000" />
            </div>
            <div class="sm:col-span-2">
              <label class="block text-sm font-medium text-gray-700 mb-1.5">請求書反映用の住所（郵便番号を含む）</label>
              <textarea v-model="form.billingAddress" rows="2" class="input-field" />
            </div>
          </div>
        </div>
      </template>

      <!-- プラン変更 -->
      <template v-if="form.requestType === 'plan_change'">
        <div class="border-t border-gray-100 pt-4 space-y-4">
          <p class="text-xs font-semibold text-gray-400 uppercase tracking-wider">プラン変更</p>
          <div class="grid sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">現在プラン</label>
              <input v-model="form.currentPlan" type="text" class="input-field" placeholder="例: Sプラン" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">適用プラン（変更後）</label>
              <input v-model="form.newPlan" type="text" class="input-field" placeholder="例: Bプラン" />
            </div>
            <div class="sm:col-span-2">
              <label class="block text-sm font-medium text-gray-700 mb-1.5">メールアドレス（SプランからBプランに変更する方のみ）</label>
              <input v-model="form.planChangeEmail" type="email" class="input-field" />
            </div>
          </div>
        </div>
      </template>

      <!-- ディレクター変更 -->
      <template v-if="form.requestType === 'director_change'">
        <div class="border-t border-gray-100 pt-4 space-y-4">
          <p class="text-xs font-semibold text-gray-400 uppercase tracking-wider">ディレクター変更</p>
          <div class="grid sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">変更前メインディレクター</label>
              <ComboBox v-model="form.priorMainDirector" :items="memberNameSuggestions" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">変更後メインディレクター</label>
              <ComboBox v-model="form.newMainDirector" :items="memberNameSuggestions" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">変更前サブディレクター</label>
              <ComboBox v-model="form.priorSubDirector" :items="memberNameSuggestions" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">変更後サブディレクター</label>
              <ComboBox v-model="form.newSubDirector" :items="memberNameSuggestions" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">50日後の日付</label>
              <input v-model="form.day50Date" type="date" class="input-field" />
            </div>
          </div>
        </div>
      </template>

      <!-- 組合変更 -->
      <template v-if="form.requestType === 'kumiai_change'">
        <div class="border-t border-gray-100 pt-4 space-y-4">
          <p class="text-xs font-semibold text-gray-400 uppercase tracking-wider">組合変更</p>
          <div class="grid sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">変更前組合名</label>
              <ComboBox v-model="form.priorKumiaiName" :items="kumiaiNameSuggestions" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">変更後組合名</label>
              <ComboBox v-model="form.newKumiaiName" :items="kumiaiNameSuggestions" />
            </div>
          </div>
        </div>
      </template>

      <!-- グループ変更 -->
      <template v-if="form.requestType === 'group_change'">
        <div class="border-t border-gray-100 pt-4 space-y-4">
          <p class="text-xs font-semibold text-gray-400 uppercase tracking-wider">グループ変更</p>
          <div class="grid sm:grid-cols-2 gap-4">
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">変更前グループ名</label>
              <ComboBox v-model="form.priorGroupName" :items="groupOptions" />
            </div>
            <div>
              <label class="block text-sm font-medium text-gray-700 mb-1.5">変更後グループ名</label>
              <ComboBox v-model="form.newGroupName" :items="groupOptions" />
            </div>
          </div>
        </div>
      </template>

      <!-- 脱退 -->
      <div v-if="form.requestType === 'withdraw'" class="rounded-lg bg-red-50 border border-red-200 p-3 flex items-start gap-2">
        <Icon name="heroicons:exclamation-triangle" class="h-4 w-4 text-red-500 shrink-0 mt-0.5" />
        <p class="text-xs text-red-700">脱退の記録として登録します。実際のアカウントの脱退処理は別途「申請」から行ってください。</p>
      </div>

      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1.5">備考（任意）</label>
        <textarea v-model="form.note" rows="2" class="input-field" />
      </div>

      <div class="flex justify-end gap-2 pt-2">
        <button type="button" class="btn-secondary text-sm" @click="cancelForm">キャンセル</button>
        <button type="button" class="btn-primary text-sm" :disabled="!isValid || submitting" @click="handleSubmit">
          <Icon v-if="submitting" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1" />
          {{ submitting ? '保存中...' : (editingId ? '更新する' : '登録する') }}
        </button>
      </div>
    </div>

    <!-- 絞り込み -->
    <div class="flex items-center gap-2 flex-wrap">
      <div class="relative flex-1 min-w-[180px]">
        <Icon name="heroicons:magnifying-glass" class="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
        <input v-model="searchQuery" type="search" placeholder="組合名・組合員名で検索..." class="input-field pl-9 text-sm" />
      </div>
      <select v-model="filterType" class="input-field w-auto shrink-0 text-sm">
        <option value="">依頼内容: すべて</option>
        <option v-for="(label, key) in KUMIAI_TRANSFER_TYPE_LABELS" :key="key" :value="key">{{ label }}</option>
      </select>
    </div>

    <div v-if="loading" class="card p-12 text-center">
      <Icon name="heroicons:arrow-path" class="h-8 w-8 text-gray-300 mx-auto mb-2 animate-spin" />
      <p class="text-sm text-gray-400">読み込み中...</p>
    </div>

    <div v-else-if="loadError" class="card p-12 text-center">
      <p class="text-sm text-red-500">{{ loadError }}</p>
    </div>

    <div v-else-if="filteredRecords.length === 0" class="card p-12 text-center">
      <Icon name="heroicons:arrow-path-rounded-square" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
      <p class="text-sm text-gray-400">該当するレコードがありません</p>
    </div>

    <div v-else class="card overflow-hidden">
      <div class="divide-y divide-gray-50">
        <div v-for="r in filteredRecords" :key="r.id" class="p-4">
          <div class="flex items-start justify-between gap-2 mb-1.5">
            <div class="flex items-center gap-2 flex-wrap">
              <span class="badge text-xs" :class="typeBadgeClass(r.requestType)">{{ KUMIAI_TRANSFER_TYPE_LABELS[r.requestType] }}</span>
              <p class="font-semibold text-gray-900 text-sm">{{ r.kumiaiName }} {{ r.memberName }}</p>
              <span v-if="r.applyMonth" class="text-xs text-gray-400">適用: {{ formatApplyMonth(r.applyMonth) }}</span>
            </div>
            <div v-if="canManage || r.createdByUid === currentUser?.uid" class="flex items-center gap-1 shrink-0">
              <button type="button" class="text-gray-300 hover:text-primary-500 transition" @click="startEdit(r)">
                <Icon name="heroicons:pencil-square" class="h-4 w-4" />
              </button>
              <button type="button" class="text-gray-300 hover:text-red-500 transition" @click="handleDelete(r.id)">
                <Icon name="heroicons:trash" class="h-4 w-4" />
              </button>
            </div>
          </div>

          <div class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-gray-500">
            <span v-if="r.kana">{{ r.kana }}</span>
            <span v-if="r.age">{{ r.age }}歳</span>
            <span v-if="r.groupNames.length > 0">{{ r.groupNames.join('・') }}</span>
            <template v-if="r.requestType === 'new'">
              <span v-if="r.mainDirector">メイン: {{ r.mainDirector }}</span>
              <span v-if="r.subDirector">サブ: {{ r.subDirector }}</span>
              <span v-if="r.newPlan">{{ r.newPlan }}</span>
            </template>
            <template v-if="r.requestType === 'plan_change'">
              <span v-if="r.currentPlan || r.newPlan">{{ r.currentPlan }} → {{ r.newPlan }}</span>
            </template>
            <template v-if="r.requestType === 'director_change'">
              <span v-if="r.priorMainDirector || r.newMainDirector">メイン: {{ r.priorMainDirector }} → {{ r.newMainDirector }}</span>
              <span v-if="r.priorSubDirector || r.newSubDirector">サブ: {{ r.priorSubDirector }} → {{ r.newSubDirector }}</span>
            </template>
            <template v-if="r.requestType === 'kumiai_change'">
              <span v-if="r.priorKumiaiName || r.newKumiaiName">{{ r.priorKumiaiName }} → {{ r.newKumiaiName }}</span>
            </template>
            <template v-if="r.requestType === 'group_change'">
              <span v-if="r.priorGroupName || r.newGroupName">{{ r.priorGroupName }} → {{ r.newGroupName }}</span>
            </template>
          </div>
          <p v-if="r.note" class="text-xs text-gray-500 mt-1 whitespace-pre-line">{{ r.note }}</p>
          <p class="text-xs text-gray-400 mt-1.5">{{ r.createdByName || '不明' }} ・ {{ fmt(r.createdAt) }}</p>
          <p v-if="r.updatedByName && r.updatedByName !== r.createdByName" class="text-xs text-gray-400">
            {{ r.updatedByName }}が更新 ・ {{ fmt(r.updatedAt) }}
          </p>
        </div>
      </div>
    </div>

  </div>
</template>
