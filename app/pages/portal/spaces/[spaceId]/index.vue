<script setup lang="ts">
import { usePortalStore } from '~/composables/usePortalStore'
import { useNotifications } from '~/composables/useNotifications'
import { useUsers } from '~/composables/useUsers'
import { useAuthorProfileModal } from '~/composables/useAuthorProfileModal'
import { useMentionClick } from '~/composables/useMentionClick'
import { useSpaces, resolveSpaceMembers } from '~/composables/useSpaces'
import { useGroupLabels } from '~/composables/useGroupLabels'
import { useFavorites } from '~/composables/useFavorites'
import { useEvents } from '~/composables/useEvents'
import { useEventMinutes } from '~/composables/useEventMinutes'
import type { AppUser } from '~/types/user'
import type { Event } from '~/types/event'

definePageMeta({ middleware: ['auth'] })

const route = useRoute()
const spaceId = computed(() => route.params.spaceId as string)
const { user } = useCurrentUser()
const store = usePortalStore()
const { sendMentionNotifications } = useNotifications()
const { fetchUsers } = useUsers()
const { openAuthorProfile } = useAuthorProfileModal()
const { handleMentionClick } = useMentionClick()
const { getGroupLabel, getGroupColor: getGroupColorClass, ensureLoaded: ensureGroupLabelsLoaded } = useGroupLabels()
const { isFavoriteSpace, toggleFavoriteSpace, ensureLoaded: ensureFavoritesLoaded } = useFavorites()
ensureFavoritesLoaded()

// タイトル閲覧条件等でstore.spaces（閲覧可能なスペースのみ）に含まれない場合は
// 投稿内容を一切取得せず、権限がない旨だけを表示する。
// アクセス制御のチェックなので、同一タブ内の古いキャッシュに惑わされないよう必ず最新状態を取得する
await store.fetchSpaces(true)
const spaceRawPre = store.spaces.value.find(sp => sp.id === spaceId.value)
const accessDenied = !spaceRawPre
if (!accessDenied) {
  // 投稿本体はコメント抜きで先に取得し、画面表示をブロックしない。コメントは
  // このページでは常時表示する設計（展開トグルが無い）ため、表示直後に
  // バックグラウンドで取得して差し込む（初期表示自体は投稿取得のみで完了させる）
  await store.fetchPostsForSpace(spaceId.value, false, false)
  Promise.all(store.getPostsBySpace(spaceId.value).value.map(p => store.ensureCommentsLoaded(p.id))).catch(() => {})
}

const members = ref<AppUser[]>([])
onMounted(async () => {
  members.value = await fetchUsers().catch(() => [])
  await ensureGroupLabelsLoaded()
})

// ── スペース情報 ──────────────────────────────────────────────────────
const spaceRaw = computed(() => store.spaces.value.find(sp => sp.id === spaceId.value))

const resolvedMembers = computed(() => spaceRaw.value ? resolveSpaceMembers(spaceRaw.value, members.value) : [])

const space = computed(() => {
  const s = spaceRaw.value
  if (!s) return { id: '', name: '', description: '', memberCount: 0, isAdmin: false, isPinned: false, type: '', headerImage: '' }
  return {
    id:          s.id,
    name:        s.name,
    description: s.description ?? '',
    memberCount: resolvedMembers.value.length,
    isAdmin:     (s.adminUids ?? []).includes(user.value?.uid ?? ''),
    isPinned:    s.isPinned,
    type:        s.type,
    headerImage: s.headerImage ?? '',
  }
})

// ── 連動する会議の議事録（種別「組合」「数字会議」でカレンダー連動を設定している場合のみ） ──
// 過去分も含めすべて表示する（カレンダー側のように開催日で絞り込まない）
const { fetchEvent } = useEvents()
const linkedEventId = computed(() => spaceRaw.value?.linkedEventId ?? '')
const linkedEvent = ref<Event | null>(null)
const { minutes: linkedMinutes, loading: linkedMinutesLoading, fetchMinutes: fetchLinkedMinutes } =
  linkedEventId.value ? useEventMinutes(linkedEventId.value) : { minutes: ref([]), loading: ref(false), fetchMinutes: async () => {} }
const minutesFmt = (d: Date) => d.toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })

