<script setup lang="ts">
import { ref, computed, watch } from 'vue'
import { usePortalStore } from '~/composables/usePortalStore'
import { useAuthorProfileModal } from '~/composables/useAuthorProfileModal'
import { useMentionClick } from '~/composables/useMentionClick'
import { useEvents } from '~/composables/useEvents'
import { useEventScope } from '~/composables/useEventScope'
import { useFavorites } from '~/composables/useFavorites'
import { useSpaces } from '~/composables/useSpaces'
import { useUsers } from '~/composables/useUsers'
import { useNotifications } from '~/composables/useNotifications'
import type { EventSummary } from '~/types/event'
import type { AppUser } from '~/types/user'

definePageMeta({ middleware: ['auth'] })

const store = usePortalStore()
const { user } = useCurrentUser()
const { openAuthorProfile } = useAuthorProfileModal()
const { handleMentionClick } = useMentionClick()
const { isFavoriteSpace, toggleFavoriteSpace, ensureLoaded: ensureFavoritesLoaded } = useFavorites()
const { fetchReactorUids } = useSpaces()
const { fetchUsers } = useUsers()
const { sendMentionNotifications } = useNotifications()
ensureFavoritesLoaded()

await store.fetchAllPosts()
const members = ref<AppUser[]>([])
onMounted(async () => {
  members.value = await fetchUsers().catch(() => [])
})

// ── スマホ版：主要グループスペースへのショートカット ────────────────────
// スペース一覧から探さなくても、タップ数を少なく主要3スペースへ遷移できる
// ようにする（スペース名での一致。該当スペースが無ければ表示しない）
const QUICK_GROUP_SPACE_NAMES = ['Reteraceグループ活動報告', 'Miraitoグループ活動報告', 'Assetグループ活動報告']
const quickGroupSpaces = computed(() => {
  const byName = new Map(store.spaces.value.map(s => [s.name, s]))
  return QUICK_GROUP_SPACE_NAMES.map(name => byName.get(name)).filter((s): s is NonNullable<typeof s> => !!s)
})

// ── 検索・フィルター ──────────────────────────────────────────────────
const searchQuery    = ref('')
const filterSpaceId  = ref('')   // '' = すべて
const filterAuthorId = ref('')   // '' = すべて
const filterDateFrom = ref('')   // YYYY-MM-DD
const filterDateTo   = ref('')   // YYYY-MM-DD
const sortBy = ref<'new' | 'popular'>('new')   // 'popular' = いいね（リアクション）が多い順
const showFilter   = ref(false)

const activeFilterCount = computed(() =>
  [filterSpaceId.value, filterAuthorId.value, filterDateFrom.value, filterDateTo.value, sortBy.value !== 'new' ? '1' : ''].filter(Boolean).length
)

const resetFilters = () => {
  searchQuery.value    = ''
  filterSpaceId.value  = ''
  filterAuthorId.value = ''
  filterDateFrom.value = ''
  filterDateTo.value   = ''
  sortBy.value         = 'new'
}

// 投稿者の選択肢（実際に投稿がある著者から動的に生成。脱退済みユーザーは除く）
const authorOptions = computed(() => {
  const map = new Map<string, string>()
  for (const p of store.posts.value) {
    if (p.authorId) map.set(p.authorId, p.authorName)
  }
  const withdrawnUids = new Set(members.value.filter(u => u.isWithdrawn).map(u => u.uid))
  return [...map.entries()]
    .filter(([id]) => !withdrawnUids.has(id))
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ja'))
})

// スペース・ユーザーの絞り込み用コンボボックス（SearchableSelect）の選択肢
const spaceOptions = computed(() =>
  store.spaces.value.map(s => ({ id: s.id, label: s.name })),
)
const authorSelectOptions = computed(() =>
  authorOptions.value.map(a => ({ id: a.id, label: a.name })),
)

const isFiltering = computed(() =>
  searchQuery.value.trim() !== '' || activeFilterCount.value > 0
)

// リアクション（いいね等）の合計数。並び替え「いいねが多い順」で使用する
const totalReactions = (p: { reactions: Record<string, number> }) =>
  Object.values(p.reactions).reduce((sum, n) => sum + n, 0)

