<script setup lang="ts">
import type { AppUser } from '~/types/user'
import { useDirectorIndex } from '~/composables/useDirectorIndex'
import { DIRECTOR_ROLE_LABELS } from '~/types/directorIndex'
import { useGroups } from '~/composables/useGroups'
import { useGroupLabels } from '~/composables/useGroupLabels'
import { useDisplayName } from '~/composables/useDisplayName'
import { useSpecialTeams } from '~/composables/useSpecialTeams'
import type { SpecialTeamDef } from '~/types/specialTeam'
import { getAnimalFortune, ALL_ANIMALS } from '~/utils/animalFortune'

definePageMeta({ middleware: ['auth'] })

const { fetchUsers } = useUsers()
const { fetchGroups } = useGroups()
const { fetchAll: fetchSpecialTeams } = useSpecialTeams()
const { getGroupColor, getGroupBadgeClass, ensureLoaded: ensureGroupLabelsLoaded } = useGroupLabels()
const { format: formatDisplayName } = useDisplayName()
const viewMode = ref<'list' | 'lookup' | 'animal'>('list')

// ── ディレクター逆引き検索（添付Excelの検索インデックスを取り込んだデータ） ──
const {
  directorNames, loading: lookupLoading, fetchAll: fetchDirectorIndex, searchByDirector,
} = useDirectorIndex()
const lookupQuery = ref('')
// directorIndex側のデータ反映（脱退時のクリーンアップ）が遅れている場合に備え、
// 検索候補は常に現在のusersコレクションの脱退状況で絞り込む
const withdrawnDirectorNames = computed(() => new Set(allUsersRef.value.filter(u => u.isWithdrawn).map(u => u.displayName)))
const lookupOptions = computed(() =>
  directorNames.value.filter(n => !withdrawnDirectorNames.value.has(n)).map(n => ({ id: n, label: n })),
)
const lookupResults = computed(() => searchByDirector(lookupQuery.value))

// 逆引きの元データ（memberNames）には法人名も混在しているため、表示時のみ除外する
// （データ自体やupsert/cleanup系の関数は法人名を扱う必要があるため変更しない）
const CORPORATE_NAME_PATTERN = /株式会社|有限会社|合同会社|合資会社|合名会社|一般社団法人|一般財団法人|公益社団法人|公益財団法人|協同組合|事業協同組合|\(株\)|\(有\)|㈱|㈲/
const personalMemberNames = (names: string[]) => names.filter(n => !CORPORATE_NAME_PATTERN.test(n))

// サポート割合（全体のルール）: メインサポートのみ（サブサポートなし）の場合は100%サポート、
// メイン・サブ両方いる場合はそれぞれ50%サポートとする。メンバー本人の現在のサポート設定
// （mainSupporterUid・subSupporterUid）から判定する
const allUsersRef = ref<AppUser[]>([])
const userByDisplayName = computed(() => {
  const map = new Map<string, AppUser>()
  for (const u of allUsersRef.value) map.set(u.displayName, u)
  return map
})
const supportPercentage = (memberName: string): number | null => {
  const u = userByDisplayName.value.get(memberName)
  if (!u) return null
  const hasMain = !!u.mainSupporterUid
  const hasSub = !!u.subSupporterUid
  if (hasMain && hasSub) return 50
  if (hasMain || hasSub) return 100
  return null
}

// ── 動物占い逆引き検索（動物を選ぶと、その動物に該当するメンバーを一覧表示する） ──
const selectedAnimal = ref('')
const animalLookupResults = computed(() => {
  if (!selectedAnimal.value) return []
  return allUsersRef.value
    .map(u => ({ user: u, fortune: getAnimalFortune(u.birthday) }))
    .filter((r): r is { user: AppUser; fortune: NonNullable<ReturnType<typeof getAnimalFortune>> } =>
      r.fortune?.animal === selectedAnimal.value)
    .sort((a, b) => a.user.displayName.localeCompare(b.user.displayName, 'ja'))
})