// 件数が多くなると画面が重くなるため、5件ずつ表示し「もっと見る」で追加表示する
const MINUTES_PAGE_SIZE = 5
const visibleMinutesCount = ref(MINUTES_PAGE_SIZE)
const visibleLinkedMinutes = computed(() => linkedMinutes.value.slice(0, visibleMinutesCount.value))
const hasMoreLinkedMinutes = computed(() => linkedMinutes.value.length > visibleMinutesCount.value)
const loadMoreLinkedMinutes = () => { visibleMinutesCount.value += MINUTES_PAGE_SIZE }

onMounted(async () => {
  if (!linkedEventId.value) return
  linkedEvent.value = await fetchEvent(linkedEventId.value).catch(() => null)
  await fetchLinkedMinutes()
})

// ── 投稿一覧（このスペース） ──────────────────────────────────────────
// 「もっと見る」：Firestore側は1ページ30件までしか取得していないため、
// 押すたびに次の30件を追加取得する
const hasMorePosts = store.hasMorePostsForSpace(spaceId)
const loadingMorePosts = ref(false)
const loadMorePosts = async () => {
  loadingMorePosts.value = true
  try {
    await store.loadMorePostsForSpace(spaceId.value)
  } finally {
    loadingMorePosts.value = false
  }
}

const spacePosts = store.getPostsBySpace(spaceId)
const pinnedPost = computed(() => spacePosts.value.find(p => p.isPinned) ?? null)

// ── 絞り込み（投稿者・期間・キーワード） ────────────────────────────────
const searchQuery    = ref('')
const filterAuthorId = ref('')   // '' = すべて
const filterDateFrom = ref('')   // YYYY-MM-DD
const filterDateTo   = ref('')   // YYYY-MM-DD
const sortBy = ref<'new' | 'popular'>('new')   // 'popular' = いいね（リアクション）が多い順
const showFilter     = ref(false)

const activeFilterCount = computed(() =>
  [filterAuthorId.value, filterDateFrom.value, filterDateTo.value, sortBy.value !== 'new' ? '1' : ''].filter(Boolean).length,
)

const resetFilters = () => {
  searchQuery.value    = ''
  filterAuthorId.value = ''
  filterDateFrom.value = ''
  filterDateTo.value   = ''
  sortBy.value         = 'new'
}

// リアクション（いいね等）の合計数。並び替え「いいねが多い順」で使用する
const totalReactions = (p: { reactions: Record<string, number> }) =>
  Object.values(p.reactions).reduce((sum, n) => sum + n, 0)

// 投稿者の選択肢（このスペースに実際に投稿がある著者から動的に生成。脱退済みユーザーは除く）
const authorOptions = computed(() => {
  const map = new Map<string, string>()
  for (const p of spacePosts.value) {
    if (p.authorId) map.set(p.authorId, p.authorName)
  }
  const withdrawnUids = new Set(members.value.filter(u => u.isWithdrawn).map(u => u.uid))
  return [...map.entries()]
    .filter(([id]) => !withdrawnUids.has(id))
    .map(([id, name]) => ({ id, label: name }))
    .sort((a, b) => a.label.localeCompare(b.label, 'ja'))
})

const regularPosts = computed(() => {
  let list = spacePosts.value.filter(p => !p.isPinned && p.status !== 'draft')

  const q = searchQuery.value.trim().toLowerCase()
  if (q) {
    list = list.filter(p =>
      p.content.toLowerCase().includes(q) ||
      p.authorName.toLowerCase().includes(q),
    )
  }

  if (filterAuthorId.value) {
    list = list.filter(p => p.authorId === filterAuthorId.value)
  }

  if (filterDateFrom.value) {
    const from = new Date(filterDateFrom.value)
    from.setHours(0, 0, 0, 0)
    list = list.filter(p => p.createdAt >= from)
  }

  if (filterDateTo.value) {
    const to = new Date(filterDateTo.value)
    to.setHours(23, 59, 59, 999)
    list = list.filter(p => p.createdAt <= to)
  }

  if (sortBy.value === 'popular') {
    list = list.slice().sort((a, b) => totalReactions(b) - totalReactions(a))
  }

  return list
})

// ── 下書き（このスペース、自分のもののみ） ────────────────────────────
const myDraftsInSpace = computed(() =>
  spacePosts.value
    .filter(p => p.status === 'draft')
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime()),
)

