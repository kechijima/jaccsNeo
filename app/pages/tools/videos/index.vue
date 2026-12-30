<script setup lang="ts">
import { useVideos } from '~/composables/useVideos'
import { useVisibilityScope } from '~/composables/useVisibilityScope'
import type { ManagedVideo, VideoCategory } from '~/types/tools'
import { VIDEO_CATEGORY_OPTIONS } from '~/types/tools'
import { TITLE_OPTIONS } from '~/types/user'

definePageMeta({ middleware: ['auth'] })

const { fetchVideos, createVideo, updateVideo, deleteVideo } = useVideos()
const { groups, specialTeams, ensureLoaded: ensureScopeOptionsLoaded, groupLabel } = useVisibilityScope()
const { isSystemAdmin } = usePermission()

const loading = ref(true)
const loadError = ref('')
const videos = ref<ManagedVideo[]>([])

// Vimeoはiframeへの埋め込み（ドメイン許可制限）と、vimeo.com上の視聴ページ
// （vimeo.com/{id}、「Hide from vimeo.com」等）への直接アクセスがそれぞれ別の
// プライバシー制限を受けることがあり、前者が原因だと「プライバシー設定のため
// 再生できません」、後者が原因だと「ページが見つかりません」になる。一方、
// 動画のプレーヤーURL自体（player.vimeo.com/video/{id}、CSVインポート時に
// 保存されているURLそのもの）は、iframe埋め込みではなくブラウザで直接開けば
// 再生できることを確認済みのため、フォールバックリンクはvimeo.com/{id}へ変換せず、
// 保存されているURLをそのまま新しいタブで開くようにする
const vimeoId = (url: string): string | null => url.match(/vimeo\.com\/(?:video\/)?(\d+)/)?.[1] ?? null
const youtubeId = (url: string): string | null =>
  url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]+)/)?.[1] ?? null

// ── サムネイル表示・クリックで再生 ──────────────────────────────────────
// 一覧の動画を全件iframe埋め込みのままにすると、件数が増えるほど画面が重くなるため、
// 既定では軽量なサムネイル画像のみを表示し、クリックしたものだけiframeで再生する
const playingIds = ref<Set<string>>(new Set())
const startPlaying = (id: string) => { playingIds.value = new Set(playingIds.value).add(id) }

// Vimeoはサムネイル画像のURLを動画IDから直接組み立てられないため、公開oEmbed API
// （APIキー不要）から取得する。YouTubeはURLパターンが決まっているため即座に組み立てられる
const vimeoThumbnails = ref<Record<string, string>>({})
const loadVimeoThumbnail = async (v: ManagedVideo) => {
  const id = vimeoId(v.url)
  if (!id || vimeoThumbnails.value[v.id]) return
  try {
    const res = await fetch(`https://vimeo.com/api/oembed.json?url=${encodeURIComponent(v.url)}`)
    if (!res.ok) return
    const data = await res.json()
    if (data.thumbnail_url) vimeoThumbnails.value = { ...vimeoThumbnails.value, [v.id]: data.thumbnail_url }
  } catch {
    // 取得失敗時はプレースホルダー表示にフォールバックする
  }
}

const thumbnailUrl = (v: ManagedVideo): string | null => {
  const yid = youtubeId(v.url)
  if (yid) return `https://img.youtube.com/vi/${yid}/hqdefault.jpg`
  return vimeoThumbnails.value[v.id] ?? null
}

const load = async () => {
  loading.value = true
  try {
    videos.value = await fetchVideos()
    // サムネイル取得（Vimeoのみ、oEmbed経由）は画面表示をブロックしない
    videos.value.filter(v => vimeoId(v.url)).forEach(loadVimeoThumbnail)
  } catch (e: any) {
    loadError.value = e.message ?? '動画の取得に失敗しました'
  } finally {
    loading.value = false
  }
}
onMounted(() => {
  load()
  // 管理者は一覧カードにも公開範囲のラベルを表示するため、フォームを開く前から読み込んでおく
  if (isSystemAdmin.value) ensureScopeOptionsLoaded()
})