interface MemberRow {
  uid: string
  name: string
  position: string
  avatarUrl?: string
  lastName?: string
  firstName?: string
  kumiaiName?: string
  planLabel?: string
  groupId?: string
  specialTeams: string[]
}

interface KumaiRow {
  name: string
  members: MemberRow[]
}

interface GroupRow {
  id: string
  label: string
  color: string
  bgColor: string
  kumiais: KumaiRow[]
}

const groups = ref<GroupRow[]>([])
const loading = ref(false)
const error = ref('')

const searchQuery = ref('')
const expandedGroups = ref<string[]>([])
const specialTeams = ref<SpecialTeamDef[]>([])
const selectedSpecialTeam = ref('')

const toggleGroup = (id: string) => {
  if (expandedGroups.value.includes(id)) {
    expandedGroups.value = expandedGroups.value.filter(g => g !== id)
  }
  else {
    expandedGroups.value.push(id)
  }
}

// 検索・専門チーム絞り込み中はヒットしたメンバーが折りたたまれて見えなくならないよう、常に展開扱いにする
const isGroupExpanded = (id: string) => searchQuery.value.trim() !== '' || !!selectedSpecialTeam.value || expandedGroups.value.includes(id)

const toMemberRow = (u: AppUser, groupId?: string): MemberRow => ({
  uid: u.uid,
  name: u.displayName,
  position: u.role,
  avatarUrl: u.avatarUrl,
  lastName: u.lastName,
  firstName: u.firstName,
  kumiaiName: u.kumiaiName,
  planLabel: u.position,
  groupId,
  specialTeams: u.specialTeams ?? [],
})

onMounted(async () => {
  fetchDirectorIndex()

  loading.value = true
  error.value = ''
  try {
    // 脱退済みの組合員はメンバー一覧に表示しない
    const [allUsers, groupDefs, , fetchedTeams] = await Promise.all([
      fetchUsers(),
      fetchGroups(),
      ensureGroupLabelsLoaded(),
      fetchSpecialTeams().catch(() => []),
    ])
    specialTeams.value = fetchedTeams
    const users = allUsers.filter(u => !u.isWithdrawn)
    allUsersRef.value = users

    // 組合はグループに紐づくFirestoreのサブコレクションだが、メンバー本人の
    // kumiaiIdが、自分のgroupIdとは別のグループに属する組合を指している
    // ケースがある（人事異動等の名残）。グループ単位でしか組合を探さないと
    // そうしたメンバーが毎回「未分類」になってしまうため、全グループの組合を
    // 横断したIDベースのマップを用意し、どのグループの組合でも拾えるようにする
    const kumiaiById = new Map<string, { name: string; isDissolved?: boolean }>()
    for (const g of groupDefs) {
      for (const k of g.kumiai) kumiaiById.set(k.id, { name: k.name, isDissolved: k.isDissolved })
    }

    const built: GroupRow[] = []

    for (const g of groupDefs) {
      const groupMembers = users.filter(u => u.groupId === g.id)
      if (groupMembers.length === 0) continue

      // メンバーごとに実際のkumiaiId（他グループの組合を指している場合も含む）から
      // 組合を特定し、組合ID単位でグルーピングする。組合IDが未設定・解散済み・
      // 存在しない組合を指している場合のみ「未分類」にまとめる
      const kumiaiGroups = new Map<string, { name: string; members: MemberRow[] }>()
      const unclassified: AppUser[] = []
      for (const u of groupMembers) {
        const kumiai = u.kumiaiId ? kumiaiById.get(u.kumiaiId) : undefined
        if (!kumiai || kumiai.isDissolved) {
          unclassified.push(u)
          continue
        }
        if (!kumiaiGroups.has(u.kumiaiId!)) kumiaiGroups.set(u.kumiaiId!, { name: kumiai.name, members: [] })
        kumiaiGroups.get(u.kumiaiId!)!.members.push(toMemberRow(u, g.id))
      }

      const kumiaiRows: KumaiRow[] = [...kumiaiGroups.values()]
      if (unclassified.length > 0) {
        kumiaiRows.push({ name: '未分類', members: unclassified.map(u => toMemberRow(u, g.id)) })
      }

      const nonEmptyKumiais = kumiaiRows.filter(k => k.members.length > 0)
      if (nonEmptyKumiais.length === 0) continue

      built.push({
        id: g.id,
        label: g.name,
        color: getGroupColor(g.id),
        bgColor: getGroupBadgeClass(g.id),
        kumiais: nonEmptyKumiais,
      })
    }

    // グループ未所属のユーザー
    const ungrouped = users.filter(u => !u.groupId)
    if (ungrouped.length > 0) {
      built.push({
        id: '__ungrouped__',
        label: '未所属',
        color: 'bg-gray-400',
        bgColor: 'bg-gray-100 text-gray-600',
        kumiais: [{ name: '未所属', members: ungrouped.map(u => toMemberRow(u)) }],
      })
    }

    groups.value = built

    // Auto-expand the first group
    if (built.length > 0) {
      expandedGroups.value = [built[0].id]
    }
  }
  catch (e: unknown) {
    error.value = e instanceof Error ? e.message : 'メンバーの読み込みに失敗しました'
  }
  finally {
    loading.value = false
  }
})

