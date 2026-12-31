<script setup lang="ts">
import { TITLE_OPTIONS, USER_BADGE_OPTIONS, type UserRole, type SpecialTeam, type GroupId, type UserBadge } from '~/types/user'
import type { Group } from '~/types/group'
import type { SpecialTeamDef } from '~/types/specialTeam'
import { useGroups } from '~/composables/useGroups'
import { useSpecialTeams } from '~/composables/useSpecialTeams'
import { useOperationLog } from '~/composables/useOperationLog'
import { useDirectorIndex } from '~/composables/useDirectorIndex'
import { useStorage } from '~/composables/useStorage'
import { useAuthStore } from '~/stores/auth'
import { toKatakana, hasNonKatakana } from '~/utils/kana'

definePageMeta({ middleware: ['auth', 'admin'] })

const route = useRoute()
const uid = computed(() => route.params.uid as string)

const { fetchUser, updateUser, updateUserProfile, fetchUsers, deleteAuthUser, updateAuthUserEmail } = useUsers()
const { fetchGroups } = useGroups()
const { fetchAll: fetchSpecialTeams } = useSpecialTeams()
const { sendPasswordReset } = useAuth()
const { upsertDirectorAssignment, removeMemberFromIndex } = useDirectorIndex()
const { uploadImage } = useStorage()
const authStore = useAuthStore()

const loading = ref(false)
const error = ref('')
const submitting = ref(false)

const form = ref({
  lastName:      '',
  firstName:     '',
  lastNameKana:  '',
  firstNameKana: '',
  email:        '',
  role:         'general' as UserRole,
  groupId:      '' as GroupId | '',
  kumiaiId:     '',
  position:     '',
  specialTeams: [] as SpecialTeam[],
  mainSupporterUid: '',
  subSupporterUid:  '',
  isActive:     true,
  isWithdrawn:  false,
})

const existingUsers = ref<Array<{ uid: string; displayName: string }>>([])
const groups = ref<Group[]>([])
const specialTeams = ref<SpecialTeamDef[]>([])

// 所属組合は所属グループとは独立して選択できる（別グループの組合に所属するケースがあるため）
// 解体済みの組合は選択肢から除外する（ただし現在選択中のものは表示を保つ）
const allKumiai = computed(() =>
  groups.value.flatMap(g => g.kumiai
    .filter(k => !k.isDissolved || k.id === form.value.kumiaiId)
    .map(k => ({ ...k, groupName: g.name })))
)
const kumiaiOptions = computed(() =>
  allKumiai.value.map(k => ({ id: k.id, label: k.name, sublabel: k.groupName }))
)

// 表示名（displayName）は姓名から自動生成する（通知・検索・一覧表示等は
// 引き続きdisplayName単一フィールドを使うため、ここで一本化しておく）
const displayName = computed(() => `${form.value.lastName.trim()}${form.value.firstName.trim()}`)

const originalRole = ref<UserRole | null>(null)
const originalName = ref('')

// ── アイコン画像（システム管理者が個別にアップロードできる） ───────────────
const avatarUrl = ref('')
const photoInputRef = ref<HTMLInputElement>()
const uploadingPhoto = ref(false)
const photoError = ref('')

const handlePhotoSelect = async (e: Event) => {
  const file = (e.target as HTMLInputElement).files?.[0]
  if (!file) return
  uploadingPhoto.value = true
  photoError.value = ''
  try {
    const path = `avatars/${uid.value}/${Date.now()}-${file.name}`
    const url = await uploadImage(path, file)
    await updateUserProfile(uid.value, { avatarUrl: url })
    avatarUrl.value = url
  } catch (e: any) {
    photoError.value = e.message ?? '写真のアップロードに失敗しました'
  } finally {
    uploadingPhoto.value = false
    if (photoInputRef.value) photoInputRef.value.value = ''
  }
}

// ── バッジ（アイコン画像と同様、システム管理者が個別に即時保存する） ───────
const badges = ref<UserBadge[]>([])
const savingBadges = ref(false)
const badgesError = ref('')

const toggleBadge = async (badge: UserBadge) => {
  const next = badges.value.includes(badge)
    ? badges.value.filter(b => b !== badge)
    : [...badges.value, badge]
  const previous = badges.value
  badges.value = next
  savingBadges.value = true
  badgesError.value = ''
  try {
    await updateUserProfile(uid.value, { badges: next })
  } catch (e: any) {
    badges.value = previous
    badgesError.value = e.message ?? 'バッジの保存に失敗しました'
  } finally {
    savingBadges.value = false
  }
}

