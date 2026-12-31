<script setup lang="ts">
import type { SpaceForm } from '~/types/portal'
import type { EventSummary } from '~/types/event'
import { useSpaces } from '~/composables/useSpaces'
import { useStorage } from '~/composables/useStorage'
import { useGroupLabels } from '~/composables/useGroupLabels'
import { useEvents } from '~/composables/useEvents'
import { TITLE_OPTIONS } from '~/types/user'

definePageMeta({ middleware: ['auth'] })

const route = useRoute()
const spaceId = computed(() => route.params.spaceId as string)
const { fetchSpace, updateSpace, fetchPost, createPost, updatePost, pinPost, unpinAndDeletePost, deleteAllPostsInSpace } = useSpaces()
const { uploadImage } = useStorage()
const { isSystemAdmin } = usePermission()
const { ensureLoaded: ensureGroupLabelsLoaded } = useGroupLabels()
const { fetchEvents } = useEvents()

const loading = ref(true)
const error = ref('')
const saving = ref(false)
const saved = ref(false)

const form = ref({
  name:          '',
  description:   '',
  type:          'kumiai',
  headerImage:   '',
  minTitleLevel: '',
  linkedEventId: '',
})

// ── カレンダーの会議との連動（種別「組合」「数字会議」のスペースのみ） ───
const canLinkToEvent = computed(() => form.value.type === 'kumiai' || form.value.type === 'meeting')
const meetingEvents = ref<EventSummary[]>([])
const isLinkedToEvent = ref(false)
watch(isLinkedToEvent, (on) => { if (!on) form.value.linkedEventId = '' })

// 連動先の会議カレンダー（種別「会議」のイベント）がまだ無い場合、その場で
// 繰り返し設定も含めて新規作成できるようにする（場所・説明等の詳細はカレンダー側で後から編集可能）
const { createEvent } = useEvents()
const showNewEventForm = ref(false)
const newEventTitle = ref('')
const newEventStartAt = ref('')
const creatingEvent = ref(false)
const newEventError = ref('')

// 繰り返し設定（カレンダーのイベント作成画面と同じ項目・挙動）
const WEEKDAY_LABELS = ['日', '月', '火', '水', '木', '金', '土']
const recurrenceEnabled   = ref(false)
const recurrenceFrequency = ref<'weekly' | 'monthly'>('weekly')
const recurrenceInterval  = ref(1)
const recurrenceWeekdays  = ref<number[]>([])
const recurrenceEndDate   = ref('')

// 開始日時を設定した際、曜日が未選択なら開始日の曜日を初期選択しておく
watch(newEventStartAt, (v) => {
  if (!v || recurrenceWeekdays.value.length > 0) return
  recurrenceWeekdays.value = [new Date(v).getDay()]
})

const toggleRecurrenceWeekday = (day: number) => {
  recurrenceWeekdays.value = recurrenceWeekdays.value.includes(day)
    ? recurrenceWeekdays.value.filter(d => d !== day)
    : [...recurrenceWeekdays.value, day].sort()
}

const openNewEventForm = () => {
  newEventTitle.value = form.value.type === 'kumiai' ? `${form.value.name} 理事会` : `${form.value.name} 定例会議`
  newEventStartAt.value = ''
  newEventError.value = ''
  recurrenceEnabled.value = false
  recurrenceFrequency.value = 'weekly'
  recurrenceInterval.value = 1
  recurrenceWeekdays.value = []
  recurrenceEndDate.value = ''
  showNewEventForm.value = true
}

