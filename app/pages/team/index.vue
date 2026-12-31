<script setup lang="ts">
import { useTeamStats } from '~/composables/useTeamStats'
import type { FpRankingRow, GroupMemberStat } from '~/composables/useTeamStats'

definePageMeta({ middleware: ['auth'] })

const { canViewGlobalDashboard } = usePermission()

const currentMonth = new Date().toLocaleDateString('ja-JP', { year: 'numeric', month: 'long' })

const { loading: statsLoading, groupStats, serviceRanking, fpRanking, monthlyTrend, load: loadTeamStats, myStats, myStatsLoading, loadMyStats } = useTeamStats()

// トップレベルawaitにすると取得が終わるまでページ全体の描画がブロックされ、
// 読み込み中であることが画面上に一切表示されない（＝体感的に固まって見える）ため、
// awaitせずに呼び出し、読み込み中はstatsLoading/myStatsLoadingを見てスピナーを表示する
const loadError = ref('')
const runLoad = async () => {
  try {
    if (canViewGlobalDashboard.value) {
      await loadTeamStats()
    } else {
      await loadMyStats()
    }
  } catch (e) {
    console.error('チーム統計の取得に失敗しました', e)
    const msg = e instanceof Error ? e.message : String(e)
    loadError.value = /requires an? .*index/i.test(msg)
      ? '集計に必要なデータベースの設定（インデックス）がまだ反映されていない可能性があります。時間をおいて再度お試しください。'
      : `データの取得に失敗しました。時間をおいて再度お試しください。（詳細: ${msg}）`
  }
}
runLoad()

const fpRankingWithBadge = computed(() =>
  fpRanking.value.map((fp, i) => ({
    ...fp,
    rank:  i + 1,
    badge: i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : '',
  })),
)

const maxServicePostCount = computed(() => Math.max(1, ...serviceRanking.value.map(s => s.postCount)))

// グループごとの「誰が何件なのか」内訳の開閉状態
const expandedGroups = ref<Record<string, boolean>>({})
const toggleGroupMembers = (gid: string) => {
  expandedGroups.value[gid] = !expandedGroups.value[gid]
}

// メンバー内訳を指標ごとに「件数の多い順」で並び替える。地方紹介数は今月
// 登録がなかった人まで表示すると埋もれてしまうため、1件以上の人だけを表示する
const byNewPersonalData = (members: GroupMemberStat[]) =>
  [...members].sort((a, b) => b.newPersonalData - a.newPersonalData)
const byReferralCount = (members: GroupMemberStat[]) =>
  members.filter(m => m.referralCount > 0).sort((a, b) => b.referralCount - a.referralCount)
const byActivityReports = (members: GroupMemberStat[]) =>
  [...members].sort((a, b) => b.activityReports - a.activityReports)

// 個人KPI（一般FP。当月の実績をFirestoreの実データから集計したもの）
const myKpis = computed(() => [
  { label: '今月の活動数',   value: myStats.value.activityCount, unit: '件', icon: 'heroicons:clipboard-document-list', color: 'bg-blue-50 text-blue-700' },
  { label: '今月の成約数',   value: myStats.value.contractCount, unit: '件', icon: 'heroicons:trophy',                  color: 'bg-green-50 text-green-700' },
  { label: '今月の紹介獲得', value: myStats.value.referralCount, unit: '件', icon: 'heroicons:share',                   color: 'bg-amber-50 text-amber-700' },
])

// ── FP詳細スライドオーバー ────────────────────────────────────────────
const selectedFp = ref<(FpRankingRow & { rank: number; badge: string }) | null>(null)

// ── 新規顧客獲得推移グラフ（直近6ヶ月・グループ別、実データ集計） ────────
const maxTotal = computed(() => Math.max(1, ...monthlyTrend.value.map(m => m.total)))
</script>