onMounted(async () => {
  loading.value = true
  try {
    const [user, users, fetchedGroups, fetchedTeams] = await Promise.all([
      fetchUser(uid.value), fetchUsers().catch(() => []), fetchGroups().catch(() => []),
      fetchSpecialTeams().catch(() => []),
    ])
    existingUsers.value = users.filter(u => u.uid !== uid.value && !u.isWithdrawn)
    groups.value = fetchedGroups
    specialTeams.value = fetchedTeams
    if (user) {
      originalRole.value = user.role
      originalName.value = user.displayName
      avatarUrl.value = user.avatarUrl ?? ''
      badges.value = user.badges ?? []
      // 姓名未設定（姓名分割対応より前に作成されたユーザー）の場合、保存済みの
      // displayNameをそのまま「姓」欄へ引き継ぐ。これにより、このまま何も
      // 変更せず保存してもdisplayNameが空になってしまうことを防ぐ
      const hasSplitName = !!(user.lastName || user.firstName)
      form.value = {
        lastName:      hasSplitName ? (user.lastName ?? '') : user.displayName,
        firstName:     hasSplitName ? (user.firstName ?? '') : '',
        lastNameKana:  user.lastNameKana ?? '',
        firstNameKana: user.firstNameKana ?? '',
        email:        user.email,
        role:         user.role,
        groupId:      user.groupId ?? '',
        kumiaiId:     user.kumiaiId ?? '',
        position:     user.position ?? '',
        specialTeams: user.specialTeams ?? [],
        mainSupporterUid: user.mainSupporterUid ?? '',
        subSupporterUid:  user.subSupporterUid ?? '',
        isActive:     user.isActive !== false,
        isWithdrawn:  user.isWithdrawn === true,
      }
    }
  } catch (e: any) {
    error.value = e.message ?? 'ユーザー情報の取得に失敗しました'
  } finally {
    loading.value = false
  }
})

const handleSubmit = async () => {
  submitting.value = true
  error.value = ''
  try {
    const kumiaiName = allKumiai.value.find(k => k.id === form.value.kumiaiId)?.name
    await updateUser(uid.value, {
      displayName:   displayName.value,
      lastName:      form.value.lastName.trim() || null,
      firstName:     form.value.firstName.trim() || null,
      lastNameKana:  form.value.lastNameKana.trim() || null,
      firstNameKana: form.value.firstNameKana.trim() || null,
      role:         form.value.role,
      specialTeams: form.value.specialTeams,
      groupId:      (form.value.groupId as GroupId) || null,
      kumiaiId:     form.value.kumiaiId || null,
      kumiaiName:   kumiaiName || null,
      position:     form.value.position || null,
      mainSupporterUid: form.value.mainSupporterUid || null,
      subSupporterUid:  form.value.subSupporterUid || null,
    })
    if (originalRole.value && originalRole.value !== form.value.role) {
      useOperationLog().log('user_role_change', `${originalName.value || displayName.value}: ${originalRole.value} → ${form.value.role}`).catch(() => {})
    }
    // ディレクター逆引きに反映する（この画面からの編集でも反映されないと、
    // メンバー一覧のディレクター逆引き検索結果に出てこない不具合になるため）
    if (kumiaiName) {
      const mainSupporterName = existingUsers.value.find(u => u.uid === form.value.mainSupporterUid)?.displayName
      const subSupporterName = existingUsers.value.find(u => u.uid === form.value.subSupporterUid)?.displayName
      if (mainSupporterName && form.value.mainSupporterUid) {
        await upsertDirectorAssignment({ directorUid: form.value.mainSupporterUid, directorName: mainSupporterName, kumiaiName, role: 'main', memberUid: uid.value, memberName: displayName.value }).catch(() => {})
      }
      if (subSupporterName && form.value.subSupporterUid) {
        await upsertDirectorAssignment({ directorUid: form.value.subSupporterUid, directorName: subSupporterName, kumiaiName, role: 'sub', memberUid: uid.value, memberName: displayName.value }).catch(() => {})
      }
    }
    await navigateTo('/admin/users')
  } catch (e: any) {
    error.value = e.message ?? '保存に失敗しました'
    submitting.value = false
  }
}

const handleDeactivate = async () => {
  if (!confirm(`「${displayName.value}」のアカウントを無効化しますか？`)) return
  try {
    await updateUser(uid.value, { isActive: false })
    form.value.isActive = false
  } catch (e: any) {
    error.value = e.message ?? '無効化に失敗しました'
  }
}