const handleCreateMeetingEvent = async () => {
  if (!newEventTitle.value.trim() || !newEventStartAt.value) return
  creatingEvent.value = true
  newEventError.value = ''
  try {
    const eventId = await createEvent({
      title:    newEventTitle.value.trim(),
      startAt:  new Date(newEventStartAt.value).toISOString(),
      scope:    'space',
      spaceId:  spaceId.value,
      category: 'meeting',
      recurrence: recurrenceEnabled.value
        ? {
            frequency: recurrenceFrequency.value,
            interval:  Math.max(1, Number(recurrenceInterval.value) || 1),
            byWeekdays: recurrenceFrequency.value === 'weekly'
              ? (recurrenceWeekdays.value.length > 0 ? recurrenceWeekdays.value : [new Date(newEventStartAt.value).getDay()])
              : undefined,
            endDate: recurrenceEndDate.value || undefined,
          }
        : undefined,
    })
    const events = await fetchEvents().catch(() => [] as EventSummary[])
    meetingEvents.value = events.filter(e => e.category === 'meeting')
    form.value.linkedEventId = eventId
    showNewEventForm.value = false
  } catch (e: any) {
    newEventError.value = e.message ?? '会議カレンダーの作成に失敗しました'
  } finally {
    creatingEvent.value = false
  }
}

// ── 画像アップロード（ヘッダー画像 = アイコン画像として使用） ──────────
const imageInputRef = ref<HTMLInputElement>()
const uploadingImage = ref(false)
const imageError = ref('')

const handleImageSelect = async (e: Event) => {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file) return
  uploadingImage.value = true
  imageError.value = ''
  try {
    const path = `spaces/${spaceId.value}/${Date.now()}-${file.name}`
    form.value.headerImage = await uploadImage(path, file)
  } catch (e: any) {
    imageError.value = e.message ?? '画像のアップロードに失敗しました'
  } finally {
    uploadingImage.value = false
    if (imageInputRef.value) imageInputRef.value.value = ''
  }
}
const removeImage = () => { form.value.headerImage = '' }

// ── サムネイル（ピン留め投稿） ──────────────────────────────────────────
const pinnedPostId = ref('')
const thumbnailContent = ref('')
const thumbnailSaving = ref(false)
const thumbnailSaved = ref(false)
const thumbnailError = ref('')

const handleSaveThumbnail = async () => {
  if (!thumbnailContent.value.trim()) return
  thumbnailSaving.value = true
  thumbnailError.value = ''
  try {
    if (pinnedPostId.value) {
      await updatePost(spaceId.value, pinnedPostId.value, thumbnailContent.value)
    } else {
      const newId = await createPost(spaceId.value, { content: thumbnailContent.value })
      await pinPost(spaceId.value, newId)
      pinnedPostId.value = newId
    }
    thumbnailSaved.value = true
    setTimeout(() => { thumbnailSaved.value = false }, 3000)
  } catch (e: any) {
    thumbnailError.value = e.message ?? 'サムネイルの保存に失敗しました'
  } finally {
    thumbnailSaving.value = false
  }
}

const thumbnailDeleting = ref(false)

const handleDeleteThumbnail = async () => {
  if (!pinnedPostId.value || thumbnailDeleting.value) return
  if (!confirm('ピン留め投稿を削除しますか？この操作は取り消せません。')) return
  thumbnailDeleting.value = true
  thumbnailError.value = ''
  try {
    await unpinAndDeletePost(spaceId.value, pinnedPostId.value)
    pinnedPostId.value = ''
    thumbnailContent.value = ''
  } catch (e: any) {
    thumbnailError.value = e.message ?? 'ピン留め投稿の削除に失敗しました'
  } finally {
    thumbnailDeleting.value = false
  }
}

onMounted(async () => {
  try {
    const [s, , events] = await Promise.all([
      fetchSpace(spaceId.value), ensureGroupLabelsLoaded(),
      fetchEvents().catch(() => [] as EventSummary[]),
    ])
    meetingEvents.value = events.filter(e => e.category === 'meeting')
    if (s) {
      form.value = {
        name:          s.name,
        description:   s.description ?? '',
        type:          s.type,
        headerImage:   s.headerImage ?? '',
        minTitleLevel: s.minTitleLevel ?? '',
        linkedEventId: s.linkedEventId ?? '',
      }
      isLinkedToEvent.value = !!s.linkedEventId
      if (s.pinnedPostId) {
        pinnedPostId.value = s.pinnedPostId
        const post = await fetchPost(spaceId.value, s.pinnedPostId)
        if (post) thumbnailContent.value = post.content
      }
    }
  } catch (e: any) {
    error.value = e.message ?? 'スペース情報の取得に失敗しました'
  } finally {
    loading.value = false
  }
})

