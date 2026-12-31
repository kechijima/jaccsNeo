<script setup lang="ts">
// 組合員ID（employeeId）一括割当の一回限りの移行ツール。
// 「組合員ID / 所属組合名 / 名前」形式のタブ区切りテキストを貼り付け、
// 名前（空白を除去して比較）でアプリの既存ユーザーと照合し、一致した
// ユーザーにIDを設定する。一覧に名前が無い空白ID枠は、一覧側に存在しない
// （＝既にアプリに登録済みの）ユーザーへ、登録日が古い順に割り当てる。
// 既に組合員IDが設定済みのユーザーは上書きしない。
definePageMeta({ middleware: ['auth', 'admin'] })

const { fetchUsers, updateUserProfile } = useUsers()

const pasteText = ref('')
const parsing = ref(false)
const parseError = ref('')

interface AssignRow {
  employeeId: string
  sourceName: string
  uid: string | null
  displayName: string
  currentEmployeeId?: string
  status: 'assign' | 'already_set' | 'no_match' | 'ambiguous' | 'reserved_assign'
}

const previewRows = ref<AssignRow[]>([])
const unlistedWithoutSlot = ref<{ uid: string; displayName: string }[]>([])

const normalizeName = (name: string): string => name.replace(/[\s\u3000]/g, '')

const handleParse = async () => {
  parsing.value = true
  parseError.value = ''
  previewRows.value = []
  unlistedWithoutSlot.value = []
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
    const byNormalizedName = new Map<string, typeof users>()
    for (const u of users) {
      const key = normalizeName(u.displayName)
      if (!byNormalizedName.has(key)) byNormalizedName.set(key, [])
      byNormalizedName.get(key)!.push(u)
    }

    const matchedUids = new Set<string>()
    const result: AssignRow[] = []
    const reservedSlotIds: string[] = []

    for (const row of rows) {
      if (row.name === '') {
        // 名前が空の行＝一覧側に存在しないユーザー用の予約枠
        reservedSlotIds.push(row.employeeId)
        continue
      }
      const candidates = byNormalizedName.get(normalizeName(row.name)) ?? []
      if (candidates.length === 0) {
        result.push({ employeeId: row.employeeId, sourceName: row.name, uid: null, displayName: '', status: 'no_match' })
      } else if (candidates.length > 1) {
        result.push({ employeeId: row.employeeId, sourceName: row.name, uid: null, displayName: candidates.map(c => c.displayName).join(' / '), status: 'ambiguous' })
      } else {
        const u = candidates[0]!
        matchedUids.add(u.uid)
        result.push({
          employeeId:        row.employeeId,
          sourceName:        row.name,
          uid:               u.uid,
          displayName:       u.displayName,
          currentEmployeeId: u.employeeId,
          status:            u.employeeId ? 'already_set' : 'assign',
        })
      }
    }

    // 一覧に名前が無い（＝予約枠対象の）既存ユーザーを登録日が古い順に並べ、
    // 予約枠に順番に割り当てる。予約枠より対象者が多い場合は一覧の最大番号の
    // 続きから連番を振る
    const unmatchedUsers = users
      .filter(u => !matchedUids.has(u.uid) && !u.employeeId)
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())

    const maxListedNumber = Math.max(
      0,
      ...rows.map(r => parseInt(r.employeeId.replace(/^M/, ''), 10)).filter(n => !Number.isNaN(n)),
    )

    unmatchedUsers.forEach((u, idx) => {
      const employeeId = idx < reservedSlotIds.length
        ? reservedSlotIds[idx]!
        : `M${String(maxListedNumber + 1 + (idx - reservedSlotIds.length)).padStart(4, '0')}`
      result.push({
        employeeId,
        sourceName:  '(一覧になし・登録日順で割当)',
        uid:         u.uid,
        displayName: u.displayName,
        status:      'reserved_assign',
      })
    })

    previewRows.value = result.sort((a, b) => a.employeeId.localeCompare(b.employeeId))
  } catch (e: any) {
    parseError.value = e.message ?? '解析に失敗しました'
  } finally {
    parsing.value = false
  }
}