const filteredPosts = computed(() => {
  // ピン留め投稿は各スペースのサムネイルとして表示されるため、全体フィードには流さない
  // 下書きも全体フィードには出さない（各スペースページの下書き欄でのみ本人に見える）
  let list = store.posts.value.filter(p => !p.isPinned && p.status !== 'draft')

  // キーワード
  const q = searchQuery.value.trim().toLowerCase()
  if (q) {
    list = list.filter(p =>
      p.content.toLowerCase().includes(q) ||
      p.authorName.toLowerCase().includes(q) ||
      p.spaceName.toLowerCase().includes(q),
    )
  }

  // スペース
  if (filterSpaceId.value) {
    list = list.filter(p => p.spaceId === filterSpaceId.value)
  }

  // ユーザー（投稿者）
  if (filterAuthorId.value) {
    list = list.filter(p => p.authorId === filterAuthorId.value)
  }

  // 期間（開始）
  if (filterDateFrom.value) {
    const from = new Date(filterDateFrom.value)
    from.setHours(0, 0, 0, 0)
    list = list.filter(p => p.createdAt >= from)
  }

  // 期間（終了）
  if (filterDateTo.value) {
    const to = new Date(filterDateTo.value)
    to.setHours(23, 59, 59, 999)
    list = list.filter(p => p.createdAt <= to)
  }

  // 並び替え（いいねが多い順）。新着順の場合はstore側で既に新しい順に並んでいるためそのまま
  if (sortBy.value === 'popular') {
    list = list.slice().sort((a, b) => totalReactions(b) - totalReactions(a))
  }

  return list
})

// ── リアクション（👍のみ。誰が押したか確認できる） ──────────────────────────
const REACTION_EMOJI = '👍'
const reactorListFor  = ref<string | null>(null)
const reactorNames    = ref<string[]>([])
const reactorsLoading = ref(false)

const onReaction = (postId: string) => {
  store.toggleReaction(postId, REACTION_EMOJI)
}

const toggleReactorList = async (post: { id: string; spaceId: string }) => {
  if (reactorListFor.value === post.id) {
    reactorListFor.value = null
    return
  }
  reactorListFor.value = post.id
  reactorsLoading.value = true
  try {
    const uids = await fetchReactorUids(post.spaceId, post.id, REACTION_EMOJI)
    const nameByUid = new Map(members.value.map(u => [u.uid, u.displayName]))
    reactorNames.value = uids.map(uid => nameByUid.get(uid) ?? '不明なユーザー')
  } finally {
    reactorsLoading.value = false
  }
}

// ── コメント ──────────────────────────────────────────────────────────
const commentInputs = ref<Record<string, string>>({})

// コメントは展開した投稿だけ、その場で遅延取得する（全投稿分を事前取得すると重いため）
const toggleComments = async (post: { id: string; showComments: boolean }) => {
  post.showComments = !post.showComments
  if (post.showComments) {
    if (commentInputs.value[post.id] === undefined) commentInputs.value[post.id] = ''
    await store.ensureCommentsLoaded(post.id)
  }
}

const submitComment = async (postId: string) => {
  const content = commentInputs.value[postId]
  if (!content?.trim()) return
  const post = store.posts.value.find(p => p.id === postId)
  commentInputs.value[postId] = ''
  await store.addComment(postId, content)
  if (post) {
    await sendMentionNotifications(
      content,
      user.value?.displayName ?? 'テストユーザー',
      post.spaceId,
      postId,
      'comment',
    )
  }
}

const handleDeleteComment = async (postId: string, commentId: string) => {
  if (!confirm('このコメントを削除しますか？')) return
  await store.deleteComment(postId, commentId)
}

const handleDeletePost = async (postId: string) => {
  if (!confirm('この投稿を削除しますか？')) return
  await store.deletePost(postId)
}

// 「さらに表示する」：各スペース10件ずつしか取得していないため、次ページが
// あるスペース全てから追加取得する（結果は共有stateにマージされ自動反映される）
const loadingMorePosts = ref(false)
const handleLoadMorePosts = async () => {
  loadingMorePosts.value = true
  try {
    await store.loadMoreAllPosts()
  } finally {
    loadingMorePosts.value = false
  }
}