// ── 危険な操作: スペース内の投稿をすべて削除（システム管理者のみ） ──────
// 活動報告スペースの内容をリセットしたい場合等に使用する。誤操作防止のため、
// スペース名を入力させてから実行する（投稿本文・コメント・リアクションは
// 削除後は復元できない）
const showDeleteAllConfirm = ref(false)
const deleteAllConfirmText = ref('')
const deletingAll = ref(false)
const deleteAllError = ref('')
const deleteAllDone = ref(false)
const deletedPostCount = ref(0)

const handleDeleteAllPosts = async () => {
  if (deleteAllConfirmText.value !== form.value.name || deletingAll.value) return
  deletingAll.value = true
  deleteAllError.value = ''
  try {
    deletedPostCount.value = await deleteAllPostsInSpace(spaceId.value)
    deleteAllDone.value = true
    showDeleteAllConfirm.value = false
    deleteAllConfirmText.value = ''
  } catch (e: any) {
    deleteAllError.value = e.message ?? '投稿の削除に失敗しました'
  } finally {
    deletingAll.value = false
  }
}

const handleSave = async () => {
  saving.value = true
  error.value = ''
  saved.value = false
  try {
    // stripUndefinedはundefinedのみ除外するため、解除時も確実に上書きできるよう空文字を送る
    await updateSpace(spaceId.value, {
      name:          form.value.name,
      description:   form.value.description,
      type:          form.value.type as SpaceForm['type'],
      headerImage:   form.value.headerImage,
      minTitleLevel: form.value.minTitleLevel || '',
      linkedEventId: canLinkToEvent.value && isLinkedToEvent.value ? (form.value.linkedEventId || '') : '',
    })
    saved.value = true
    setTimeout(() => { saved.value = false }, 3000)
  } catch (e: any) {
    error.value = e.message ?? '保存に失敗しました'
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <div class="p-4 md:p-6 max-w-2xl mx-auto space-y-5">

    <!-- パンくず -->
    <div class="flex items-center gap-2 text-sm text-gray-400">
      <NuxtLink to="/portal">活動報告</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <NuxtLink :to="`/portal/spaces/${spaceId}`">{{ form.name }}</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <span class="text-gray-600">設定</span>
    </div>

    <h1 class="text-xl font-bold text-gray-900">スペース管理</h1>

    <!-- 保存完了メッセージ -->
    <div v-if="saved" class="flex items-center gap-2 bg-green-50 border border-green-200 rounded-lg px-4 py-3 text-sm text-green-700">
      <Icon name="heroicons:check-circle" class="h-4 w-4 shrink-0" />
      設定を保存しました
    </div>
    <div v-if="error" class="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">
      <Icon name="heroicons:exclamation-circle" class="h-4 w-4 shrink-0" />
      {{ error }}
    </div>

    <!-- 読み込み中 -->
    <div v-if="loading" class="card p-12 text-center">
      <Icon name="heroicons:arrow-path" class="h-8 w-8 text-gray-300 mx-auto mb-2 animate-spin" />
      <p class="text-sm text-gray-400">読み込み中...</p>
    </div>

    <template v-else>
      <!-- 基本設定 -->
      <form class="card p-6 space-y-5" @submit.prevent="handleSave">
        <h2 class="font-semibold text-gray-900">基本情報</h2>

        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">スペース名 <span class="text-red-500">*</span></label>
          <input v-model="form.name" type="text" class="input-field" required />
        </div>

        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">説明</label>
          <RichTextEditor v-model="form.description" placeholder="スペースの説明を入力してください（画像・リンクも配置できます）" class="min-h-[120px]" />
        </div>

        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">スペース種別</label>
          <select v-model="form.type" class="input-field">
            <option value="report">報告・連絡</option>
            <option value="board">理事会</option>
            <option value="kumiai">組合</option>
            <option value="event">イベント</option>
            <option value="group">グループ</option>
            <option value="meeting">数字会議</option>
            <option value="other">その他</option>
          </select>
        </div>

        <!-- カレンダー連動（種別「組合」「数字会議」のみ） -->
        <div v-if="canLinkToEvent" class="rounded-lg border border-gray-200 p-4 space-y-3">
          <label class="flex items-center gap-2 text-sm font-medium text-gray-700">
            <input v-model="isLinkedToEvent" type="checkbox" class="h-4 w-4 rounded text-primary-600" />
            カレンダーの会議と連動する
          </label>
          <p class="text-xs text-gray-400">
            連動すると、このスペースで対象の会議の議事録（過去分すべて）を閲覧できるようになります。
          </p>
          <div v-if="isLinkedToEvent" class="space-y-2">
            <label class="block text-sm font-medium text-gray-700 mb-1.5">連動する会議</label>
            <select v-model="form.linkedEventId" class="input-field">
              <option value="">選択してください</option>
              <option v-for="ev in meetingEvents" :key="ev.id" :value="ev.id">{{ ev.title }}</option>
            </select>

            <!-- 連動先の会議カレンダーがまだ無い場合、その場で作成できる -->
            <div v-if="!showNewEventForm">
              <p v-if="meetingEvents.length === 0" class="text-xs text-gray-400">
                種別「会議」のイベントがまだありません。
              </p>
              <button type="button" class="text-xs text-primary-600 hover:underline mt-1 flex items-center gap-1" @click="openNewEventForm">
                <Icon name="heroicons:plus" class="h-3.5 w-3.5" />
                新しい会議カレンダーを作成する
              </button>
            </div>
            <div v-else class="rounded-lg bg-gray-50 border border-gray-200 p-3 space-y-2">
              <div>
                <label class="block text-xs font-medium text-gray-700 mb-1">会議名</label>
                <input v-model="newEventTitle" type="text" class="input-field text-sm" placeholder="例: 第1組合 理事会" />
              </div>
              <div>
                <label class="block text-xs font-medium text-gray-700 mb-1">初回の開催日時</label>
                <input v-model="newEventStartAt" type="datetime-local" class="input-field text-sm" />
              </div>

              <!-- 繰り返し設定 -->
              <div class="rounded-lg bg-sky-50 border border-sky-100 p-3 space-y-3">
                <label class="flex items-center gap-2 cursor-pointer">
                  <input v-model="recurrenceEnabled" type="checkbox" class="h-4 w-4 rounded text-primary-600" />
                  <span class="text-sm font-medium text-gray-700">繰り返しを行う</span>
                </label>

                <div v-if="recurrenceEnabled" class="space-y-3 pl-6">
                  <div class="flex items-center gap-2 flex-wrap text-sm text-gray-600">
                    <span>毎</span>
                    <input v-model.number="recurrenceInterval" type="number" min="1" class="input-field w-16 py-1 text-sm text-center" />
                    <select v-model="recurrenceFrequency" class="input-field w-auto py-1 text-sm">
                      <option value="weekly">週間ごと</option>
                      <option value="monthly">ヶ月ごと</option>
                    </select>
                  </div>

                  <div v-if="recurrenceFrequency === 'weekly'" class="flex items-center gap-1.5 flex-wrap">
                    <button
                      v-for="(label, day) in WEEKDAY_LABELS"
                      :key="day"
                      type="button"
                      class="h-8 w-8 rounded-full text-xs font-medium transition"
                      :class="recurrenceWeekdays.includes(day)
                        ? 'bg-primary-600 text-white'
                        : 'bg-white border border-gray-200 text-gray-500 hover:bg-gray-50'"
                      @click="toggleRecurrenceWeekday(day)"
                    >{{ label }}</button>
                  </div>
                  <p v-else class="text-xs text-gray-500">
                    開始日と同じ日付（毎月{{ newEventStartAt ? new Date(newEventStartAt).getDate() : '◯' }}日）に繰り返します
                  </p>

                  <div>
                    <label class="block text-xs font-medium text-gray-500 mb-1">繰り返しの終了日（任意）</label>
                    <input v-model="recurrenceEndDate" type="date" class="input-field text-sm py-1.5 w-auto" />
                  </div>
                </div>
              </div>

              <p class="text-xs text-gray-400">場所・説明等の詳細は、作成後にカレンダー側の編集画面から行えます。</p>
              <p v-if="newEventError" class="text-xs text-red-500">{{ newEventError }}</p>
              <div class="flex items-center justify-end gap-2 pt-1">
                <button type="button" class="text-xs text-gray-400 hover:text-gray-600" @click="showNewEventForm = false">キャンセル</button>
                <button
                  type="button"
                  class="btn-primary text-xs !py-1.5"
                  :disabled="!newEventTitle.trim() || !newEventStartAt || creatingEvent"
                  @click="handleCreateMeetingEvent"
                >
                  <Icon v-if="creatingEvent" name="heroicons:arrow-path" class="h-3.5 w-3.5 animate-spin mr-1" />
                  作成して連動する
                </button>
              </div>
            </div>
          </div>
        </div>

        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">閲覧条件</label>
          <p class="text-xs text-gray-400 mb-2">指定したタイトル以上の方のみ閲覧できます（システム管理者は常に閲覧可能）</p>
          <select v-model="form.minTitleLevel" class="input-field">
            <option value="">制限なし（メンバー設定のみで判定）</option>
            <option v-for="t in TITLE_OPTIONS" :key="t" :value="t">{{ t }}以上</option>
          </select>
        </div>

        <!-- ヘッダー画像（アイコン画像を兼ねる） -->
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">ヘッダー画像</label>
          <p class="text-xs text-gray-400 mb-2">スペースページ上部のカバー画像として表示され、一覧でのアイコン画像としても使用されます</p>
          <div v-if="form.headerImage" class="relative w-full h-28 rounded-lg overflow-hidden border border-gray-200">
            <img :src="form.headerImage" alt="ヘッダープレビュー" class="w-full h-full object-cover" />
            <button
              type="button"
              class="absolute top-1.5 right-1.5 rounded-full bg-black/50 p-1 text-white hover:bg-black/70 transition"
              @click="removeImage"
            >
              <Icon name="heroicons:x-mark" class="h-4 w-4" />
            </button>
          </div>
          <div v-else-if="uploadingImage" class="flex items-center justify-center rounded-lg border-2 border-dashed border-primary-200 bg-primary-50 p-6 text-sm text-primary-500">
            <Icon name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1.5" />
            アップロード中...
          </div>
          <div v-else class="flex items-center justify-center rounded-lg border-2 border-dashed border-gray-200 p-6 text-sm text-gray-400 hover:border-primary-300 transition">
            <label class="cursor-pointer flex flex-col items-center gap-1 w-full">
              <Icon name="heroicons:photo" class="h-6 w-6" />
              画像を選択
              <input ref="imageInputRef" type="file" accept="image/jpeg,image/png" class="hidden" @change="handleImageSelect" />
            </label>
          </div>
          <p v-if="imageError" class="text-xs text-red-500 mt-1">{{ imageError }}</p>
        </div>

        <div class="flex justify-end">
          <button type="submit" class="btn-primary" :disabled="saving">
            <Icon v-if="saving" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1" />
            {{ saving ? '保存中...' : '変更を保存する' }}
          </button>
        </div>
      </form>

      <!-- サムネイル（ピン留め投稿） -->
      <div class="card p-6 space-y-4">
        <div>
          <h2 class="font-semibold text-gray-900">サムネイル（ピン留め投稿）</h2>
          <p class="text-xs text-gray-400 mt-0.5">スペースの先頭に固定表示される投稿です。画像やリンクも配置できます。</p>
        </div>

        <div v-if="thumbnailSaved" class="flex items-center gap-2 bg-green-50 border border-green-200 rounded-lg px-4 py-3 text-sm text-green-700">
          <Icon name="heroicons:check-circle" class="h-4 w-4 shrink-0" />
          サムネイルを保存しました
        </div>
        <div v-if="thumbnailError" class="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">
          <Icon name="heroicons:exclamation-circle" class="h-4 w-4 shrink-0" />
          {{ thumbnailError }}
        </div>

        <RichTextEditor v-model="thumbnailContent" placeholder="ピン留めする内容を入力してください..." class="min-h-[140px]" upload-path-prefix="richtext/posts" />

        <div class="flex justify-end gap-2">
          <button
            v-if="pinnedPostId"
            type="button"
            class="rounded-lg border border-red-300 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 transition disabled:opacity-50"
            :disabled="thumbnailDeleting"
            @click="handleDeleteThumbnail"
          >
            <Icon v-if="thumbnailDeleting" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1 inline" />
            削除する
          </button>
          <button
            type="button"
            class="btn-primary"
            :disabled="!thumbnailContent.trim() || thumbnailSaving"
            @click="handleSaveThumbnail"
          >
            <Icon v-if="thumbnailSaving" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1" />
            サムネイルを保存する
          </button>
        </div>
      </div>

      <!-- 危険な操作（システム管理者のみ） -->
      <div v-if="isSystemAdmin" class="card p-6 space-y-4 border border-red-200">
        <div>
          <h2 class="font-semibold text-red-700">危険な操作</h2>
          <p class="text-xs text-gray-400 mt-0.5">このスペースの投稿をすべて削除します（スペース自体は残ります）。コメント・リアクションも含めて元に戻せません。</p>
        </div>

        <div v-if="deleteAllDone" class="flex items-center gap-2 bg-green-50 border border-green-200 rounded-lg px-4 py-3 text-sm text-green-700">
          <Icon name="heroicons:check-circle" class="h-4 w-4 shrink-0" />
          {{ deletedPostCount }}件の投稿を削除しました
        </div>
        <div v-if="deleteAllError" class="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">
          <Icon name="heroicons:exclamation-circle" class="h-4 w-4 shrink-0" />
          {{ deleteAllError }}
        </div>

        <button
          v-if="!showDeleteAllConfirm"
          type="button"
          class="rounded-lg border border-red-300 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50 transition"
          @click="showDeleteAllConfirm = true; deleteAllDone = false"
        >
          <Icon name="heroicons:trash" class="h-4 w-4 inline mr-1" />
          すべての投稿を削除する
        </button>

        <div v-else class="space-y-3 rounded-lg bg-red-50 border border-red-200 p-4">
          <p class="text-sm text-red-700">
            本当に削除しますか？この操作は取り消せません。確認のため、スペース名「<strong>{{ form.name }}</strong>」を入力してください。
          </p>
          <input v-model="deleteAllConfirmText" type="text" class="input-field" :placeholder="form.name" />
          <div class="flex justify-end gap-2">
            <button type="button" class="btn-secondary text-sm" :disabled="deletingAll" @click="showDeleteAllConfirm = false; deleteAllConfirmText = ''">
              キャンセル
            </button>
            <button
              type="button"
              class="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700 transition disabled:opacity-50"
              :disabled="deleteAllConfirmText !== form.name || deletingAll"
              @click="handleDeleteAllPosts"
            >
              <Icon v-if="deletingAll" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1 inline" />
              {{ deletingAll ? '削除中...' : '完全に削除する' }}
            </button>
          </div>
        </div>
      </div>
    </template>

  </div>
</template>
