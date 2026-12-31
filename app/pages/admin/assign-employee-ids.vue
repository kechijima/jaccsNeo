<script setup lang="ts">
// 組合員ID（employeeId）一括割当の一回限りの移行ツール。
// 「組合員ID / 所属組合名 / 名前」形式のタブ区切りテキストを貼り付け、
// 名前（空白を除去して比較）でアプリの既存ユーザーと照合し、一致した
// ユーザーにIDを設定する。一覧に名前が無い空白ID枠は、一覧側に存在しない
// （＝既にアプリに登録済みの）ユーザーへ、登録日が古い順に割り当てる
// （対象ユーザーは画面上でチェックを外して個別に除外できる）。
// 既に組合員IDが設定済み・脱退済みのユーザーは対象にしない。
// 一致するユーザーが見つからなかった行は、手動でユーザーを指定できる。
import type { AppUser } from '~/types/user'

definePageMeta({ middleware: ['auth', 'admin'] })

const { fetchUsers, updateUserProfile } = useUsers()

const pasteText = ref('')
const parsing = ref(false)
const parseError = ref('')

type NamedRowStatus = 'assign' | 'already_set' | 'no_match' | 'ambiguous'

interface NamedRow {
  employeeId: string
  sourceName: string
  uid: string | null
  displayName: string
  currentEmployeeId?: string
  status: NamedRowStatus
  candidateUids?: string[] // ambiguous（同名複数）の場合の候補
  manualUid: string // no_matchの場合に手動で選んだユーザー
}

const normalizeName = (name: string): string => name.replace(/[\s\u3000]/g, '')

const allUsers = ref<AppUser[]>([])
const namedRows = ref<NamedRow[]>([])
const reservedSlotIds = ref<string[]>([])
const maxListedNumber = ref(0)
// 予約枠（一覧に名前がない空白ID）への割当対象から外すユーザー（チェックを外した分）
const reservedExcludedUids = ref<Set<string>>(new Set())

const handleParse = async () => {
  parsing.value = true
  parseError.value = ''
  namedRows.value = []
  reservedSlotIds.value = []
  reservedExcludedUids.value = new Set()
  try {
    const lines = pasteText.value.split(/\r?\n/).map(l => l.trim()).filter(l => l !== '')
    if (lines.length < 2) {
      parseError.value = 'データが見つかりません。ヘッダー行を含めて貼り付けてください'
      return
    }
    const splitLine = (line: string) => (line.includes('\t') ? line.split('\t') : line.split(/\s{2,}/))

    // 1行目はヘッダー（組合員ID・所属組合名・名前）として読み飛ばす
    const rows = lines.slice(1).map((line) => {
      const cols = splitLine(line)
      return {
        employeeId: (cols[0] ?? '').replace(/[\s\u3000]/g, ''),
        kumiaiName: (cols[1] ?? '').trim(),
        name:       (cols[2] ?? '').trim(),
      }
    }).filter(r => r.employeeId !== '')

    const users = await fetchUsers()
    allUsers.value = users
    const byNormalizedName = new Map<string, AppUser[]>()
    for (const u of users) {
      const key = normalizeName(u.displayName)
      if (!byNormalizedName.has(key)) byNormalizedName.set(key, [])
      byNormalizedName.get(key)!.push(u)
    }

    const result: NamedRow[] = []
    const slots: string[] = []

    for (const row of rows) {
      if (row.name === '') {
        // 名前が空の行＝一覧側に存在しないユーザー用の予約枠
        slots.push(row.employeeId)
        continue
      }
      const candidates = byNormalizedName.get(normalizeName(row.name)) ?? []
      if (candidates.length === 0) {
        result.push({ employeeId: row.employeeId, sourceName: row.name, uid: null, displayName: '', status: 'no_match', manualUid: '' })
      } else if (candidates.length > 1) {
        result.push({
          employeeId: row.employeeId, sourceName: row.name, uid: null,
          displayName: candidates.map(c => c.displayName).join(' / '),
          status: 'ambiguous', candidateUids: candidates.map(c => c.uid), manualUid: '',
        })
      } else {
        const u = candidates[0]!
        result.push({
          employeeId:        row.employeeId,
          sourceName:        row.name,
          uid:               u.uid,
          displayName:       u.displayName,
          currentEmployeeId: u.employeeId,
          status:            u.employeeId ? 'already_set' : 'assign',
          manualUid:         '',
        })
      }
    }

    namedRows.value = result
    reservedSlotIds.value = slots
    maxListedNumber.value = Math.max(
      0,
      ...rows.map(r => parseInt(r.employeeId.replace(/^M/, ''), 10)).filter(n => !Number.isNaN(n)),
    )
  } catch (e: any) {
    parseError.value = e.message ?? '解析に失敗しました'
  } finally {
    parsing.value = false
  }
}