// 名前・専門チームで検索（グループ・組合の階層構造は保ったまま、一致するメンバーのみに絞り込む）
const filteredGroups = computed<GroupRow[]>(() => {
  const q = searchQuery.value.trim().toLowerCase()
  const team = selectedSpecialTeam.value
  if (!q && !team) return groups.value
  return groups.value
    .map(g => ({
      ...g,
      kumiais: g.kumiais
        .map(k => ({
          ...k,
          members: k.members.filter(m =>
            (!q || m.name.toLowerCase().includes(q)) &&
            (!team || m.specialTeams.includes(team)),
          ),
        }))
        .filter(k => k.members.length > 0),
    }))
    .filter(g => g.kumiais.length > 0)
})
</script>

<template>
  <div class="p-4 md:p-6 max-w-5xl mx-auto space-y-5">

    <div class="flex items-center justify-between gap-3 flex-wrap">
      <h1 class="text-xl md:text-2xl font-bold text-gray-900 flex items-center gap-2">
        <Icon name="heroicons:users" class="h-6 w-6 text-primary-600" />
        メンバー一覧
      </h1>
      <div class="flex rounded-lg border border-gray-200 overflow-hidden text-sm shrink-0">
        <button
          type="button"
          class="px-4 py-1.5 font-medium transition flex items-center gap-1.5"
          :class="viewMode === 'list' ? 'bg-primary-600 text-white' : 'text-gray-500 hover:bg-gray-50'"
          @click="viewMode = 'list'"
        >
          <Icon name="heroicons:bars-3" class="h-3.5 w-3.5" />一覧
        </button>
        <button
          type="button"
          class="px-4 py-1.5 font-medium transition flex items-center gap-1.5"
          :class="viewMode === 'lookup' ? 'bg-primary-600 text-white' : 'text-gray-500 hover:bg-gray-50'"
          @click="viewMode = 'lookup'"
        >
          <Icon name="heroicons:magnifying-glass" class="h-3.5 w-3.5" />ディレクター逆引き
        </button>
        <button
          type="button"
          class="px-4 py-1.5 font-medium transition flex items-center gap-1.5"
          :class="viewMode === 'animal' ? 'bg-primary-600 text-white' : 'text-gray-500 hover:bg-gray-50'"
          @click="viewMode = 'animal'"
        >
          <Icon name="heroicons:sparkles" class="h-3.5 w-3.5" />動物占い逆引き
        </button>
      </div>
    </div>

    <!-- 動物占い逆引き検索 -->
    <div v-if="viewMode === 'animal'" class="space-y-4">
      <div class="card p-4">
        <label class="block text-sm font-medium text-gray-700 mb-2">動物で検索</label>
        <div class="flex flex-wrap gap-2">
          <button
            type="button"
            class="badge text-sm px-3 py-1.5 transition"
            :class="!selectedAnimal ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'"
            @click="selectedAnimal = ''"
          >すべて</button>
          <button
            v-for="a in ALL_ANIMALS"
            :key="a.animal"
            type="button"
            class="badge text-sm px-3 py-1.5 transition"
            :class="selectedAnimal === a.animal ? 'bg-primary-600 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'"
            @click="selectedAnimal = a.animal"
          >{{ a.emoji }} {{ a.animal }}</button>
        </div>
      </div>

      <div v-if="!selectedAnimal" class="card p-12 text-center">
        <Icon name="heroicons:sparkles" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
        <p class="text-sm text-gray-400">動物を選ぶと、該当するメンバーが表示されます</p>
      </div>

      <div v-else-if="animalLookupResults.length === 0" class="card p-12 text-center">
        <Icon name="heroicons:exclamation-circle" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
        <p class="text-sm text-gray-400">該当するメンバーが見つかりませんでした</p>
      </div>

      <div v-else class="card overflow-hidden">
        <div class="px-5 py-3 border-b border-gray-100 text-xs text-gray-400">{{ animalLookupResults.length }}名</div>
        <div class="divide-y divide-gray-50">
          <NuxtLink
            v-for="r in animalLookupResults"
            :key="r.user.uid"
            :to="`/team/${r.user.uid}`"
            class="flex items-center justify-between px-5 py-3 hover:bg-gray-50 transition-colors"
          >
            <div class="flex items-center gap-3">
              <UserAvatar
                :avatar-url="r.user.avatarUrl"
                :display-name="r.user.displayName"
                :group-id="r.user.groupId"
                size="md"
              />
              <p class="text-sm font-medium text-gray-900">{{ r.user.displayName }}</p>
            </div>
            <span class="text-xs text-gray-400">{{ r.fortune.color }}の{{ r.fortune.animal }}</span>
          </NuxtLink>
        </div>
      </div>
    </div>

    <!-- ディレクター逆引き検索 -->
    <div v-if="viewMode === 'lookup'" class="space-y-4">
      <div class="card p-4">
        <label class="block text-sm font-medium text-gray-700 mb-1.5">ディレクター名で検索</label>
        <SearchableSelect
          v-model="lookupQuery"
          :items="lookupOptions"
          placeholder="ディレクターを選択..."
          search-placeholder="ディレクター名で検索..."
        />
        <p class="mt-1.5 text-xs text-gray-400">組合員一覧（{{ directorNames.length }}名のディレクター）から、担当している組合・役割・メンバーを逆引きできます</p>
      </div>

      <div v-if="lookupLoading" class="card p-12 text-center">
        <Icon name="heroicons:arrow-path" class="h-8 w-8 text-gray-300 mx-auto mb-2 animate-spin" />
        <p class="text-sm text-gray-400">読み込み中...</p>
      </div>

      <div v-else-if="!lookupQuery" class="card p-12 text-center">
        <Icon name="heroicons:magnifying-glass" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
        <p class="text-sm text-gray-400">ディレクターを選択すると担当組合・メンバーが表示されます</p>
      </div>

      <div v-else-if="lookupResults.length === 0" class="card p-12 text-center">
        <Icon name="heroicons:exclamation-circle" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
        <p class="text-sm text-gray-400">該当するデータが見つかりませんでした</p>
      </div>

      <div v-else class="card overflow-hidden">
        <div class="divide-y divide-gray-50">
          <div v-for="r in lookupResults" :key="r.id" class="px-5 py-4">
            <div class="flex items-center gap-2 flex-wrap mb-1.5">
              <span class="font-semibold text-gray-900 text-sm">{{ r.kumiaiName }}</span>
              <span
                class="badge text-xs"
                :class="r.role === 'main' ? 'bg-primary-100 text-primary-700' : 'bg-amber-100 text-amber-700'"
              >{{ DIRECTOR_ROLE_LABELS[r.role] }}</span>
              <span class="text-xs text-gray-400">{{ personalMemberNames(r.memberNames).length }}名</span>
            </div>
            <div class="flex flex-wrap gap-x-1 gap-y-1 text-sm text-gray-600">
              <span v-for="(name, i) in personalMemberNames(r.memberNames)" :key="name">
                {{ name }}<span v-if="supportPercentage(name) !== null" class="text-xs text-gray-400">（{{ supportPercentage(name) }}%サポート）</span><span v-if="i < personalMemberNames(r.memberNames).length - 1">、</span>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- 一覧 -->
    <template v-if="viewMode === 'list'">
    <!-- 検索 -->
    <div class="flex gap-2">
      <div class="relative flex-1">
        <Icon name="heroicons:magnifying-glass" class="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
        <input v-model="searchQuery" type="search" placeholder="名前で検索..." class="input-field pl-9" />
      </div>
      <select v-if="specialTeams.length > 0" v-model="selectedSpecialTeam" class="input-field w-auto shrink-0 text-sm">
        <option value="">専門チーム: すべて</option>
        <option v-for="t in specialTeams" :key="t.id" :value="t.id">{{ t.name }}</option>
      </select>
    </div>

    <!-- 読み込み中 -->
    <div v-if="loading" class="card p-12 text-center">
      <Icon name="heroicons:arrow-path" class="h-8 w-8 text-gray-300 mx-auto mb-2 animate-spin" />
      <p class="text-sm text-gray-400">読み込み中...</p>
    </div>

    <!-- エラー -->
    <div v-else-if="error" class="card p-12 text-center">
      <Icon name="heroicons:exclamation-circle" class="h-10 w-10 text-red-200 mx-auto mb-2" />
      <p class="text-sm text-red-500">{{ error }}</p>
    </div>

    <!-- 検索結果なし -->
    <div v-else-if="filteredGroups.length === 0" class="card p-12 text-center">
      <Icon name="heroicons:magnifying-glass" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
      <p class="text-sm text-gray-400">該当するメンバーが見つかりませんでした</p>
    </div>

    <!-- グループ別メンバー -->
    <div v-for="group in filteredGroups" :key="group.id" class="card overflow-hidden">
      <button
        class="w-full flex items-center justify-between px-5 py-4 text-left"
        :class="group.bgColor"
        @click="toggleGroup(group.id)"
      >
        <div class="flex items-center gap-3">
          <div class="h-3 w-3 rounded-full" :class="group.color" />
          <h2 class="font-semibold text-gray-800">{{ group.label }}</h2>
          <span class="text-xs text-gray-500">
            {{ group.kumiais.reduce((sum, k) => sum + k.members.length, 0) }}名
          </span>
        </div>
        <Icon
          name="heroicons:chevron-down"
          class="h-5 w-5 text-gray-400 transition-transform"
          :class="isGroupExpanded(group.id) ? 'rotate-180' : ''"
        />
      </button>

      <div v-if="isGroupExpanded(group.id)">
        <div v-for="kumiai in group.kumiais" :key="kumiai.name">
          <div class="px-5 py-2 bg-gray-50 border-y border-gray-100 flex items-center gap-1.5">
            <p class="text-xs font-semibold text-gray-500">{{ kumiai.name }}</p>
            <span class="text-xs text-gray-400">（{{ kumiai.members.length }}名）</span>
          </div>
          <div class="divide-y divide-gray-50">
            <NuxtLink
              v-for="m in kumiai.members"
              :key="m.uid"
              :to="`/team/${m.uid}`"
              class="flex items-center justify-between px-5 py-3 hover:bg-gray-50 transition-colors"
            >
              <div class="flex items-center gap-3">
                <UserAvatar
                  :avatar-url="m.avatarUrl"
                  :display-name="m.name"
                  :group-id="m.groupId"
                  size="md"
                />
                <div>
                  <p class="text-sm font-medium text-gray-900">{{ formatDisplayName({ displayName: m.name, lastName: m.lastName, firstName: m.firstName, kumiaiName: m.kumiaiName, position: m.planLabel, groupId: m.groupId }) }}</p>
                </div>
              </div>
            </NuxtLink>
          </div>
        </div>
      </div>
    </div>
    </template>

  </div>
</template>