const assignableRows = computed(() => previewRows.value.filter(r => r.status === 'assign' || r.status === 'reserved_assign'))

const executing   = ref(false)
const executeDone = ref(false)
const executeError = ref('')
const executeResult = ref({ success: 0, error: 0 })

const handleExecute = async () => {
  if (assignableRows.value.length === 0) return
  if (!confirm(`${assignableRows.value.length}件のユーザーに組合員IDを設定します。よろしいですか？`)) return
  executing.value = true
  executeError.value = ''
  let success = 0
  let error = 0
  for (const row of assignableRows.value) {
    try {
      await updateUserProfile(row.uid!, { employeeId: row.employeeId })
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

    <div v-if="previewRows.length > 0" class="card p-6 space-y-4">
      <div class="flex items-center justify-between">
        <h2 class="font-semibold text-gray-900">プレビュー（{{ previewRows.length }}件）</h2>
        <div class="text-sm text-gray-500">
          新規設定予定: <span class="font-semibold text-primary-600">{{ assignableRows.length }}</span>件
        </div>
      </div>

      <div class="overflow-x-auto border border-gray-200 rounded-lg max-h-[480px] overflow-y-auto">
        <table class="w-full text-sm">
          <thead class="bg-gray-50 sticky top-0">
            <tr class="text-left text-gray-500">
              <th class="px-3 py-2">組合員ID</th>
              <th class="px-3 py-2">一覧上の名前</th>
              <th class="px-3 py-2">一致したユーザー</th>
              <th class="px-3 py-2">状態</th>
            </tr>
          </thead>
          <tbody class="divide-y divide-gray-100">
            <tr v-for="(row, idx) in previewRows" :key="idx">
              <td class="px-3 py-2 font-mono">{{ row.employeeId }}</td>
              <td class="px-3 py-2 text-gray-600">{{ row.sourceName }}</td>
              <td class="px-3 py-2">{{ row.displayName || '-' }}</td>
              <td class="px-3 py-2">
                <span v-if="row.status === 'assign'" class="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-green-50 text-green-700">新規設定</span>
                <span v-else-if="row.status === 'reserved_assign'" class="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-blue-50 text-blue-700">新規設定（登録日順）</span>
                <span v-else-if="row.status === 'already_set'" class="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-gray-100 text-gray-500">設定済みのためスキップ（現在: {{ row.currentEmployeeId }}）</span>
                <span v-else-if="row.status === 'no_match'" class="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-amber-50 text-amber-700">一致するユーザーなし</span>
                <span v-else-if="row.status === 'ambiguous'" class="inline-flex items-center px-2 py-0.5 rounded-full text-xs bg-amber-50 text-amber-700">同名ユーザーが複数</span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div v-if="executeDone" class="flex items-center gap-2 bg-green-50 border border-green-200 rounded-lg px-4 py-3 text-sm text-green-700">
        <Icon name="heroicons:check-circle" class="h-4 w-4 shrink-0" />
        {{ executeResult.success }}件 設定しました（失敗: {{ executeResult.error }}件）
      </div>
      <div v-if="executeError" class="flex items-center gap-2 bg-red-50 border border-red-200 rounded-lg px-4 py-3 text-sm text-red-700">
        <Icon name="heroicons:exclamation-circle" class="h-4 w-4 shrink-0" />
        {{ executeError }}
      </div>

      <div class="flex justify-end">
        <button type="button" class="btn-primary" :disabled="assignableRows.length === 0 || executing" @click="handleExecute">
          <Icon v-if="executing" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1" />
          {{ assignableRows.length }}件に組合員IDを設定する
        </button>
      </div>
    </div>
  </div>
</template>