// 一覧の名前と自動照合済み（assign）のユーザー。手動選択の候補からは除外する
const autoAssignedUids = computed(() => new Set(
  namedRows.value.filter(r => r.status === 'assign' && r.uid).map(r => r.uid!),
))

// no_match行の手動選択プルダウンに出す候補（脱退済み・既にID設定済み・自動照合済みは除外）
const manualSelectOptions = computed(() => allUsers.value
  .filter(u => !u.isWithdrawn && !u.employeeId && !autoAssignedUids.value.has(u.uid))
  .sort((a, b) => a.displayName.localeCompare(b.displayName, 'ja')),
)

// 同じユーザーを複数のno_match行に手動割当していないかの警告
const duplicateManualUids = computed(() => {
  const seen = new Set<string>()
  const dup = new Set<string>()
  for (const r of namedRows.value) {
    if (r.status !== 'no_match' || !r.manualUid) continue
    if (seen.has(r.manualUid)) dup.add(r.manualUid)
    seen.add(r.manualUid)
  }
  return dup
})

// 予約枠（一覧に名前がない既存ユーザー）の候補。手動割当されたユーザーも除外する
const reservedCandidates = computed(() => {
  const manuallyAssignedUids = new Set(namedRows.value.filter(r => r.manualUid).map(r => r.manualUid))
  return allUsers.value
    .filter(u => !u.isWithdrawn && !u.employeeId && !autoAssignedUids.value.has(u.uid) && !manuallyAssignedUids.has(u.uid))
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
})

const isReservedSelected = (uid: string) => !reservedExcludedUids.value.has(uid)
const toggleReservedSelected = (uid: string) => {
  const next = new Set(reservedExcludedUids.value)
  if (next.has(uid)) next.delete(uid)
  else next.add(uid)
  reservedExcludedUids.value = next
}

interface ReservedAssignment { employeeId: string; uid: string; displayName: string }
const reservedAssignments = computed<ReservedAssignment[]>(() => {
  const selected = reservedCandidates.value.filter(u => !reservedExcludedUids.value.has(u.uid))
  return selected.map((u, idx) => ({
    employeeId: idx < reservedSlotIds.value.length
      ? reservedSlotIds.value[idx]!
      : `M${String(maxListedNumber.value + 1 + (idx - reservedSlotIds.value.length)).padStart(4, '0')}`,
    uid:         u.uid,
    displayName: u.displayName,
  }))
})

interface FinalAssignment { employeeId: string; uid: string; displayName: string }
const finalAssignments = computed<FinalAssignment[]>(() => {
  const list: FinalAssignment[] = []
  for (const r of namedRows.value) {
    if (r.status === 'assign' && r.uid) {
      list.push({ employeeId: r.employeeId, uid: r.uid, displayName: r.displayName })
    } else if (r.status === 'no_match' && r.manualUid && !duplicateManualUids.value.has(r.manualUid)) {
      const u = allUsers.value.find(u => u.uid === r.manualUid)
      if (u) list.push({ employeeId: r.employeeId, uid: u.uid, displayName: u.displayName })
    }
  }
  list.push(...reservedAssignments.value)
  return list.sort((a, b) => a.employeeId.localeCompare(b.employeeId))
})

const executing   = ref(false)
const executeDone = ref(false)
const executeError = ref('')
const executeResult = ref({ success: 0, error: 0 })

const handleExecute = async () => {
  if (finalAssignments.value.length === 0) return
  if (!confirm(`${finalAssignments.value.length}件のユーザーに組合員IDを設定します。よろしいですか？`)) return
  executing.value = true
  executeError.value = ''
  let success = 0
  let error = 0
  for (const a of finalAssignments.value) {
    try {
      await updateUserProfile(a.uid, { employeeId: a.employeeId })
      success++
    } catch {
      error++
    }
  }
  executeResult.value = { success, error }
  executeDone.value = true
  executing.value = false
}
</script>