<template>
  <div class="p-4 md:p-6 max-w-6xl mx-auto space-y-6">

    <!-- ヘッダー -->
    <div class="flex items-start justify-between gap-3">
      <div>
        <h1 class="text-xl md:text-2xl font-bold text-gray-900 flex items-center gap-2">
          <Icon name="heroicons:chart-bar" class="h-6 w-6 text-primary-600" />
          チームダッシュボード
        </h1>
        <p class="mt-1 text-sm text-gray-500">{{ currentMonth }}</p>
      </div>
    </div>

    <!-- エラー -->
    <div v-if="loadError" class="card p-12 text-center">
      <Icon name="heroicons:exclamation-triangle" class="h-10 w-10 text-amber-300 mx-auto mb-3" />
      <p class="text-sm text-gray-500">{{ loadError }}</p>
    </div>

    <!-- 読み込み中 -->
    <div v-else-if="canViewGlobalDashboard ? statsLoading : myStatsLoading" class="card p-12 text-center">
      <Icon name="heroicons:arrow-path" class="h-8 w-8 text-gray-300 mx-auto mb-2 animate-spin" />
      <p class="text-sm text-gray-400">読み込み中...</p>
    </div>

    <!-- 全体ダッシュボード -->
    <template v-else-if="canViewGlobalDashboard">

      <!-- グループ別KPI -->
      <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
        <div v-for="g in groupStats" :key="g.id" class="card p-5">
          <div class="flex items-center justify-between mb-4">
            <div class="flex items-center gap-3">
              <div class="h-3 w-3 rounded-full" :class="g.color" />
              <h2 class="font-semibold text-gray-900">{{ g.label }}</h2>
            </div>
            <span class="text-xs text-gray-400">{{ g.memberCount }}名</span>
          </div>
          <div class="grid grid-cols-2 gap-2 text-center mb-3">
            <div>
              <p class="text-2xl font-bold text-gray-900">{{ g.totalCustomers }}</p>
              <p class="text-xs text-gray-500">顧客情報数</p>
            </div>
            <div>
              <p class="text-2xl font-bold text-gray-900">{{ g.newPersonalData }}</p>
              <p class="text-xs text-gray-500">当月の新規登録</p>
            </div>
          </div>
          <div class="grid grid-cols-2 gap-2 text-center mb-3">
            <div>
              <p class="text-2xl font-bold text-gray-900">{{ g.referralCount }}</p>
              <p class="text-xs text-gray-500">当月の地方紹介数</p>
            </div>
            <div>
              <p class="text-2xl font-bold text-gray-900">{{ g.activityReports }}</p>
              <p class="text-xs text-gray-500">当月の活動報告</p>
            </div>
          </div>

          <button
            class="w-full flex items-center justify-center gap-1 text-xs text-primary-600 hover:text-primary-700 py-1.5 border-t border-gray-100"
            @click="toggleGroupMembers(g.id)"
          >
            {{ expandedGroups[g.id] ? '内訳を閉じる' : '内訳を見る（誰が何件か）' }}
            <Icon
              name="heroicons:chevron-down"
              class="h-3.5 w-3.5 transition-transform"
              :class="{ 'rotate-180': expandedGroups[g.id] }"
            />
          </button>

          <div v-if="expandedGroups[g.id]" class="mt-2 space-y-4">
            <p v-if="g.members.length === 0" class="text-xs text-gray-400 text-center py-2">メンバーがいません</p>

            <template v-else>
              <!-- 顧客情報の登録数 -->
              <div>
                <p class="text-[11px] font-semibold text-gray-400 mb-1.5">顧客情報の登録数（当月）</p>
                <div class="space-y-1">
                  <div
                    v-for="m in byNewPersonalData(g.members)"
                    :key="m.uid"
                    class="flex items-center justify-between text-xs rounded-lg px-2 py-1.5 bg-gray-50"
                  >
                    <span class="font-medium text-gray-700 truncate">{{ m.name }}</span>
                    <span class="text-gray-500 shrink-0 ml-2">{{ m.newPersonalData }}件</span>
                  </div>
                </div>
              </div>

              <!-- 地方紹介数（1件以上のみ表示） -->
              <div>
                <p class="text-[11px] font-semibold text-gray-400 mb-1.5">地方紹介数（当月）</p>
                <div v-if="byReferralCount(g.members).length === 0" class="text-xs text-gray-400 text-center py-2">
                  今月の登録はありません
                </div>
                <div v-else class="space-y-1">
                  <div
                    v-for="m in byReferralCount(g.members)"
                    :key="m.uid"
                    class="flex items-center justify-between text-xs rounded-lg px-2 py-1.5 bg-gray-50"
                  >
                    <span class="font-medium text-gray-700 truncate">{{ m.name }}</span>
                    <span class="text-gray-500 shrink-0 ml-2">{{ m.referralCount }}件</span>
                  </div>
                </div>
              </div>

              <!-- 活動報告投稿数 -->
              <div>
                <p class="text-[11px] font-semibold text-gray-400 mb-1.5">活動報告投稿数（当月）</p>
                <div class="space-y-1">
                  <div
                    v-for="m in byActivityReports(g.members)"
                    :key="m.uid"
                    class="flex items-center justify-between text-xs rounded-lg px-2 py-1.5 bg-gray-50"
                  >
                    <span class="font-medium text-gray-700 truncate">{{ m.name }}</span>
                    <span class="text-gray-500 shrink-0 ml-2">{{ m.activityReports }}件</span>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </div>
      </div>

      <!-- サービス別・FPランキング -->
      <div class="grid md:grid-cols-2 gap-5">

        <!-- サービス別登録数・成約数 -->
        <div class="card p-5">
          <h2 class="font-semibold text-gray-900 mb-4 flex items-center gap-2">
            <Icon name="heroicons:chart-bar" class="h-5 w-5 text-primary-600" />
            サービス別 登録数・成約数（今月）
          </h2>
          <div v-if="serviceRanking.length === 0" class="text-sm text-gray-400 text-center py-6">データがありません</div>
          <div v-else class="space-y-3">
            <div v-for="s in serviceRanking" :key="s.type" class="flex items-center gap-3">
              <span class="text-sm text-gray-600 w-20 shrink-0 truncate">{{ s.label }}</span>
              <div class="flex-1 bg-gray-100 rounded-full h-5 overflow-hidden relative">
                <div
                  class="h-full rounded-full bg-primary-400 flex items-center justify-end pr-2 transition-all"
                  :style="{ width: `${(s.postCount / maxServicePostCount) * 100}%` }"
                >
                  <span class="text-xs font-semibold text-white">{{ s.postCount }}</span>
                </div>
              </div>
              <span class="text-xs text-green-700 font-semibold w-16 text-right shrink-0">成約 {{ s.contractCount }}</span>
            </div>
          </div>
        </div>

        <!-- FPランキング -->
        <div class="card p-5">
          <h2 class="font-semibold text-gray-900 mb-4 flex items-center gap-2">
            <Icon name="heroicons:trophy" class="h-5 w-5 text-amber-500" />
            未来設計士別 生命保険成約件数ランキング（今月）
          </h2>
          <div v-if="fpRankingWithBadge.length === 0" class="text-sm text-gray-400 text-center py-6">今月の成約はまだありません</div>
          <div v-else class="space-y-2">
            <div
              v-for="fp in fpRankingWithBadge"
              :key="fp.rank"
              class="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-gray-50 cursor-pointer transition group"
              @click="selectedFp = fp"
            >
              <span class="w-6 text-center text-sm font-bold text-gray-400 shrink-0">
                {{ fp.badge || fp.rank }}
              </span>
              <div class="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-indigo-100 text-indigo-700 font-semibold text-sm">
                {{ fp.name.charAt(0) }}
              </div>
              <div class="flex-1 min-w-0">
                <p class="text-sm font-medium text-gray-900 group-hover:text-primary-600 transition-colors">{{ fp.name }}</p>
                <p class="text-xs text-gray-400">{{ [fp.groupLabel, fp.position].filter(Boolean).join(' · ') || '—' }}</p>
              </div>
              <div class="text-right shrink-0">
                <p class="text-sm font-bold text-gray-700">{{ fp.contracts }}件</p>
              </div>
              <Icon name="heroicons:chevron-right" class="h-4 w-4 text-gray-300 group-hover:text-primary-400 transition shrink-0" />
            </div>
          </div>
        </div>

      </div>

      <!-- 新規顧客獲得数推移（CSSバーチャート） -->
      <div class="card p-5">
        <h2 class="font-semibold text-gray-900 mb-5 flex items-center gap-2">
          <Icon name="heroicons:arrow-trending-up" class="h-5 w-5 text-primary-600" />
          新規顧客獲得数推移（6ヶ月）
        </h2>

        <!-- 凡例 -->
        <div v-if="groupStats.length > 0" class="flex items-center gap-5 mb-4 text-xs text-gray-500 flex-wrap">
          <span v-for="g in groupStats" :key="g.id" class="flex items-center gap-1.5">
            <span class="inline-block h-2.5 w-2.5 rounded-sm" :class="g.color" />{{ g.label }}
          </span>
        </div>

        <!-- バーチャート -->
        <div v-if="monthlyTrend.length > 0" class="flex items-end gap-3 h-40">
          <div
            v-for="m in monthlyTrend"
            :key="m.month"
            class="flex-1 flex flex-col items-center gap-0.5"
          >
            <!-- 積み上げバー -->
            <div class="w-full flex flex-col-reverse gap-px rounded-sm overflow-hidden" :style="{ height: `${(m.total / maxTotal) * 130}px` }">
              <div
                v-for="g in groupStats"
                :key="g.id"
                class="w-full"
                :class="g.color"
                :style="{ flex: m.byGroup[g.id] ?? 0 }"
              />
            </div>
            <!-- 合計ラベル -->
            <p class="text-[10px] font-semibold text-gray-600">{{ m.total }}</p>
            <!-- 月ラベル -->
            <p class="text-[11px] text-gray-400">{{ m.month }}</p>
          </div>
        </div>
        <p v-else class="text-sm text-gray-400 text-center py-6">データがありません</p>
      </div>

    </template>

    <!-- 個人ダッシュボード（一般FP） -->
    <template v-else>
      <div class="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div v-for="kpi in myKpis" :key="kpi.label" class="card p-4">
          <div class="flex items-start justify-between">
            <div>
              <p class="text-xs text-gray-500 font-medium">{{ kpi.label }}</p>
              <p class="mt-1 text-2xl font-bold text-gray-900">
                {{ kpi.value }}<span class="text-sm font-normal text-gray-500 ml-0.5">{{ kpi.unit }}</span>
              </p>
            </div>
            <span class="inline-flex items-center justify-center h-8 w-8 rounded-lg" :class="kpi.color">
              <Icon :name="kpi.icon" class="h-4 w-4" />
            </span>
          </div>
        </div>
      </div>
    </template>

    <!-- FP詳細スライドオーバー -->
    <Teleport to="body">
      <Transition
        enter-active-class="transition duration-200"
        enter-from-class="opacity-0"
        enter-to-class="opacity-100"
        leave-active-class="transition duration-150"
        leave-from-class="opacity-100"
        leave-to-class="opacity-0"
      >
        <div
          v-if="selectedFp"
          class="fixed inset-0 z-50 flex justify-end bg-black/30"
          @click.self="selectedFp = null"
        >
          <div class="w-full max-w-sm bg-white shadow-2xl overflow-y-auto">
            <!-- ヘッダー -->
            <div class="sticky top-0 bg-white border-b border-gray-100 px-5 py-4 flex items-center justify-between z-10">
              <div class="flex items-center gap-3">
                <div class="flex h-10 w-10 items-center justify-center rounded-full bg-indigo-100 text-indigo-700 font-bold text-base">
                  {{ selectedFp.name.charAt(0) }}
                </div>
                <div>
                  <p class="font-bold text-gray-900 leading-tight">{{ selectedFp.name }}</p>
                  <p class="text-xs text-gray-400">{{ [selectedFp.groupLabel, selectedFp.position].filter(Boolean).join(' · ') || '—' }}</p>
                </div>
              </div>
              <button class="p-1.5 rounded-lg hover:bg-gray-100" @click="selectedFp = null">
                <Icon name="heroicons:x-mark" class="h-5 w-5 text-gray-500" />
              </button>
            </div>

            <div class="p-5 space-y-5 text-sm">

              <!-- 今月の実績 -->
              <section>
                <h3 class="text-xs font-semibold text-gray-400 uppercase tracking-wider mb-3">今月の実績</h3>
                <div class="rounded-xl bg-green-50 p-4 text-center">
                  <p class="text-3xl font-bold text-green-700">{{ selectedFp.contracts }}</p>
                  <p class="text-xs text-green-600 mt-0.5">生命保険 成約件数</p>
                </div>
              </section>

              <NuxtLink
                v-if="selectedFp.uid"
                :to="`/team/${selectedFp.uid}`"
                class="btn-secondary text-sm w-full flex items-center justify-center gap-1.5"
              >
                <Icon name="heroicons:user" class="h-4 w-4" />
                プロフィールを見る
              </NuxtLink>

            </div>
          </div>
        </div>
      </Transition>
    </Teleport>

  </div>
</template>