// ── 絞り込み（動画種別・ワード検索） ──────────────────────────────────
const filterCategory = ref<VideoCategory | ''>('')
const searchQuery = ref('')
const filteredVideos = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return videos.value.filter((v) => {
    if (filterCategory.value && v.category !== filterCategory.value) return false
    if (q && !v.title.toLowerCase().includes(q) && !(v.description ?? '').toLowerCase().includes(q) && !(v.genre ?? '').toLowerCase().includes(q)) return false
    return true
  })
})

// YouTubeの通常URL・短縮URLを埋め込み用URLに変換する（それ以外はそのままiframeに渡す）
const toEmbedUrl = (url: string): string => {
  const watchMatch = url.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/)([\w-]+)/)
  if (watchMatch) return `https://www.youtube.com/embed/${watchMatch[1]}`
  return url
}

// ── 動画の追加・編集（管理者のみ。編集では公開範囲等の「権限」設定も変更できる） ──
const showForm = ref(false)
const editingId = ref('')
const formTitle = ref('')
const formDescription = ref('')
const formUrl = ref('')
const formCategory = ref<VideoCategory | ''>('')
const formGenre = ref('')
const formVisibleGroupIds = ref<string[]>([])
const formMinTitleLevel = ref('')
const submitting = ref(false)

const resetForm = () => {
  editingId.value = ''
  formTitle.value = ''
  formDescription.value = ''
  formUrl.value = ''
  formCategory.value = ''
  formGenre.value = ''
  formVisibleGroupIds.value = []
  formMinTitleLevel.value = ''
}

const openForm = async () => {
  await ensureScopeOptionsLoaded()
  resetForm()
  showForm.value = true
}

const openEditForm = async (v: ManagedVideo) => {
  await ensureScopeOptionsLoaded()
  editingId.value = v.id
  formTitle.value = v.title
  formDescription.value = v.description ?? ''
  formUrl.value = v.url
  formCategory.value = v.category ?? ''
  formGenre.value = v.genre ?? ''
  formVisibleGroupIds.value = [...(v.visibleGroupIds ?? [])]
  formMinTitleLevel.value = v.minTitleLevel ?? ''
  showForm.value = true
}

const toggleVisibleGroup = (id: string) => {
  formVisibleGroupIds.value = formVisibleGroupIds.value.includes(id)
    ? formVisibleGroupIds.value.filter(g => g !== id)
    : [...formVisibleGroupIds.value, id]
}

const submitVideo = async () => {
  if (!formTitle.value.trim() || !formUrl.value.trim() || submitting.value) return
  submitting.value = true
  try {
    const form = {
      title: formTitle.value.trim(),
      description: formDescription.value.trim() || undefined,
      url: formUrl.value.trim(),
      category: formCategory.value || undefined,
      genre: formGenre.value.trim() || undefined,
      visibleGroupIds: formVisibleGroupIds.value,
      minTitleLevel: formMinTitleLevel.value || undefined,
    }
    if (editingId.value) {
      await updateVideo(editingId.value, form)
    } else {
      await createVideo(form)
    }
    resetForm()
    showForm.value = false
    await load()
  } finally {
    submitting.value = false
  }
}

const removeVideo = async (id: string) => {
  if (!confirm('この動画を削除しますか？')) return
  await deleteVideo(id)
  videos.value = videos.value.filter(v => v.id !== id)
}
</script>

