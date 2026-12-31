import { useUsers } from '~/composables/useUsers'
import { useCustomerStore } from '~/composables/useCustomerStore'
import { usePortalStore } from '~/composables/usePortalStore'
import { useServices } from '~/composables/useServices'
import { useLifeInsuranceCases } from '~/composables/useLifeInsuranceCases'
import { useReferrals } from '~/composables/useReferrals'
import { useAppDefs } from '~/composables/useAppDefs'
import { useGroups } from '~/composables/useGroups'
import { useGroupLabels } from '~/composables/useGroupLabels'
import { useAuthStore } from '~/stores/auth'
import { SERVICE_LABELS } from '~/types/service'
import type { AppUser, GroupId } from '~/types/user'
import type { Customer } from '~/types/customer'

const toDate = (val: any): Date | null => {
  if (!val) return null
  const date: Date = typeof val?.toDate === 'function' ? val.toDate() : val
  return date instanceof Date && !isNaN(date.getTime()) ? date : null
}

const isThisMonth = (val: any): boolean => {
  const date = toDate(val)
  if (!date) return false
  const now = new Date()
  return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth()
}

// 「未成約」は「成約」を部分文字列として含むため、除外パターンで明示的に弾く
const CONTRACT_RE = /成約|○|済/
const NOT_CONTRACT_RE = /未成約|不成立|見送/
const isContracted = (status: string) => CONTRACT_RE.test(status) && !NOT_CONTRACT_RE.test(status)

// グループ内メンバー1人分の当月実績（「誰が何件なのか」の内訳表示用）
export interface GroupMemberStat {
  uid: string
  name: string
  newPersonalData: number
  referralCount: number
  activityReports: number
}

export interface GroupStat {
  id: GroupId
  label: string
  color: string
  memberCount: number
  totalCustomers: number     // 担当顧客情報数（全期間・担当FP基準）
  newPersonalData: number    // 当月の新規登録数（登録した人＝createdBy基準）
  referralCount: number      // 当月の地方紹介アプリへの登録数（登録した人＝createdBy基準）
  activityReports: number    // 当月の活動報告数
  members: GroupMemberStat[]
}

export interface ServiceStat {
  type: string
  label: string
  postCount: number
  contractCount: number
}

// 新規顧客獲得数推移（直近6ヶ月・グループ別）の1ヶ月分
export interface MonthlyTrendPoint {
  month: string              // 表示用ラベル（例: '4月'）
  byGroup: Record<GroupId, number>
  total: number
}

export interface FpRankingRow {
  uid: string | null
  name: string
  groupLabel: string
  position: string
  contracts: number
}

// 個人ダッシュボード（一般FP向け）の当月実績
export interface MyStats {
  activityCount: number   // 当月の活動報告件数
  contractCount: number   // 当月の成約数（生命保険＋その他アプリの案件合計）
  referralCount: number   // 当月の紹介獲得数
}