// ── スペース / イベント ───────────────────────────────────────────────
const spaceColorMap: Record<string, string> = {
  all:     'bg-green-100 text-green-700',
  group:   'bg-indigo-100 text-indigo-700',
  kumiai:  'bg-purple-100 text-purple-700',
  special: 'bg-amber-100 text-amber-700',
  event:   'bg-sky-100 text-sky-700',
}

// サイドバーの「参加スペース」には、各グループの活動報告・理事会報告スペースと
// 中央理事会報告の7つを固定で表示する（スペース名で一致させる）。全件は下部の
// 「すべてのスペースを表示」リンクから一覧画面（/portal/spaces）で見られる
const FIXED_SIDEBAR_SPACE_NAMES = [
  'Reteraceグループ活動報告',
  'Miraitoグループ活動報告',
  'Assetグループ活動報告',
  'Reteraceグループ理事会報告',
  'Miraitoグループ理事会報告',
  'Assetグループ理事会報告',
  '中央理事会報告',
]
const allSpaces = computed(() => {
  const decorated = store.spaces.value.map(s => ({
    id:          s.id,
    name:        s.name,
    postCount:   s.postCount ?? 0,
    color:       spaceColorMap[s.type] ?? 'bg-indigo-100 text-indigo-700',
    headerImage: s.headerImage,
  }))
  const byName = new Map(decorated.map(s => [s.name, s]))
  return FIXED_SIDEBAR_SPACE_NAMES
    .map(name => byName.get(name))
    .filter((s): s is typeof decorated[number] => !!s)
})

// ── 近日のイベント（DBから取得） ───────────────────────────────────────
const { fetchEvents } = useEvents()
const { scopeBadgeClass: eventScopeBadgeClass, ensureLoaded: ensureEventScopeLoaded } = useEventScope()

const rawUpcomingEvents = ref<EventSummary[]>([])
onMounted(async () => {
  const [list] = await Promise.all([
    fetchEvents({ upcoming: true }).catch(() => []),
    ensureEventScopeLoaded(),
  ])
  rawUpcomingEvents.value = list
})

const upcomingEvents = computed(() =>
  rawUpcomingEvents.value
    .slice(0, 3)
    .map(e => ({
      id:        e.id,
      title:     e.title,
      dateLabel: e.startAt.toDate().toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric', weekday: 'short' }),
      timeLabel: e.startAt.toDate().toLocaleTimeString('ja-JP', { hour: '2-digit', minute: '2-digit' }),
      scope:     e.scope,
      groupId:   e.groupId,
    })),
)
</script>