<template>
  <div class="p-4 md:p-6 max-w-4xl mx-auto space-y-5">

    <div class="flex items-center gap-2 text-sm text-gray-400">
      <NuxtLink to="/tools">業務ツールアプリ</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <span class="text-gray-600">動画管理</span>
    </div>

    <div class="flex items-start justify-between gap-3">
      <div>
        <h1 class="text-xl font-bold text-gray-900">動画管理</h1>
      </div>
      <div v-if="isSystemAdmin && !showForm" class="flex items-center gap-2 shrink-0">
        <NuxtLink to="/tools/videos/import" class="btn-secondary text-sm flex items-center gap-1.5">
          <Icon name="heroicons:arrow-up-tray" class="h-4 w-4" />
          CSVインポート
        </NuxtLink>
        <button type="button" class="btn-primary text-sm" @click="openForm">
          <Icon name="heroicons:plus" class="h-4 w-4" />
          動画を追加
        </button>
      </div>
    </div>

    <!-- 新規登録フォーム -->
    <div v-if="showForm" class="card p-5 space-y-3">
      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1">タイトル</label>
        <input v-model="formTitle" type="text" class="input-field" placeholder="タイトルを入力" />
      </div>
      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1">説明（任意）</label>
        <textarea v-model="formDescription" rows="2" class="input-field" placeholder="説明を入力" />
      </div>
      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1">動画URL（YouTube等）</label>
        <input v-model="formUrl" type="url" class="input-field" placeholder="https://www.youtube.com/watch?v=..." />
      </div>
      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1">動画種別（任意）</label>
        <select v-model="formCategory" class="input-field">
          <option value="">未設定</option>
          <option v-for="c in VIDEO_CATEGORY_OPTIONS" :key="c" :value="c">{{ c }}</option>
        </select>
      </div>
      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1">動画ジャンル（任意）</label>
        <input v-model="formGenre" type="text" class="input-field" placeholder="例: 研修、商品説明" />
      </div>
      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1">公開範囲（グループ・専門チーム）</label>
        <p class="text-xs text-gray-400 mb-2">未選択の場合は全員に公開されます</p>
        <div class="flex flex-wrap gap-2">
          <label
            v-for="g in groups"
            :key="g.id"
            class="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm cursor-pointer transition"
            :class="formVisibleGroupIds.includes(g.id) ? 'border-primary-300 bg-primary-50 text-primary-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'"
          >
            <input type="checkbox" class="hidden" :checked="formVisibleGroupIds.includes(g.id)" @change="toggleVisibleGroup(g.id)" />
            {{ g.name }}
          </label>
          <label
            v-for="t in specialTeams"
            :key="t.id"
            class="flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-sm cursor-pointer transition"
            :class="formVisibleGroupIds.includes(`team:${t.id}`) ? 'border-primary-300 bg-primary-50 text-primary-700' : 'border-gray-200 text-gray-600 hover:bg-gray-50'"
          >
            <input type="checkbox" class="hidden" :checked="formVisibleGroupIds.includes(`team:${t.id}`)" @change="toggleVisibleGroup(`team:${t.id}`)" />
            {{ t.name }}
          </label>
        </div>
      </div>
      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1">視聴に必要な最低タイトル（任意）</label>
        <select v-model="formMinTitleLevel" class="input-field">
          <option value="">制限なし</option>
          <option v-for="t in TITLE_OPTIONS" :key="t" :value="t">{{ t }}以上</option>
        </select>
      </div>
      <div class="flex justify-end gap-2">
        <button type="button" class="btn-secondary text-sm" @click="showForm = false">キャンセル</button>
        <button
          type="button"
          class="btn-primary text-sm"
          :disabled="!formTitle.trim() || !formUrl.trim() || submitting"
          @click="submitVideo"
        >
          <Icon v-if="submitting" name="heroicons:arrow-path" class="h-3.5 w-3.5 animate-spin mr-1" />
          {{ editingId ? '更新する' : '登録する' }}
        </button>
      </div>
    </div>

    <!-- 絞り込み -->
    <div v-if="!loading && !loadError && videos.length > 0" class="flex items-center gap-2 flex-wrap">
      <div class="relative flex-1 min-w-[180px]">
        <Icon name="heroicons:magnifying-glass" class="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
        <input v-model="searchQuery" type="search" placeholder="タイトル・説明・ジャンルで検索..." class="input-field pl-9 text-sm" />
      </div>
      <select v-model="filterCategory" class="input-field w-auto shrink-0 text-sm">
        <option value="">動画種別: すべて</option>
        <option v-for="c in VIDEO_CATEGORY_OPTIONS" :key="c" :value="c">{{ c }}</option>
      </select>
    </div>

    <div v-if="loading" class="card p-12 text-center">
      <Icon name="heroicons:arrow-path" class="h-8 w-8 text-gray-300 mx-auto mb-2 animate-spin" />
      <p class="text-sm text-gray-400">読み込み中...</p>
    </div>

    <div v-else-if="loadError" class="card p-12 text-center">
      <p class="text-sm text-red-500">{{ loadError }}</p>
    </div>

    <div v-else-if="videos.length === 0" class="card p-12 text-center">
      <Icon name="heroicons:play-circle" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
      <p class="text-sm text-gray-400">動画はまだありません</p>
    </div>

    <div v-else-if="filteredVideos.length === 0" class="card p-12 text-center">
      <Icon name="heroicons:magnifying-glass" class="h-10 w-10 text-gray-200 mx-auto mb-2" />
      <p class="text-sm text-gray-400">条件に一致する動画が見つかりませんでした</p>
    </div>

    <div v-else class="grid md:grid-cols-2 gap-4">
      <div v-for="v in filteredVideos" :key="v.id" class="card overflow-hidden">
        <div class="aspect-video bg-black relative">
          <iframe v-if="playingIds.has(v.id)" :src="toEmbedUrl(v.url)" class="w-full h-full" allowfullscreen frameborder="0" />
          <button v-else type="button" class="group block w-full h-full" @click="startPlaying(v.id)">
            <img v-if="thumbnailUrl(v)" :src="thumbnailUrl(v)!" :alt="v.title" class="w-full h-full object-cover" loading="lazy" />
            <div v-else class="w-full h-full flex items-center justify-center bg-gray-800">
              <Icon name="heroicons:play-circle" class="h-10 w-10 text-gray-500" />
            </div>
            <div class="absolute inset-0 flex items-center justify-center bg-black/10 group-hover:bg-black/30 transition">
              <span class="flex h-12 w-12 items-center justify-center rounded-full bg-white/90 shadow-lg">
                <Icon name="heroicons:play-solid" class="h-5 w-5 text-primary-600 ml-0.5" />
              </span>
            </div>
          </button>
        </div>
        <!-- 上のiframe埋め込みが失敗する動画でも、保存されているプレーヤーURL自体を
             ブラウザで直接開けば再生できることがあるため、代替手段として併記する -->
        <a
          v-if="playingIds.has(v.id) && vimeoId(v.url)"
          :href="v.url"
          target="_blank"
          rel="noopener"
          class="block px-4 py-1.5 text-xs text-primary-600 hover:underline bg-gray-50 border-t border-gray-100"
        >
          再生できない場合はこちら（Vimeoで直接開く）
        </a>
        <div class="p-4">
          <div class="flex items-start justify-between gap-2">
            <p class="font-semibold text-gray-900 text-sm">{{ v.title }}</p>
            <div v-if="isSystemAdmin" class="flex items-center gap-1 shrink-0">
              <button type="button" class="text-gray-300 hover:text-primary-600 transition" @click="openEditForm(v)">
                <Icon name="heroicons:pencil-square" class="h-4 w-4" />
              </button>
              <button type="button" class="text-gray-300 hover:text-red-500 transition" @click="removeVideo(v.id)">
                <Icon name="heroicons:trash" class="h-4 w-4" />
              </button>
            </div>
          </div>
          <div class="flex items-center gap-1.5 mt-1">
            <span v-if="v.category" class="inline-block rounded-full bg-primary-50 px-2 py-0.5 text-xs text-primary-700">{{ v.category }}</span>
            <span v-if="v.genre" class="inline-block rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-500">{{ v.genre }}</span>
          </div>
          <p v-if="v.description" class="text-sm text-gray-500 mt-1 whitespace-pre-line">{{ v.description }}</p>
          <p v-if="isSystemAdmin && ((v.visibleGroupIds?.length ?? 0) > 0 || v.minTitleLevel)" class="text-xs text-gray-400 mt-1.5">
            公開範囲:
            <span v-if="(v.visibleGroupIds?.length ?? 0) > 0">{{ v.visibleGroupIds!.map(groupLabel).join('・') }}</span>
            <span v-else>全体</span>
            <span v-if="v.minTitleLevel">（{{ v.minTitleLevel }}以上）</span>
          </p>
        </div>
      </div>
    </div>

  </div>
</template>