// 脱退申請を経由しない、理事会・管理者による手動での脱退フラグ変更
// （本人からの脱退申請が無いケース、申請前に急ぎ対応したいケース向け）
const handleWithdraw = async () => {
  if (!confirm(`「${displayName.value}」を脱退済みにしますか？\nログインできなくなります。`)) return
  try {
    await updateUser(uid.value, { isWithdrawn: true })
    form.value.isWithdrawn = true
    form.value.isActive = false
    // 脱退申請の承認（requests/approve.vue）と同様、ディレクター逆引きの
    // 担当メンバー一覧からも即座に除外する
    await removeMemberFromIndex(uid.value, displayName.value).catch(() => {})
    useOperationLog().log('user_withdraw', displayName.value).catch(() => {})
  } catch (e: any) {
    error.value = e.message ?? '脱退処理に失敗しました'
  }
}

const handleUnwithdraw = async () => {
  if (!confirm(`「${displayName.value}」の脱退を取り消し、アカウントを有効に戻しますか？`)) return
  try {
    await updateUser(uid.value, { isWithdrawn: false, isActive: true })
    form.value.isWithdrawn = false
    form.value.isActive = true
  } catch (e: any) {
    error.value = e.message ?? '脱退取り消しに失敗しました'
  }
}

// メールアドレスを誤って入力したまま作成してしまったアカウント等、正式な脱退
// フローを経ずにアカウントごと削除したい場合に使う（脱退フラグとは異なり、
// Firebase Auth・Firestoreのユーザー情報を完全に削除する。元に戻せない）
const deletingUser = ref(false)
const handleDeleteUser = async () => {
  if (!confirm(`「${displayName.value}」のアカウントを完全に削除します。\nこの操作は取り消せません。メールアドレス誤入力等での削除用です。よろしいですか？`)) return
  deletingUser.value = true
  error.value = ''
  try {
    await deleteAuthUser(uid.value)
    await navigateTo('/admin/users')
  } catch (e: any) {
    error.value = e.message ?? 'アカウントの削除に失敗しました'
    deletingUser.value = false
  }
}

const changingEmail = ref(false)
const handleChangeEmail = async () => {
  const input = prompt('新しいログイン用メールアドレスを入力してください', form.value.email)
  if (!input) return
  const newEmail = input.trim()
  if (!newEmail || newEmail === form.value.email) return
  if (!confirm(`ログイン用メールアドレスを「${newEmail}」に変更します。よろしいですか？\n（本人が次回ログインする際は、新しいメールアドレスを使う必要があります）`)) return
  changingEmail.value = true
  error.value = ''
  try {
    await updateAuthUserEmail(uid.value, newEmail)
    form.value.email = newEmail
    alert('ログイン用メールアドレスを変更しました')
  } catch (e: any) {
    error.value = e.message ?? 'メールアドレスの変更に失敗しました'
  } finally {
    changingEmail.value = false
  }
}

const handlePasswordReset = async () => {
  try {
    await sendPasswordReset(form.value.email)
    alert('パスワードリセットメールを送信しました')
  } catch (e: any) {
    error.value = e.message ?? 'メール送信に失敗しました'
  }
}

const toggleSpecialTeam = (team: string) => {
  const t = team as SpecialTeam
  if (form.value.specialTeams.includes(t)) {
    form.value.specialTeams = form.value.specialTeams.filter(s => s !== t)
  } else {
    form.value.specialTeams.push(t)
  }
}
</script>