<template>
  <div class="p-4 md:p-6 max-w-5xl mx-auto space-y-5">
    <div class="flex items-center gap-2 text-sm text-gray-400">
      <NuxtLink to="/admin">管理者設定</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <NuxtLink to="/admin/users">ユーザー管理</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <span class="text-gray-600">組合員ID一括割当</span>
    </div>

    <div>
      <h1 class="text-xl font-bold text-gray-900">組合員ID一括割当</h1>
      <p class="text-sm text-gray-500 mt-0.5">「組合員ID・所属組合名・名前」の表（ヘッダー行つき）を貼り付けて、既存ユーザーに組合員IDを一括設定します。</p>
    </div>

    <div class="card p-6 space-y-3">
      <label class="block text-sm font-medium text-gray-700">貼り付けデータ</label>
      <textarea
        v-model="pasteText"
        rows="8"
        class="input-field font-mono text-xs"
        placeholder="組合員ID&#9;所属組合名&#9;名前&#10;M0001&#9;リテラス&#9;猪腰健治&#10;..."
      />
      <div v-if="parseError" class="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">
        <Icon name="heroicons:exclamation-circle" class="h-4 w-4 shrink-0" />
        {{ parseError }}
      </div>
      <div class="flex justify-end">
        <button type="button" class="btn-primary" :disabled="!pasteText.trim() || parsing" @click="handleParse">
          <Icon v-if="parsing" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1" />
          解析してプレビュー
        </button>
      </div>
    </div>

    <div v-if="namedRows.length > 0" class="card p-6 space-y-4">
      <h2 class="font-semibold text-gray-900">一覧データとの照合結果（{{ namedRows.length }}件）</h2>

      <div class="overflow-x-auto border border-gray-200 rounded-lg max-h-[420px] overflow-y-auto">
        <table class="w-full text-sm">
          <thead class="bg-gray-50 sticky top-0">
            <tr class="text-left text-gray-500">
              <th class="px-3 py-2">組合員ID</th>
              <th class="px-3 py-2">一覧上の名前</th>
              <th class="px-3 py-2">一致したユーザー／手動指定</th>
              <th class="px-3 py-2">状態</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <tr v-for="(row, idx) in namedRows" :key="idx">
              <td class="px-3 py-2 font-mono">{{ row.employeeId }}</td>
              <td class="px-3 py-2 text-gray-600">{{ row.sourceName }}</td>
              <td class="px-3 py-2">
                <template v-if="row.status === 'no_match'">
                  <select v-model="row.manualUid" class="input-field text-xs py-1 w-full max-w-xs">
                    <option value="">（指定しない）</option>
                    <option v-for="u in manualSelectOptions" :key="u.uid" :value="u.uid">{{ u.displayName }}</option>
                  </select>
                  <p v-if="row.manualUid && duplicateManualUids.has(row.manualUid)" class="text-xs text-red-600 mt-1">
                    他の行と同じユーザーが選択されています
                  </p>
                </template>
                <template v-else>{{ row.displayName || '-' }}</template>
              </td>
              <td class="px-3 py-2">
                <span v-if="row.status === 'assign'" class="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-green-50 text-green-700">新規設定</span>
                <span v-else-if="row.status === 'already_set'" class="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-gray-100 text-gray-500">設定済みのためスキップ（現在: {{ row.currentEmployeeId }}）</span>
                <span v-else-if="row.status === 'no_match'" class="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-amber-50 text-amber-700">
                  {{ row.manualUid ? '手動指定で新規設定' : '一致するユーザーなし（手動指定可）' }}
                </span>
                <span v-else-if="row.status === 'ambiguous'" class="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-amber-50 text-amber-700">同名ユーザーが複数</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div class="space-y-2">
        <div class="flex items-center justify-between">
          <h3 class="font-semibold text-gray-900 text-sm">一覧に名前がないユーザーへの新規割当（{{ reservedCandidates.length }}名・登録日が古い順）</h3>
          <span class="text-xs text-gray-400">チェックを外すと今回は割り当てません</span>
        </div>
        <div v-if="reservedCandidates.length === 0" class="text-sm text-gray-400">対象ユーザーはいません</div>
        <div v-else class="border border-gray-200 rounded-lg max-h-[320px] overflow-y-auto divide-y divide-gray-100">
          <label
            v-for="u in reservedCandidates"
            :key="u.uid"
            class="flex items-center gap-2 px-3 py-2 text-sm cursor-pointer hover:bg-gray-50"
          >
            <input
              type="checkbox"
              class="rounded text-primary-600"
              :checked="isReservedSelected(u.uid)"
              @change="toggleReservedSelected(u.uid)"
            />
            <span class="flex-1">{{ u.displayName }}</span>
          </label>
        </div>
      </div>

      <div class="flex items-center justify-between border-t border-gray-100 pt-4">
        <div class="text-sm text-gray-500">
          新規設定予定: <span class="font-semibold text-primary-600">{{ finalAssignments.length }}</span>件
        </div>
        <button type="button" class="btn-primary" :disabled="finalAssignments.length === 0 || executing" @click="handleExecute">
          <Icon v-if="executing" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1" />
          {{ finalAssignments.length }}件に組合員IDを設定する
        </button>
      </div>

      <div v-if="executeDone" class="flex items-center gap-2 bg-green-50 border border-green-200 rounded-lg px-4 py-3 text-sm text-green-700">
        <Icon name="heroicons:check-circle" class="h-4 w-4 shrink-0" />
        {{ executeResult.success }}件 設定しました（失敗: {{ executeResult.error }}件）
      </div>
      <div v-if="executeError" class="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">
        <Icon name="heroicons:exclamation-circle" class="h-4 w-4 shrink-0" />
        {{ executeError }}
      </div>
    </div>
  </div>
</template>