// ── 投稿フォーム ──────────────────────────────────────────────────────
const newPostContent = ref('')
const submitting = ref(false)
const savingDraft = ref(false)

// イベントスペース専用項目（開催日時・カレンダー連携）
const isEventSpace = computed(() => space.value.type === 'event')
const eventStartAt = ref('')
const eventEndAt = ref('')
const syncToCalendar = ref(true)

const handlePostSubmit = async () => {
  if (!newPostContent.value.trim()) return
  if (isEventSpace.value && !eventStartAt.value) return
  submitting.value = true
  const eventOptions = isEventSpace.value && eventStartAt.value
    ? {
        startAt: new Date(eventStartAt.value),
        endAt: eventEndAt.value ? new Date(eventEndAt.value) : undefined,
        syncToCalendar: syncToCalendar.value,
      }
    : undefined
  const postId = await store.addPost(spaceId.value, newPostContent.value, eventOptions)
  if (postId) {
    await sendMentionNotifications(
      newPostContent.value,
      user.value?.displayName ?? 'テストユーザー',
      spaceId.value,
      postId,
      'post',
    )
  }
  newPostContent.value = ''
  eventStartAt.value = ''
  eventEndAt.value = ''
  submitting.value = false
}

const handleSaveDraft = async () => {
  if (!newPostContent.value.trim()) return
  savingDraft.value = true
  const eventOptions = isEventSpace.value && eventStartAt.value
    ? {
        startAt: new Date(eventStartAt.value),
        endAt: eventEndAt.value ? new Date(eventEndAt.value) : undefined,
        syncToCalendar: syncToCalendar.value,
      }
    : undefined
  await store.addPost(spaceId.value, newPostContent.value, eventOptions, true)
  newPostContent.value = ''
  eventStartAt.value = ''
  eventEndAt.value = ''
  savingDraft.value = false
}

const publishingDraftId = ref<string | null>(null)

const handlePublishDraft = async (postId: string) => {
  publishingDraftId.value = postId
  await store.publishDraft(postId)
  publishingDraftId.value = null
}

const handleDeleteDraft = async (postId: string) => {
  if (!confirm('この下書きを削除しますか？')) return
  await store.deletePost(postId)
}

// ── リアクション（👍のみ。誰が押したか確認できる） ──────────────────────────
const { fetchReactorUids } = useSpaces()
const REACTION_EMOJI = '👍'
const reactorListFor  = ref<string | null>(null)
const reactorNames    = ref<string[]>([])
const reactorsLoading = ref(false)

const onReaction = (postId: string) => {
  store.toggleReaction(postId, REACTION_EMOJI)
}

const toggleReactorList = async (postId: string) => {
  if (reactorListFor.value === postId) {
    reactorListFor.value = null
    return
  }
  reactorListFor.value = postId
  reactorsLoading.value = true
  try {
    const uids = await fetchReactorUids(spaceId.value, postId, REACTION_EMOJI)
    const nameByUid = new Map(members.value.map(u => [u.uid, u.displayName]))
    reactorNames.value = uids.map(uid => nameByUid.get(uid) ?? '不明なユーザー')
  } finally {
    reactorsLoading.value = false
  }
}

// ── コメント ──────────────────────────────────────────────────────────
const commentInputs = ref<Record<string, string>>({})

const submitComment = async (postId: string) => {
  const content = commentInputs.value[postId]?.trim()
  if (!content) return
  commentInputs.value[postId] = ''
  await store.addComment(postId, content)
}

// ── 編集（インライン） ────────────────────────────────────────────────
const editingPostId = ref<string | null>(null)
const editContent = ref('')

const openEdit = (post: { id: string; content: string }) => {
  editingPostId.value = post.id
  editContent.value = post.content
}

const saveEdit = async () => {
  if (!editingPostId.value || !editContent.value.trim()) return
  await store.editPost(editingPostId.value, editContent.value)
  editingPostId.value = null
  editContent.value = ''
}

const handleDeletePost = async (postId: string) => {
  if (!confirm('この投稿を削除しますか？')) return
  await store.deletePost(postId)
}

// ── メンバーカラー ────────────────────────────────────────────────────
const getGroupColor = (groupId?: string) => groupId ? getGroupColorClass(groupId) : 'bg-gray-400'
</script>