export const useTeamStats = () => {
  const { fetchUsers } = useUsers()
  const { fetchCustomersCreatedSince, ensureLoaded: ensureCustomersLoaded, customers: allCustomers } = useCustomerStore()
  const portalStore = usePortalStore()
  const { fetchCaseCountsByType, fetchContractedCountsByTypeThisMonth, fetchContractedCountForAssigneeThisMonth, fetchCasesCreatedSinceByServiceType } = useServices()
  const { cases: liCases, fetchAll: fetchLiCases } = useLifeInsuranceCases()
  const { fetchReferralsByUser } = useReferrals()
  const { fetchAll: fetchAppDefs, appDefs } = useAppDefs()
  const { fetchGroups } = useGroups()
  const { getGroupColor, ensureLoaded: ensureGroupLabelsLoaded } = useGroupLabels()
  const authStore = useAuthStore()

  const loading = useState<boolean>('teamStats:loading', () => false)
  const loaded  = useState<boolean>('teamStats:loaded', () => false)
  const myStatsLoading = useState<boolean>('teamStats:myStatsLoading', () => false)
  const myStatsLoaded  = useState<boolean>('teamStats:myStatsLoaded', () => false)
  const myStats = useState<MyStats>('teamStats:myStats', () => ({ activityCount: 0, contractCount: 0, referralCount: 0 }))
  const users   = useState<AppUser[]>('teamStats:users', () => [])
  const groupStats     = useState<GroupStat[]>('teamStats:groups', () => [])
  const serviceRanking = useState<ServiceStat[]>('teamStats:services', () => [])
  const fpRanking       = useState<FpRankingRow[]>('teamStats:fpRanking', () => [])
  const monthlyTrend    = useState<MonthlyTrendPoint[]>('teamStats:monthlyTrend', () => [])

  // 新規顧客獲得数（グループ別・直近6ヶ月推移）の集計対象期間。以前は全顧客を取得して
  // いたが、ここで使う指標はどちらも直近6ヶ月分のcreatedAtしか見ないため、
  // Firestore側で6ヶ月前以降の顧客だけに絞り込んで取得する
  const sixMonthsAgoStart = () => {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth() - 5, 1)
  }
  const monthStart = () => {
    const now = new Date()
    return new Date(now.getFullYear(), now.getMonth(), 1)
  }

  const load = async (force = false) => {
    if (loaded.value && !force) return
    loading.value = true
    try {
      const [allGroups, , , , customers, caseCounts, contractedCounts] = await Promise.all([
        fetchGroups(),
        fetchLiCases(),
        portalStore.fetchAllPosts(),
        ensureGroupLabelsLoaded(),
        fetchCustomersCreatedSince(sixMonthsAgoStart()),
        fetchCaseCountsByType(),
        fetchContractedCountsByTypeThisMonth(monthStart()),
        ensureCustomersLoaded(),
        fetchAppDefs(),
      ])
      users.value = await fetchUsers()

      // 「地方紹介」アプリ（アプリ管理で作成したカスタムアプリ）に当月登録された
      // 案件を、紹介数として集計する。アプリ名が変更・削除されている場合は
      // 0件として扱う（ダッシュボード全体のエラーにはしない）
      const referralAppDef = appDefs.value.find(a => a.name.includes('地方紹介'))
      const referralCasesThisMonth = referralAppDef
        ? await fetchCasesCreatedSinceByServiceType(
            referralAppDef.sourceServiceType ?? referralAppDef.id,
            monthStart(),
          )
        : []

      const byName = new Map(users.value.map(u => [u.displayName, u]))
      const groupLabelById = new Map(allGroups.map(g => [g.id, g.name]))

      // ── グループ別: 人数・担当顧客情報数・当月新規登録数・当月紹介数・当月活動報告件数 ──
      const groupIds: GroupId[] = allGroups.map(g => g.id)
      // 脱退済みの組合員は集計の対象外とする（人数・各種集計・推移グラフ共通）。
      // 「担当顧客情報数」（全期間）は原則assignedFpId（uid）で突合し、同姓同名ユーザーによる
      // 誤集計を防ぐ。assignedFpIdが無い過去データ（CSV取込分等）のみ、従来通り
      // assignedFpName（氏名）で突合する
      const groupMemberUids = new Map<GroupId, Set<string>>(
        groupIds.map(gid => [gid, new Set(users.value.filter(u => u.groupId === gid && !u.isWithdrawn).map(u => u.uid))]),
      )
      const groupMemberNames = new Map<GroupId, Set<string>>(
        groupIds.map(gid => [gid, new Set(users.value.filter(u => u.groupId === gid && !u.isWithdrawn).map(u => u.displayName))]),
      )
      const customerBelongsToGroup = (c: Customer, gid: GroupId): boolean => {
        if (c.assignedFpId) return groupMemberUids.get(gid)!.has(c.assignedFpId)
        return !!c.assignedFpName && groupMemberNames.get(gid)!.has(c.assignedFpName)
      }

      // 当月の新規登録・紹介・活動報告は、担当FPではなく「実際に登録した人」
      // （createdBy／authorId）を基準に集計する（担当FPと入力者が異なるケースがあるため）
      const newCustomersThisMonth = customers.filter(c => isThisMonth(c.createdAt))
      const referralsByCreator = new Map<string, number>()
      for (const c of referralCasesThisMonth) {
        referralsByCreator.set(c.createdBy, (referralsByCreator.get(c.createdBy) ?? 0) + 1)
      }

      groupStats.value = groupIds.map((gid) => {
        const members = users.value.filter(u => u.groupId === gid && !u.isWithdrawn)

        const totalCustomers = allCustomers.value.filter(c => customerBelongsToGroup(c, gid)).length

        const memberStats: GroupMemberStat[] = members
          .map((u) => {
            const newPersonalData = newCustomersThisMonth.filter(c => c.createdBy === u.uid).length
            const referralCount   = referralsByCreator.get(u.uid) ?? 0
            const activityReports = portalStore.posts.value.filter(p =>
              isThisMonth(p.createdAt) && p.authorId === u.uid,
            ).length
            return { uid: u.uid, name: u.displayName, newPersonalData, referralCount, activityReports }
          })
          .sort((a, b) =>
            (b.newPersonalData + b.referralCount + b.activityReports)
            - (a.newPersonalData + a.referralCount + a.activityReports),
          )

        return {
          id: gid,
          label: groupLabelById.get(gid) ?? gid,
          color: getGroupColor(gid),
          memberCount: members.length,
          totalCustomers,
          newPersonalData: memberStats.reduce((sum, m) => sum + m.newPersonalData, 0),
          referralCount:   memberStats.reduce((sum, m) => sum + m.referralCount, 0),
          activityReports: memberStats.reduce((sum, m) => sum + m.activityReports, 0),
          members: memberStats,
        }
      })

      // ── 新規顧客獲得数推移（直近6ヶ月・グループ別、パーソナルデータの登録日基準） ──
      const now = new Date()
      const recentMonths = Array.from({ length: 6 }, (_, i) => {
        const d = new Date(now.getFullYear(), now.getMonth() - (5 - i), 1)
        return { year: d.getFullYear(), month: d.getMonth(), label: `${d.getMonth() + 1}月` }
      })
      monthlyTrend.value = recentMonths.map(({ year, month, label }) => {
        const byGroup: Record<string, number> = {}
        let total = 0
        for (const gid of groupIds) {
          const count = customers.filter((c) => {
            const date = toDate(c.createdAt)
            return !!date && date.getFullYear() === year && date.getMonth() === month
              && customerBelongsToGroup(c, gid)
          }).length
          byGroup[gid] = count
          total += count
        }
        return { month: label, byGroup, total }
      })

      // ── サービス別：登録件数（投稿数）・当月成約数 ──
      const rows: ServiceStat[] = Object.keys(SERVICE_LABELS).map((type) => {
        if (type === 'lifeInsurance') {
          const contractCount = liCases.value.filter(c => isContracted(c.progressStatus ?? '') && isThisMonth(c.updatedAt)).length
          return { type, label: SERVICE_LABELS[type], postCount: liCases.value.length, contractCount }
        }
        return {
          type,
          label: SERVICE_LABELS[type] ?? type,
          postCount: caseCounts[type] ?? 0,
          contractCount: contractedCounts[type] ?? 0,
        }
      })
      serviceRanking.value = rows
        .filter(r => r.postCount > 0)
        .sort((a, b) => b.postCount - a.postCount)
        .slice(0, 8)

      // ── FP別 生命保険成約件数ランキング（今月） ──
      // assignedFpUid（uid）が分かっていればuidで集計し、同姓同名ユーザーの成約が
      // 1人分に合算されたり、表示される所属・役職が別人のものになったりしないようにする。
      // uidが無い過去データ（CSV取込分等）のみ、従来通り氏名で集計する
      const byUid = new Map(users.value.map(u => [u.uid, u]))
      const fpCounts = new Map<string, { name: string; uid: string | null; contracts: number }>()
      for (const c of liCases.value) {
        if (!c.assignedFpName || !isContracted(c.progressStatus ?? '') || !isThisMonth(c.updatedAt)) continue
        const key = c.assignedFpUid ? `uid:${c.assignedFpUid}` : `name:${c.assignedFpName}`
        const entry = fpCounts.get(key)
        if (entry) {
          entry.contracts++
        } else {
          fpCounts.set(key, { name: c.assignedFpName, uid: c.assignedFpUid ?? null, contracts: 1 })
        }
      }
      fpRanking.value = [...fpCounts.values()]
        .map(({ name, uid, contracts }) => {
          const u = uid ? byUid.get(uid) : byName.get(name)
          return {
            uid:        u?.uid ?? null,
            name,
            groupLabel: u?.groupId ? (groupLabelById.get(u.groupId) ?? u.groupId) : '',
            position:   u?.position ?? '',
            contracts,
          }
        })
        .sort((a, b) => b.contracts - a.contracts)
        .slice(0, 10)

      loaded.value = true
    } finally {
      loading.value = false
    }
  }

  // ── 個人ダッシュボード（一般FP）の当月実績 ──
  const loadMyStats = async (force = false) => {
    if (myStatsLoaded.value && !force) return
    const uid = authStore.user?.uid
    const displayName = authStore.user?.displayName
    if (!uid) return
    myStatsLoading.value = true
    try {
      const [, , referrals, otherContractCount] = await Promise.all([
        fetchLiCases(),
        portalStore.fetchAllPosts(),
        fetchReferralsByUser(uid),
        fetchContractedCountForAssigneeThisMonth(uid, monthStart()),
      ])

      const activityCount = portalStore.posts.value.filter(p =>
        isThisMonth(p.createdAt) && p.authorId === uid,
      ).length

      // assignedFpUidが分かっている案件はuidで判定し、同姓同名の他人の成約を
      // 自分の実績として（またはその逆で）カウントしないようにする。uidが無い
      // 過去データ（CSV取込分等）のみ従来通り氏名で判定する
      const liContractCount = liCases.value.filter(c =>
        (c.assignedFpUid ? c.assignedFpUid === uid : c.assignedFpName === displayName)
        && isContracted(c.progressStatus ?? '') && isThisMonth(c.updatedAt),
      ).length

      const referralCount = referrals.filter(r => isThisMonth(r.createdAt)).length

      myStats.value = {
        activityCount,
        contractCount: liContractCount + otherContractCount,
        referralCount,
      }
      myStatsLoaded.value = true
    } finally {
      myStatsLoading.value = false
    }
  }

  return { loading, groupStats, serviceRanking, fpRanking, monthlyTrend, load, myStats, myStatsLoading, loadMyStats }
}