<template>
  <div class="p-4 md:p-6 max-w-2xl mx-auto space-y-5">

    <div class="flex items-center gap-2 text-sm text-gray-400">
      <NuxtLink to="/admin">管理者設定</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <NuxtLink to="/admin/users">ユーザー管理</NuxtLink>
      <Icon name="heroicons:chevron-right" class="h-3 w-3" />
      <span class="text-gray-600">{{ displayName }}</span>
    </div>

    <h1 class="text-xl font-bold text-gray-900">ユーザー編集</h1>

    <p v-if="error" class="rounded-lg bg-red-50 border border-red-200 px-4 py-2.5 text-sm text-red-600">{{ error }}</p>

    <!-- アイコン画像 -->
    <div v-if="authStore.isSystemAdmin" class="card p-5 space-y-4">
      <div class="flex items-center gap-4">
        <div class="relative shrink-0">
          <UserAvatar :avatar-url="avatarUrl" :display-name="displayName" :group-id="form.groupId" size="lg" />
          <div v-if="uploadingPhoto" class="absolute inset-0 flex items-center justify-center rounded-full bg-black/40">
            <Icon name="heroicons:arrow-path" class="h-5 w-5 text-white animate-spin" />
          </div>
        </div>
        <div class="flex-1 min-w-0">
          <p class="text-sm font-medium text-gray-900">アイコン画像</p>
          <p class="text-xs text-gray-400 mt-0.5">JPEG・PNG、5MBまで</p>
          <p v-if="photoError" class="text-xs text-red-500 mt-1">{{ photoError }}</p>
        </div>
        <div class="shrink-0">
          <button type="button" class="btn-secondary text-xs flex items-center gap-1" :disabled="uploadingPhoto" @click="photoInputRef?.click()">
            <Icon name="heroicons:camera" class="h-3.5 w-3.5" />
            画像を変更
          </button>
          <input ref="photoInputRef" type="file" accept="image/jpeg,image/png" class="hidden" @change="handlePhotoSelect" />
        </div>
      </div>

      <div class="pt-4 border-t border-gray-100">
        <p class="text-sm font-medium text-gray-900 mb-2">バッジ</p>
        <div class="flex flex-wrap gap-3">
          <label v-for="b in USER_BADGE_OPTIONS" :key="b.value" class="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" :checked="badges.includes(b.value)" :disabled="savingBadges" class="h-4 w-4 rounded text-primary-600" @change="toggleBadge(b.value)" />
            <img :src="b.icon" :alt="b.label" class="h-5 w-5" />
            <span class="text-sm text-gray-700">{{ b.label }}</span>
          </label>
        </div>
        <p v-if="badgesError" class="mt-1.5 text-xs text-red-500">{{ badgesError }}</p>
      </div>
    </div>

    <form class="card p-6 space-y-5" @submit.prevent="handleSubmit">

      <div class="grid grid-cols-2 gap-3">
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">姓</label>
          <input v-model="form.lastName" type="text" class="input-field" />
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">名</label>
          <input v-model="form.firstName" type="text" class="input-field" />
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">姓（ヨミガナ）</label>
          <input v-model="form.lastNameKana" type="text" class="input-field" @blur="form.lastNameKana = toKatakana(form.lastNameKana)" />
          <p v-if="hasNonKatakana(form.lastNameKana)" class="mt-1 text-xs text-amber-600">カタカナ以外の文字が含まれています</p>
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">名（ヨミガナ）</label>
          <input v-model="form.firstNameKana" type="text" class="input-field" @blur="form.firstNameKana = toKatakana(form.firstNameKana)" />
          <p v-if="hasNonKatakana(form.firstNameKana)" class="mt-1 text-xs text-amber-600">カタカナ以外の文字が含まれています</p>
        </div>
      </div>

      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1.5">メールアドレス（ログイン用）</label>
        <div class="flex items-center gap-2">
          <input v-model="form.email" type="email" class="input-field bg-gray-50" readonly />
          <button
            type="button"
            class="btn-secondary text-sm shrink-0 whitespace-nowrap"
            :disabled="changingEmail"
            @click="handleChangeEmail"
          >
            <Icon v-if="changingEmail" name="heroicons:arrow-path" class="h-3.5 w-3.5 animate-spin mr-1" />
            変更する
          </button>
        </div>
        <p class="mt-1 text-xs text-gray-400">変更すると、本人は次回ログイン時から新しいメールアドレスを使う必要があります</p>
      </div>

      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1.5">ロール</label>
        <select v-model="form.role" class="input-field">
          <option value="general">一般</option>
          <option value="em2_above">EM2以上</option>
          <option value="board">理事会メンバー</option>
          <option value="system_admin">システム管理者</option>
        </select>
      </div>

      <div>
        <label class="block text-sm font-medium text-gray-700 mb-2">専門チーム（追加付与）</label>
        <div v-if="specialTeams.length === 0" class="text-xs text-gray-400">専門チームが登録されていません（「グループ・組合マスタ」画面から追加できます）</div>
        <div v-else class="flex flex-wrap gap-3">
          <label v-for="t in specialTeams" :key="t.id" class="flex items-center gap-2 cursor-pointer">
            <input type="checkbox" :checked="form.specialTeams.includes(t.id)" class="h-4 w-4 rounded text-primary-600" @change="toggleSpecialTeam(t.id)" />
            <span class="text-sm text-gray-700">{{ t.name }}</span>
          </label>
        </div>
      </div>

      <div class="grid sm:grid-cols-2 gap-4">
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">所属グループ</label>
          <select v-model="form.groupId" class="input-field">
            <option value="">（なし）</option>
            <option v-for="g in groups" :key="g.id" :value="g.id">{{ g.name }}</option>
          </select>
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">所属組合</label>
          <SearchableSelect v-model="form.kumiaiId" :items="kumiaiOptions" search-placeholder="組合名で検索..." />
          <p class="mt-1 text-xs text-gray-400">所属グループとは別のグループの組合も選択できます</p>
        </div>
      </div>

      <div>
        <label class="block text-sm font-medium text-gray-700 mb-1.5">タイトル</label>
        <select v-model="form.position" class="input-field">
          <option value="">未選択</option>
          <option v-for="t in TITLE_OPTIONS" :key="t" :value="t">{{ t }}</option>
        </select>
      </div>

      <!-- 組織図（サポート） -->
      <div class="grid sm:grid-cols-2 gap-4">
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">メインサポート</label>
          <SearchableUserSelect v-model="form.mainSupporterUid" :users="existingUsers" />
          <p class="mt-1 text-xs text-gray-400">組織図でこのメンバーの上位に表示されます</p>
        </div>
        <div>
          <label class="block text-sm font-medium text-gray-700 mb-1.5">サブサポート（任意）</label>
          <SearchableUserSelect v-model="form.subSupporterUid" :users="existingUsers" />
        </div>
      </div>

      <!-- アカウント状態 -->
      <div class="flex items-center justify-between rounded-lg border border-gray-200 p-4">
        <div>
          <p class="text-sm font-medium text-gray-900">アカウント状態</p>
          <p class="text-xs text-gray-500 mt-0.5">{{ form.isActive ? '現在有効です' : '現在無効です' }}</p>
        </div>
        <span class="badge" :class="form.isActive ? 'bg-green-100 text-green-700' : 'bg-gray-100 text-gray-500'">
          {{ form.isActive ? '有効' : '無効' }}
        </span>
      </div>

      <!-- 脱退状態 -->
      <div v-if="form.isWithdrawn" class="flex items-center justify-between rounded-lg border border-red-200 bg-red-50 p-4">
        <div>
          <p class="text-sm font-medium text-red-700">脱退済み</p>
          <p class="text-xs text-red-500 mt-0.5">ログインできません</p>
        </div>
        <span class="badge bg-red-100 text-red-600">脱退済み</span>
      </div>

      <div class="flex justify-between pt-2">
        <NuxtLink to="/admin/users" class="btn-secondary">キャンセル</NuxtLink>
        <button type="submit" class="btn-primary" :disabled="submitting">
          <Icon v-if="submitting" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1" />
          {{ submitting ? '保存中...' : '変更を保存する' }}
        </button>
      </div>

    </form>

    <!-- アカウント操作 -->
    <div class="card p-5 border border-orange-200">
      <h2 class="font-semibold text-orange-700 mb-3">アカウント操作</h2>
      <div class="space-y-3">
        <div class="flex items-center justify-between">
          <div>
            <p class="text-sm font-medium text-gray-800">パスワードリセット</p>
            <p class="text-xs text-gray-500">リセット用メールを送信します</p>
          </div>
          <button class="btn-secondary text-sm" @click="handlePasswordReset">送信</button>
        </div>
        <div v-if="form.isActive" class="flex items-center justify-between border-t border-gray-100 pt-3">
          <div>
            <p class="text-sm font-medium text-gray-800">アカウント無効化</p>
            <p class="text-xs text-gray-500">ログイン不可になります</p>
          </div>
          <button class="btn-danger text-sm" @click="handleDeactivate">無効化</button>
        </div>
        <div v-if="!form.isWithdrawn" class="flex items-center justify-between border-t border-gray-100 pt-3">
          <div>
            <p class="text-sm font-medium text-gray-800">脱退（手動）</p>
            <p class="text-xs text-gray-500">脱退申請を経由せず、ここから直接脱退済みにします</p>
          </div>
          <button class="btn-danger text-sm" @click="handleWithdraw">脱退済みにする</button>
        </div>
        <div v-else class="flex items-center justify-between border-t border-gray-100 pt-3">
          <div>
            <p class="text-sm font-medium text-gray-800">脱退の取り消し</p>
            <p class="text-xs text-gray-500">脱退状態を解除し、アカウントを有効に戻します</p>
          </div>
          <button class="btn-secondary text-sm" @click="handleUnwithdraw">取り消す</button>
        </div>
        <div class="flex items-center justify-between border-t border-gray-100 pt-3">
          <div>
            <p class="text-sm font-medium text-red-600">アカウントを完全に削除</p>
            <p class="text-xs text-gray-500">メールアドレスの誤入力等で作成してしまった場合に使用します（元に戻せません）</p>
          </div>
          <button class="btn-danger text-sm" :disabled="deletingUser" @click="handleDeleteUser">
            <Icon v-if="deletingUser" name="heroicons:arrow-path" class="h-4 w-4 animate-spin mr-1" />
            削除する
          </button>
        </div>
      </div>
    </div>

  </div>
</template>