<template>
  <div v-if="accessDenied" class="p-10 text-center">
    <Icon name="heroicons:lock-closed" class="h-10 w-10 text-gray-300 mx-auto mb-3" />
    <p class="text-gray-500">このスペースを閲覧する権限がありません</p>
    <NuxtLink to="/portal/spaces" class="mt-3 inline-block text-sm text-primary-600 hover:underline">← スペース一覧へ</NuxtLink>
  </div>
  <div v-else class="flex h-full min-h-screen bg-gray-100">

    <!-- メインコンテンツ -->
    <main class="flex-1 min-w-0 flex flex-col">

      <!-- ヘッダー画像バナー。タイトルを通常フロー配置にし、名前が折り返しても
           見切れず親ごと伸びるようにする（固定heightをmin-heightに、スペース名部分を
           absolute inset-0から外し、flex flex-col justify-endで下寄せする） -->
      <div
        class="relative w-full overflow-hidden bg-gradient-to-r from-indigo-500 via-indigo-400 to-sky-400 flex flex-col justify-end"
        style="min-height: 144px;"
      >
        <img
          v-if="space.headerImage"
          :src="space.headerImage"
          alt=""
          class="absolute inset-0 w-full h-full object-cover"
        />
        <div class="absolute inset-0" style="background: rgba(0,0,0,0.35)" />
        <!-- スペース名オーバーレイ -->
        <div class="relative flex items-end justify-between w-full px-4 pb-3 pt-3">
          <div>
            <p class="text-2xl md:text-3xl font-bold text-white drop-shadow">{{ space.name }}</p>
          </div>
          <div class="flex items-center gap-2 shrink-0 pb-0.5">
            <NuxtLink to="/portal" class="text-white/80 hover:text-white transition">
              <Icon name="heroicons:arrow-left" class="h-4 w-4" />
            </NuxtLink>
            <button
              type="button"
              class="p-1.5 rounded-full transition"
              :class="isFavoriteSpace(spaceId)
                ? 'bg-amber-400 text-white hover:bg-amber-500'
                : 'bg-white/20 text-white hover:bg-white/30'"
              :aria-label="isFavoriteSpace(spaceId) ? 'お気に入りから外す' : 'お気に入りに追加'"
              :title="isFavoriteSpace(spaceId) ? 'お気に入り登録中' : 'お気に入りに追加'"
              @click="toggleFavoriteSpace(spaceId)"
            >
              <Icon :name="isFavoriteSpace(spaceId) ? 'heroicons:star-solid' : 'heroicons:star'" class="h-4 w-4" />
            </button>
            <NuxtLink
              v-if="space.isAdmin"
              :to="`/portal/spaces/${spaceId}/settings`"
              class="p-1.5 rounded-full bg-white/20 hover:bg-white/30 transition text-white"
            >
              <Icon name="heroicons:cog-6-tooth" class="h-4 w-4" />
            </NuxtLink>
          </div>
        </div>
      </div>

      <!-- フィード -->
      <div class="flex-1 p-4 space-y-3 max-w-2xl w-full mx-auto">

        <!-- スペース名・説明 -->
        <div class="bg-white border border-gray-200 rounded-lg p-4">
          <h1 class="text-xl font-bold text-gray-900">{{ space.name }}</h1>
          <template v-if="space.description">
            <p class="text-[10px] font-semibold text-gray-400 uppercase tracking-wider mt-3 mb-2">スペースについて</p>
            <div class="text-sm text-gray-700 leading-relaxed prose prose-sm max-w-none" v-html="space.description" @click="handleMentionClick" />
          </template>
        </div>

        <!-- 連動する会議の議事録（種別「数字会議」でカレンダー連動している場合のみ） -->
        <div v-if="linkedEventId" class="bg-white border border-gray-200 rounded-lg p-4">
          <div class="flex items-center justify-between gap-2 mb-3">
            <h2 class="font-semibold text-gray-900 flex items-center gap-2">
              <Icon name="heroicons:document-text" class="h-5 w-5 text-primary-600" />
              議事録
              <span v-if="linkedEvent" class="text-xs font-normal text-gray-400">（{{ linkedEvent.title }}）</span>
            </h2>
            <NuxtLink :to="`/events/${linkedEventId}`" class="text-xs text-primary-600 hover:underline shrink-0">
              カレンダーで見る
            </NuxtLink>
          </div>
          <div v-if="linkedMinutesLoading" class="text-center text-xs text-gray-400 py-4">読み込み中...</div>
          <div v-else-if="linkedMinutes.length === 0" class="text-center text-xs text-gray-400 py-4">議事録はまだありません</div>
          <div v-else class="space-y-3">
            <div v-for="m in visibleLinkedMinutes" :key="m.id" class="rounded-lg bg-gray-50 p-3">
              <div class="flex items-center justify-between mb-1.5">
                <p class="text-xs font-semibold text-gray-700">{{ m.authorName || '不明' }}</p>
                <p class="text-[10px] text-gray-400">{{ minutesFmt(m.createdAt) }}</p>
              </div>
              <div class="text-sm text-gray-700 leading-relaxed prose prose-sm max-w-none" v-html="m.content" @click="handleMentionClick" />
            </div>
            <div v-if="hasMoreLinkedMinutes" class="text-center">
              <button type="button" class="text-xs text-primary-600 hover:underline" @click="loadMoreLinkedMinutes">
                もっと見る（残り{{ linkedMinutes.length - visibleMinutesCount }}件）
              </button>
            </div>
          </div>
        </div>

        <!-- ピン留め投稿 -->
        <div
          v-if="pinnedPost"
          class="bg-white border border-gray-200 rounded-lg overflow-hidden"
        >
          <div class="bg-amber-50 px-4 py-2 flex items-center gap-1.5 border-b border-amber-100">
            <Icon name="heroicons:bookmark-solid" class="h-3.5 w-3.5 text-amber-500" />
            <span class="text-xs font-medium text-amber-700">ピン留め</span>
          </div>
          <div class="p-4">
            <div class="flex items-start gap-3">
              <button
                type="button"
                class="h-9 w-9 rounded-full flex items-center justify-center overflow-hidden text-white text-sm font-semibold shrink-0 bg-amber-400 hover:ring-2 hover:ring-amber-300 transition"
                @click="openAuthorProfile(pinnedPost.authorId, pinnedPost.authorName)"
              >
                <img v-if="pinnedPost.authorAvatarUrl" :src="pinnedPost.authorAvatarUrl" alt="" class="h-full w-full object-cover" />
                <template v-else>{{ pinnedPost.authorInitial }}</template>
              </button>
              <div class="flex-1 min-w-0">
                <p class="text-sm font-semibold text-gray-900">{{ pinnedPost.authorName }}</p>
                <div class="text-sm text-gray-700 mt-1 leading-relaxed prose prose-sm max-w-none" v-html="pinnedPost.content" @click="handleMentionClick" />
              </div>
            </div>
          </div>
        </div>

        <!-- 投稿フォーム -->
        <div class="bg-white border border-gray-200 rounded-lg p-3">
          <div class="flex items-start gap-2.5">
            <div class="h-8 w-8 rounded-full flex items-center justify-center text-white text-sm font-semibold shrink-0 bg-indigo-400">
              {{ user?.displayName?.charAt(0) ?? 'U' }}
            </div>
            <div class="flex-1 space-y-2">
              <RichTextEditor
                v-model="newPostContent"
                placeholder="投稿する..."
                upload-path-prefix="richtext/posts"
              />

              <!-- イベントスペース専用: 開催日時・カレンダー連携 -->
              <div v-if="isEventSpace" class="grid grid-cols-1 sm:grid-cols-2 gap-2 rounded-lg bg-sky-50 border border-sky-100 p-3">
                <div>
                  <label class="block text-xs font-medium text-gray-600 mb-1">開催日時 <span class="text-red-500">*</span></label>
                  <input v-model="eventStartAt" type="datetime-local" class="input-field text-sm py-1.5" />
                </div>
                <div>
                  <label class="block text-xs font-medium text-gray-600 mb-1">終了日時（任意）</label>
                  <input v-model="eventEndAt" type="datetime-local" class="input-field text-sm py-1.5" />
                </div>
                <label class="sm:col-span-2 flex items-center gap-2 cursor-pointer text-xs text-gray-600">
                  <input v-model="syncToCalendar" type="checkbox" class="h-4 w-4 rounded text-primary-600" />
                  カレンダーに連携する（この日時・投稿内容でカレンダーにも登録されます）
                </label>
              </div>

              <div class="flex items-center justify-end gap-2">
                <button
                  type="button"
                  class="btn-secondary text-sm px-4 py-1.5"
                  :disabled="!newPostContent.trim() || savingDraft || submitting"
                  @click="handleSaveDraft"
                >
                  <Icon v-if="savingDraft" name="heroicons:arrow-path" class="h-3.5 w-3.5 animate-spin mr-1" />
                  下書き保存
                </button>
                <button
                  class="btn-primary text-sm px-4 py-1.5"
                  :disabled="!newPostContent.trim() || submitting || savingDraft || (isEventSpace && !eventStartAt)"
                  @click="handlePostSubmit"
                >
                  <Icon v-if="submitting" name="heroicons:arrow-path" class="h-3.5 w-3.5 animate-spin mr-1" />
                  投稿する
                </button>
              </div>
            </div>
          </div>
        </div>

        <!-- 下書き（自分のみ表示） -->
        <div v-if="myDraftsInSpace.length > 0" class="bg-white border border-dashed border-gray-300 rounded-lg overflow-hidden">
          <div class="bg-gray-50 px-4 py-2 flex items-center gap-1.5 border-b border-gray-200">
            <Icon name="heroicons:pencil-square" class="h-3.5 w-3.5 text-gray-400" />
            <span class="text-xs font-medium text-gray-500">下書き（自分のみ表示・{{ myDraftsInSpace.length }}件）</span>
          </div>
          <div class="divide-y divide-gray-100">
            <div v-for="draft in myDraftsInSpace" :key="draft.id" class="p-4">
              <template v-if="editingPostId === draft.id">
                <RichTextEditor v-model="editContent" class="min-h-[140px]" upload-path-prefix="richtext/posts" />
                <div class="flex justify-end gap-2 mt-2">
                  <button class="btn-secondary text-sm" @click="editingPostId = null">キャンセル</button>
                  <button class="btn-primary text-sm" :disabled="!editContent.trim()" @click="saveEdit">保存する</button>
                </div>
              </template>
              <template v-else>
                <div class="text-sm text-gray-700 leading-relaxed prose prose-sm max-w-none" v-html="draft.content" @click="handleMentionClick" />
                <div class="flex items-center justify-end gap-3 mt-2">
                  <button type="button" class="text-xs text-gray-400 hover:text-red-500 transition" @click="handleDeleteDraft(draft.id)">削除</button>
                  <button type="button" class="text-xs text-gray-500 hover:text-primary-600 transition" @click="openEdit(draft)">編集</button>
                  <button
                    type="button"
                    class="text-xs font-medium text-primary-600 hover:text-primary-700 transition"
                    :disabled="publishingDraftId === draft.id"
                    @click="handlePublishDraft(draft.id)"
                  >
                    {{ publishingDraftId === draft.id ? '公開中...' : '公開する' }}
                  </button>
                </div>
              </template>
            </div>
          </div>
        </div>

        <!-- 絞り込み -->
        <div class="flex items-center gap-2 flex-wrap">
          <div class="relative flex-1 min-w-[160px]">
            <Icon name="heroicons:magnifying-glass" class="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-gray-400" />
            <input
              v-model="searchQuery"
              type="search"
              placeholder="投稿内容・投稿者で検索..."
              class="input-field pl-8 py-1.5 text-sm"
            />
          </div>
          <button
            type="button"
            class="relative flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm font-medium transition shrink-0"
            :class="activeFilterCount > 0
              ? 'border-primary-400 bg-primary-50 text-primary-700'
              : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-50'"
            @click="showFilter = !showFilter"
          >
            <Icon name="heroicons:adjustments-horizontal" class="h-4 w-4" />
            絞り込み
            <span
              v-if="activeFilterCount > 0"
              class="flex h-4 w-4 items-center justify-center rounded-full bg-primary-500 text-[10px] text-white font-bold"
            >{{ activeFilterCount }}</span>
          </button>
        </div>

        <div v-if="showFilter" class="bg-white border border-gray-200 rounded-lg p-3 space-y-2.5">
          <div class="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <div>
              <label class="block text-xs font-medium text-gray-500 mb-1">投稿者</label>
              <SearchableSelect
                v-model="filterAuthorId"
                :items="authorOptions"
                placeholder="すべて"
                clear-label="すべて"
                search-placeholder="名前で検索..."
              />
            </div>
            <div>
              <label class="block text-xs font-medium text-gray-500 mb-1">期間（開始）</label>
              <input v-model="filterDateFrom" type="date" class="input-field text-sm py-1.5" />
            </div>
            <div>
              <label class="block text-xs font-medium text-gray-500 mb-1">期間（終了）</label>
              <input v-model="filterDateTo" type="date" class="input-field text-sm py-1.5" />
            </div>
            <div>
              <label class="block text-xs font-medium text-gray-500 mb-1">並び替え</label>
              <select v-model="sortBy" class="input-field text-sm py-1.5">
                <option value="new">新着順</option>
                <option value="popular">いいねが多い順</option>
              </select>
            </div>
          </div>
          <div class="flex items-center justify-between pt-1">
            <p class="text-xs text-gray-500"><span class="font-bold text-primary-600">{{ regularPosts.length }}</span>件が該当</p>
            <button class="text-xs text-gray-400 hover:text-red-500 transition" @click="resetFilters">条件をクリア</button>
          </div>
        </div>

        <!-- 投稿一覧 -->
        <div
          v-for="post in regularPosts"
          :key="post.id"
          class="bg-white border border-gray-200 rounded-lg"
        >
          <!-- 投稿ヘッダー -->
          <div class="px-4 pt-4 pb-3 flex items-start gap-3">
            <button
              type="button"
              class="h-9 w-9 rounded-full flex items-center justify-center overflow-hidden text-white text-sm font-semibold shrink-0 hover:ring-2 hover:ring-primary-300 transition"
              :class="getGroupColor(members.find(u => u.uid === post.authorId)?.groupId)"
              @click="openAuthorProfile(post.authorId, post.authorName)"
            >
              <img v-if="post.authorAvatarUrl" :src="post.authorAvatarUrl" alt="" class="h-full w-full object-cover" />
              <template v-else>{{ post.authorInitial }}</template>
            </button>
            <div class="flex-1 min-w-0">
              <div class="flex items-center gap-2 flex-wrap">
                <span class="text-sm font-semibold text-gray-900">{{ post.authorName }}</span>
                <span
                  v-if="members.find(u => u.uid === post.authorId)?.groupId"
                  class="text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 text-indigo-600 font-medium"
                >
                  {{ getGroupLabel(members.find(u => u.uid === post.authorId)?.groupId) }}
                </span>
                <span class="text-xs text-gray-400 ml-auto">{{ post.postedAt }}</span>
                <button
                  v-if="post.authorId === (user?.uid ?? 'mock-user-123')"
                  class="text-xs text-gray-400 hover:text-primary-600 transition flex items-center gap-0.5"
                  @click="openEdit(post)"
                >
                  <Icon name="heroicons:pencil-square" class="h-3.5 w-3.5" />
                </button>
                <button
                  v-if="post.authorId === (user?.uid ?? 'mock-user-123')"
                  class="text-xs text-gray-400 hover:text-red-500 transition flex items-center gap-0.5"
                  @click="handleDeletePost(post.id)"
                >
                  <Icon name="heroicons:trash" class="h-3.5 w-3.5" />
                </button>
              </div>
              <NuxtLink
                v-if="post.linkedEventId"
                :to="`/events/${post.linkedEventId}`"
                class="mt-1 inline-flex items-center gap-1 text-[11px] text-sky-600 hover:underline"
              >
                <Icon name="heroicons:calendar-days" class="h-3 w-3" />
                {{ post.eventStartAt?.toLocaleDateString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }}
                カレンダーで見る
              </NuxtLink>

              <!-- 本文（編集モード） -->
              <div v-if="editingPostId === post.id" class="mt-2 space-y-2">
                <RichTextEditor v-model="editContent" class="min-h-[140px]" upload-path-prefix="richtext/posts" />
                <div class="flex justify-end gap-2">
                  <button class="btn-secondary text-sm" @click="editingPostId = null">キャンセル</button>
                  <button class="btn-primary text-sm" :disabled="!editContent.trim()" @click="saveEdit">保存する</button>
                </div>
              </div>
              <!-- 本文 -->
              <NuxtLink v-else :to="`/portal/spaces/${spaceId}/posts/${post.id}`" class="block mt-2">
                <div
                  class="text-sm text-gray-700 leading-relaxed prose prose-sm max-w-none"
                  v-html="post.content"
                  @click="handleMentionClick"
                />
              </NuxtLink>
            </div>
          </div>

          <!-- リアクション（いいね/👍のみ） -->
          <div class="px-4 py-2 border-t border-gray-100">
            <div class="flex items-center gap-1.5 flex-wrap">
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
                @click.stop="toggleReactorList(post.id)"
              >
                誰がいいねしたか見る
              </button>

              <NuxtLink
                :to="`/portal/spaces/${spaceId}/posts/${post.id}`"
                class="ml-auto text-xs text-gray-400 hover:text-primary-600 transition flex items-center gap-0.5"
              >
                詳細<Icon name="heroicons:arrow-top-right-on-square" class="h-3 w-3" />
              </NuxtLink>
            </div>

            <!-- いいねした人の一覧 -->
            <div v-if="reactorListFor === post.id" class="mt-2 text-xs text-gray-500">
              <span v-if="reactorsLoading">読み込み中...</span>
              <span v-else-if="reactorNames.length === 0">まだ誰もいいねしていません</span>
              <span v-else>{{ reactorNames.join('、') }}</span>
            </div>
          </div>

          <!-- コメント -->
          <div class="px-4 py-3 border-t border-gray-100 space-y-2 bg-gray-50/50">
            <div v-if="!post.commentsLoaded" class="text-xs text-gray-400">コメントを読み込み中...</div>
            <div v-else-if="post.comments.length > 0" class="space-y-2">
              <div v-for="comment in post.comments" :key="comment.id" class="flex items-start gap-2">
                <div class="h-7 w-7 rounded-full flex items-center justify-center overflow-hidden text-white text-xs font-semibold shrink-0 bg-gray-400">
                  <img v-if="comment.authorAvatarUrl" :src="comment.authorAvatarUrl" alt="" class="h-full w-full object-cover" />
                  <template v-else>{{ comment.authorInitial }}</template>
                </div>
                <div class="flex-1 bg-white rounded-lg px-2.5 py-1.5 border border-gray-100">
                  <p class="text-xs font-semibold text-gray-700">{{ comment.authorName }} <span class="font-normal text-gray-400">{{ comment.postedAt }}</span></p>
                  <p class="text-xs text-gray-600 mt-0.5">{{ comment.content }}</p>
                </div>
              </div>
            </div>
            <div class="flex items-center gap-2">
              <div class="h-7 w-7 rounded-full flex items-center justify-center text-white text-xs font-semibold shrink-0 bg-indigo-300">
                {{ user?.displayName?.charAt(0) ?? 'U' }}
              </div>
              <input
                v-model="commentInputs[post.id]"
                placeholder="コメントを入力..."
                class="flex-1 rounded-full bg-white border border-gray-200 px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary-300 focus:border-primary-300"
                @keydown.enter.prevent="submitComment(post.id)"
              />
              <button
                class="text-xs text-primary-600 font-medium hover:underline shrink-0"
                @click="submitComment(post.id)"
              >投稿する</button>
            </div>
          </div>
        </div>

        <!-- 投稿なし -->
        <div v-if="regularPosts.length === 0 && !pinnedPost" class="bg-white border border-gray-200 rounded-lg p-10 text-center">
          <Icon name="heroicons:chat-bubble-left-right" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
          <p class="text-sm text-gray-400">{{ spacePosts.length === 0 ? 'まだ投稿がありません' : '条件に該当する投稿がありません' }}</p>
        </div>

        <!-- もっと見る -->
        <div v-if="hasMorePosts" class="text-center pt-2">
          <button
            type="button"
            class="btn-secondary text-sm"
            :disabled="loadingMorePosts"
            @click="loadMorePosts"
          >
            <Icon v-if="loadingMorePosts" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1" />
            {{ loadingMorePosts ? '読み込み中...' : 'もっと見る' }}
          </button>
        </div>

      </div>
    </main>

  </div>
</template>