<template>
  <div class="p-4 md:p-6 max-w-6xl mx-auto space-y-5">

    <!-- ヘッダー -->
    <div class="flex items-start justify-between gap-3">
      <div>
        <h1 class="text-xl md:text-2xl font-bold text-gray-900 flex items-center gap-2">
          <Icon name="heroicons:chat-bubble-left-right" class="h-6 w-6 text-primary-600" />
          活動報告
        </h1>
        <p class="mt-1 text-sm text-gray-500">スペースへの投稿・活動報告</p>
      </div>
      <NuxtLink to="/portal/spaces" class="btn-secondary text-sm flex items-center gap-1.5">
        <Icon name="heroicons:squares-2x2" class="h-4 w-4" />
        スペース一覧
      </NuxtLink>
    </div>

    <!-- スマホ版：主要グループスペースへのショートカット -->
    <div v-if="quickGroupSpaces.length > 0" class="md:hidden grid grid-cols-3 gap-2">
      <NuxtLink
        v-for="s in quickGroupSpaces"
        :key="s.id"
        :to="`/portal/spaces/${s.id}`"
        class="flex flex-col items-center gap-1.5 rounded-xl border border-gray-200 p-3 text-center hover:bg-gray-50 transition"
      >
        <img v-if="s.headerImage" :src="s.headerImage" alt="" class="h-9 w-9 rounded-full object-cover shrink-0" />
        <div v-else class="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-700 text-xs font-bold">
          {{ s.name.charAt(0) }}
        </div>
        <span class="text-[11px] font-medium text-gray-700 leading-tight line-clamp-2">{{ s.name }}</span>
      </NuxtLink>
    </div>

    <!-- 検索バー + フィルタートグル -->
    <div class="space-y-2">
      <div class="flex items-center gap-2">
        <div class="relative flex-1">
          <Icon name="heroicons:magnifying-glass" class="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <input
            v-model="searchQuery"
            type="search"
            placeholder="投稿・著者・スペースを検索..."
            class="input-field pl-9"
          />
          <button
            v-if="searchQuery"
            class="absolute right-3 top-1/2 -translate-y-1/2 text-gray-400 hover:text-gray-600"
            @click="searchQuery = ''"
          >
            <Icon name="heroicons:x-mark" class="h-4 w-4" />
          </button>
        </div>
        <!-- フィルターボタン -->
        <button
          class="relative flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-medium transition shrink-0"
          :class="activeFilterCount > 0
            ? 'border-primary-400 bg-primary-50 text-primary-700'
            : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'"
          @click="showFilter = !showFilter"
        >
          <Icon name="heroicons:funnel" class="h-4 w-4" />
          絞り込み
          <span
            v-if="activeFilterCount > 0"
            class="flex h-4 w-4 items-center justify-center rounded-full bg-primary-500 text-[10px] text-white font-bold"
          >{{ activeFilterCount }}</span>
        </button>
        <!-- リセット -->
        <button
          v-if="isFiltering"
          class="text-xs text-gray-400 hover:text-red-500 transition flex items-center gap-0.5 shrink-0"
          @click="resetFilters"
        >
          <Icon name="heroicons:x-mark" class="h-3.5 w-3.5" />リセット
        </button>
      </div>

      <!-- フィルターパネル -->
      <Transition
        enter-active-class="transition duration-150"
        enter-from-class="opacity-0 -translate-y-2"
        enter-to-class="opacity-100 translate-y-0"
        leave-active-class="transition duration-100"
        leave-from-class="opacity-100 translate-y-0"
        leave-to-class="opacity-0 -translate-y-2"
      >
        <div v-if="showFilter" class="card p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <!-- スペース -->
          <div class="space-y-1">
            <label class="text-xs font-medium text-gray-500">スペース</label>
            <SearchableSelect
              v-model="filterSpaceId"
              :items="spaceOptions"
              placeholder="すべてのスペース"
              clear-label="すべてのスペース"
              search-placeholder="スペース名で検索..."
            />
          </div>
          <!-- ユーザー -->
          <div class="space-y-1">
            <label class="text-xs font-medium text-gray-500">ユーザー</label>
            <SearchableSelect
              v-model="filterAuthorId"
              :items="authorSelectOptions"
              placeholder="すべてのユーザー"
              clear-label="すべてのユーザー"
              search-placeholder="名前で検索..."
            />
          </div>
          <!-- 開始日 -->
          <div class="space-y-1">
            <label class="text-xs font-medium text-gray-500">期間（開始）</label>
            <input v-model="filterDateFrom" type="date" class="input-field text-sm py-1.5" />
          </div>
          <!-- 終了日 -->
          <div class="space-y-1">
            <label class="text-xs font-medium text-gray-500">期間（終了）</label>
            <input v-model="filterDateTo" type="date" class="input-field text-sm py-1.5" />
          </div>
          <!-- 並び替え -->
          <div class="space-y-1">
            <label class="text-xs font-medium text-gray-500">並び替え</label>
            <select v-model="sortBy" class="input-field text-sm py-1.5">
              <option value="new">新着順</option>
              <option value="popular">いいねが多い順</option>
            </select>
          </div>
        </div>
      </Transition>

      <!-- アクティブフィルタータグ + 件数 -->
      <div v-if="isFiltering" class="flex flex-wrap items-center gap-2">
        <!-- 件数バッジ -->
        <span class="inline-flex items-center gap-1 rounded-full bg-gray-100 px-3 py-1 text-xs font-medium text-gray-600">
          <Icon name="heroicons:document-text" class="h-3.5 w-3.5" />
          {{ filteredPosts.length }}件
        </span>
        <span v-if="filterSpaceId" class="inline-flex items-center gap-1 rounded-full bg-primary-100 px-3 py-1 text-xs text-primary-700 font-medium">
          {{ store.spaces.value.find(s => s.id === filterSpaceId)?.name }}
          <button @click="filterSpaceId = ''"><Icon name="heroicons:x-mark" class="h-3 w-3" /></button>
        </span>
        <span v-if="filterAuthorId" class="inline-flex items-center gap-1 rounded-full bg-primary-100 px-3 py-1 text-xs text-primary-700 font-medium">
          {{ authorOptions.find(a => a.id === filterAuthorId)?.name }}
          <button @click="filterAuthorId = ''"><Icon name="heroicons:x-mark" class="h-3 w-3" /></button>
        </span>
        <span v-if="filterDateFrom || filterDateTo" class="inline-flex items-center gap-1 rounded-full bg-primary-100 px-3 py-1 text-xs text-primary-700 font-medium">
          <Icon name="heroicons:calendar" class="h-3 w-3" />
          {{ filterDateFrom || '…' }} 〜 {{ filterDateTo || '…' }}
          <button @click="filterDateFrom = ''; filterDateTo = ''"><Icon name="heroicons:x-mark" class="h-3 w-3" /></button>
        </span>
        <span v-if="sortBy === 'popular'" class="inline-flex items-center gap-1 rounded-full bg-primary-100 px-3 py-1 text-xs text-primary-700 font-medium">
          <Icon name="heroicons:fire" class="h-3 w-3" />
          いいねが多い順
          <button @click="sortBy = 'new'"><Icon name="heroicons:x-mark" class="h-3 w-3" /></button>
        </span>
      </div>
    </div>

    <div class="grid md:grid-cols-3 gap-5">

      <!-- 投稿フィード（左2カラム） -->
      <div class="md:col-span-2 space-y-4">

        <!-- 検索結果なし -->
        <div v-if="isFiltering && filteredPosts.length === 0" class="card p-10 text-center">
          <Icon name="heroicons:magnifying-glass" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
          <p class="text-sm text-gray-400">条件に一致する投稿がありません</p>
          <button class="mt-2 text-xs text-primary-600 hover:underline" @click="resetFilters">条件をリセット</button>
        </div>

        <!-- フィード -->
        <div
          v-for="post in filteredPosts"
          :key="post.id"
          class="card p-5"
        >
          <div class="flex items-start gap-3">
            <button
              type="button"
              class="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full bg-indigo-100 text-indigo-700 font-semibold text-sm hover:ring-2 hover:ring-indigo-300 transition"
              @click="openAuthorProfile(post.authorId, post.authorName)"
            >
              <img v-if="post.authorAvatarUrl" :src="post.authorAvatarUrl" alt="" class="h-full w-full object-cover" />
              <template v-else>{{ post.authorInitial }}</template>
            </button>
            <div class="flex-1 min-w-0">
              <!-- メタ情報 -->
              <div class="flex items-start justify-between gap-2">
                <div class="flex items-center gap-2 flex-wrap">
                  <span class="font-semibold text-sm text-gray-900">{{ post.authorName }}</span>
                  <span class="text-xs text-gray-400">{{ post.postedAt }}</span>
                  <span class="badge text-xs" :class="post.spaceColor">{{ post.spaceName }}</span>
                  <span v-if="post.isPinned" class="badge bg-amber-50 text-amber-600 text-xs flex items-center gap-0.5">
                    <Icon name="heroicons:bookmark-solid" class="h-3 w-3" />ピン留め
                  </span>
                </div>
                <button
                  v-if="post.authorId === (user?.uid ?? 'mock-user-123')"
                  type="button"
                  class="text-xs text-gray-400 hover:text-red-500 transition shrink-0 flex items-center gap-0.5"
                  @click="handleDeletePost(post.id)"
                >
                  <Icon name="heroicons:trash" class="h-3.5 w-3.5" />
                </button>
              </div>

              <!-- 本文（タップで詳細へ） -->
              <NuxtLink :to="`/portal/spaces/${post.spaceId}/posts/${post.id}`" class="block mt-2">
                <div
                  class="text-sm text-gray-700 leading-relaxed line-clamp-4 hover:text-gray-900 transition-colors prose prose-sm max-w-none"
                  v-html="post.content"
                  @click="handleMentionClick"
                />
              </NuxtLink>

              <!-- アクションバー -->
              <div class="mt-3 flex items-center gap-2 flex-wrap">
                <!-- いいね（👍のみ） -->
                <button
                  class="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition select-none"
                  :class="post.myReactions.includes('👍')
                    ? 'bg-primary-100 text-primary-700 ring-1 ring-primary-300'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'"
                  @click="onReaction(post.id)"
                >
                  👍 いいね<span v-if="(post.reactions?.['👍'] ?? 0) > 0"> {{ post.reactions['👍'] }}</span>
                </button>

                <button
                  v-if="(post.reactions?.['👍'] ?? 0) > 0"
                  type="button"
                  class="text-xs text-gray-400 hover:text-primary-600 hover:underline"
                  @click.stop="toggleReactorList(post)"
                >
                  誰がいいねしたか見る
                </button>

                <!-- コメント -->
                <button
                  class="flex items-center gap-1 text-xs text-gray-400 hover:text-primary-600 transition"
                  @click="toggleComments(post)"
                >
                  <Icon name="heroicons:chat-bubble-left" class="h-3.5 w-3.5" />
                  {{ post.commentCount }}件
                </button>

                <!-- 詳細リンク -->
                <NuxtLink
                  :to="`/portal/spaces/${post.spaceId}/posts/${post.id}`"
                  class="ml-auto text-xs text-gray-400 hover:text-primary-600 transition flex items-center gap-0.5"
                >
                  詳細
                  <Icon name="heroicons:arrow-top-right-on-square" class="h-3 w-3" />
                </NuxtLink>
              </div>

              <!-- いいねした人の一覧 -->
              <div v-if="reactorListFor === post.id" class="mt-1.5 text-xs text-gray-500">
                <span v-if="reactorsLoading">読み込み中...</span>
                <span v-else-if="reactorNames.length === 0">まだ誰もいいねしていません</span>
                <span v-else>{{ reactorNames.join('、') }}</span>
              </div>

              <!-- コメント展開 -->
              <div v-if="post.showComments" class="mt-3 space-y-2 border-t border-gray-100 pt-3">
                <div v-if="!post.commentsLoaded" class="text-xs text-gray-400">読み込み中...</div>
                <div v-else-if="post.comments.length === 0" class="text-xs text-gray-400">コメントはまだありません</div>
                <div v-for="comment in post.comments" :key="comment.id" class="flex items-start gap-2">
                  <div class="flex h-6 w-6 shrink-0 items-center justify-center overflow-hidden rounded-full bg-gray-100 text-gray-600 font-semibold text-xs">
                    <img v-if="comment.authorAvatarUrl" :src="comment.authorAvatarUrl" alt="" class="h-full w-full object-cover" />
                    <template v-else>{{ comment.authorInitial }}</template>
                  </div>
                  <div class="flex-1">
                    <div class="flex items-start justify-between gap-2">
                      <p class="text-xs font-semibold text-gray-700">{{ comment.authorName }} <span class="font-normal text-gray-400">{{ comment.postedAt }}</span></p>
                      <button
                        v-if="comment.authorId === (user?.uid ?? 'mock-user-123')"
                        type="button"
                        class="text-xs text-gray-400 hover:text-red-500 transition shrink-0"
                        @click="handleDeleteComment(post.id, comment.id)"
                      >
                        <Icon name="heroicons:trash" class="h-3 w-3" />
                      </button>
                    </div>
                    <div
                      class="text-xs text-gray-600 mt-0.5 prose prose-sm max-w-none"
                      v-html="comment.content"
                      @click="handleMentionClick"
                    />
                  </div>
                </div>
                <div class="flex items-start gap-2 pt-1">
                  <RichTextEditor
                    v-model="commentInputs[post.id]"
                    placeholder="@名前でメンション、コメントを入力..."
                    class="flex-1 min-h-[60px] text-xs"
                    upload-path-prefix="richtext/posts"
                  />
                  <button class="text-xs text-primary-600 font-medium hover:underline shrink-0 mt-1.5" @click="submitComment(post.id)">送信</button>
                </div>
              </div>
            </div>
          </div>
        </div>

        <!-- さらに表示する -->
        <div v-if="!isFiltering && store.hasMoreAllPosts.value" class="text-center pt-2">
          <button
            type="button"
            class="btn-secondary text-sm"
            :disabled="loadingMorePosts"
            @click="handleLoadMorePosts"
          >
            <Icon v-if="loadingMorePosts" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1" />
            {{ loadingMorePosts ? '読み込み中...' : 'さらに表示する' }}
          </button>
        </div>

      </div>

      <!-- サイドバー -->
      <div class="space-y-4">

        <!-- 参加スペース -->
        <div class="card p-4">
          <h2 class="font-semibold text-gray-900 mb-3 text-sm flex items-center gap-2">
            <Icon name="heroicons:squares-2x2" class="h-4 w-4 text-primary-600" />
            参加スペース
          </h2>
          <div class="space-y-1">
            <NuxtLink
              v-for="space in allSpaces"
              :key="space.id"
              :to="`/portal/spaces/${space.id}`"
              class="flex items-center justify-between rounded-lg px-3 py-2.5 text-sm hover:bg-gray-50 transition"
            >
              <div class="flex items-center gap-2.5 min-w-0">
                <img v-if="space.headerImage" :src="space.headerImage" alt="" class="h-7 w-7 shrink-0 rounded-lg object-cover" />
                <div v-else class="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold" :class="space.color">
                  {{ space.name.charAt(0) }}
                </div>
                <span class="truncate text-gray-900 text-base font-semibold">{{ space.name }}</span>
              </div>
              <div class="flex items-center gap-1.5 shrink-0">
                <span v-if="space.postCount > 0" class="badge bg-gray-100 text-gray-500 text-[10px] shrink-0">
                  {{ space.postCount }}件
                </span>
                <button
                  type="button"
                  class="flex items-center justify-center h-6 w-6 rounded-full transition"
                  :class="isFavoriteSpace(space.id)
                    ? 'bg-amber-100 text-amber-500 hover:bg-amber-200'
                    : 'bg-gray-100 text-gray-400 hover:bg-gray-200 hover:text-amber-400'"
                  :aria-label="isFavoriteSpace(space.id) ? 'お気に入りから外す' : 'お気に入りに追加'"
                  :title="isFavoriteSpace(space.id) ? 'お気に入り登録中' : 'お気に入りに追加'"
                  @click.prevent.stop="toggleFavoriteSpace(space.id)"
                >
                  <Icon :name="isFavoriteSpace(space.id) ? 'heroicons:star-solid' : 'heroicons:star'" class="h-3.5 w-3.5" />
                </button>
              </div>
            </NuxtLink>
          </div>
          <NuxtLink to="/portal/spaces" class="mt-3 block text-center text-xs text-primary-600 hover:underline">
            すべてのスペースを表示
          </NuxtLink>
        </div>

        <!-- 近日のイベント -->
        <div class="card p-4">
          <h2 class="font-semibold text-gray-900 mb-3 text-sm flex items-center gap-2">
            <Icon name="heroicons:calendar-days" class="h-4 w-4 text-primary-600" />
            近日のイベント
          </h2>
          <div class="space-y-2">
            <NuxtLink
              v-for="ev in upcomingEvents"
              :key="ev.id"
              :to="`/events/${ev.id}`"
              class="block rounded-lg p-3 hover:opacity-80 transition"
              :class="eventScopeBadgeClass(ev)"
            >
              <p class="text-xs font-semibold">{{ ev.dateLabel }} {{ ev.timeLabel }}〜</p>
              <p class="text-sm mt-0.5 leading-snug">{{ ev.title }}</p>
            </NuxtLink>
          </div>
          <NuxtLink to="/events" class="mt-3 block text-center text-xs text-primary-600 hover:underline">
            イベント一覧を見る
          </NuxtLink>
        </div>

      </div>
    </div>

  </div>
</template>
