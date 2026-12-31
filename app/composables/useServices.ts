import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  addDoc,
  updateDoc,
  deleteDoc,
  writeBatch,
  query,
  where,
  orderBy,
  limit,
  startAfter,
  getCountFromServer,
  serverTimestamp,
  arrayUnion,
  Timestamp,
  type DocumentData,
  type QueryDocumentSnapshot,
} from 'firebase/firestore'
import type { ServiceCase, ServiceCaseForm, ServiceType, ServiceStatus, ServiceProgressReport } from '~/types/service'
import { useAuthStore } from '~/stores/auth'

// lifeInsuranceは実データがこのサブコレクションではなく専用のlifeInsuranceCasesコレクションに
// 保存されているため（他のアプリとは異なる例外）、ここでの集計では常に0件になる。
// 呼び出し側（顧客のアプリ連携状況等）はuseLifeInsuranceCases側の件数と合算する必要がある
const ALL_SERVICE_TYPES: ServiceType[] = [
  'lifeInsurance', 'fireInsurance', 'autoInsurance',
  'realEstatePurchase', 'realEstateSale', 'realEstateRental',
  'homeLoan', 'jobChange', 'seniorPlanning',
  'communication', 'hikari', 'moving', 'renovation',
  'travel', 'bridal', 'legal', 'inheritance',
  'companySetup', 'waterServer',
]

const toCase = (id: string, data: DocumentData): ServiceCase => ({
  id,
  ...data,
}) as ServiceCase

// Firestoreはフィールド値にundefinedを許可せずエラーになるため、送信前に取り除く
const stripUndefined = <T extends Record<string, any>>(obj: T): T => {
  const result = {} as T
  for (const key of Object.keys(obj) as (keyof T)[]) {
    if (obj[key] !== undefined) result[key] = obj[key]
  }
  return result
}

export const useServices = () => {
  const { $db } = useNuxtApp()
  const authStore = useAuthStore()

  const casesRef = (customerId: string, serviceType: ServiceType) =>
    collection($db, 'customers', customerId, 'services', serviceType, 'cases')

  // ===== 案件一覧取得 =====
  const fetchCases = async (customerId: string, serviceType: ServiceType): Promise<ServiceCase[]> => {
    const q = query(casesRef(customerId, serviceType), orderBy('updatedAt', 'desc'))
    const snap = await getDocs(q)
    return snap.docs.map(d => toCase(d.id, d.data()))
  }

  // ===== 全顧客・全サービスタイプの案件を横断取得 =====
  // customers/{customerId}/services/{serviceType}/cases のサブコレクションは顧客ごとに
  // 分かれているため、collectionGroupクエリで「cases」という名前の全サブコレクションを
  // 横断取得する。where/orderByを付けるとコレクショングループ用の複合インデックスを
  // 別途Firestore側に作成する必要があり（このリポジトリのCIはFirestoreのインデックス・
  // ルールを自動デプロイしない）、絞り込み・並び替えなしの単純な取得にとどめ、
  // フィルタ・ソートは呼び出し側でクライアント処理する
  const fetchAllCases = async (): Promise<ServiceCase[]> => {
    const snap = await getDocs(collectionGroup($db, 'cases'))
    return snap.docs.map(d => toCase(d.id, d.data()))
  }

  // ===== リマインダーが設定されている案件のみを全顧客横断で取得 =====
  // リマインダー一覧画面向け。reminderDateが設定されている案件は全体のごく一部のため、
  // fetchAllCases()で全件取得してからクライアント側で絞り込むより大幅に軽量になる。
  // 文字列の範囲検索（空文字より大きい＝非空）のため、customerId等と同様に
  // firestore.indexes.jsonのfieldOverridesでCOLLECTION_GROUPスコープを有効化する必要がある
  const fetchCasesWithReminders = async (): Promise<ServiceCase[]> => {
    const snap = await getDocs(query(collectionGroup($db, 'cases'), where('reminderDate', '>', '')))
    return snap.docs.map(d => toCase(d.id, d.data()))
  }

  // ===== 指定サービスタイプの案件を全顧客横断で取得 =====
  // 以前は全顧客・全サービスタイプ分（19アプリ分）を丸ごと取得してからクライアント側で
  // このserviceTypeだけに絞り込んでいたが、アプリ別の案件一覧を開くたびに他18アプリ分の
  // データまで毎回ダウンロードすることになり無駄が大きかった。where句（単一条件の等価
  // 比較のみ、並び替えは付けない）でFirestore側に絞り込みを任せる。単一条件のみなので
  // 複合インデックスは不要だが、collectionGroupクエリでこのフィールドを使うには
  // firestore.indexes.jsonのfieldOverridesでCOLLECTION_GROUPスコープを有効化する
  // 必要がある（デプロイ時に手動でfirestore:indexesの反映が必要）
  const fetchAllCasesForType = async (serviceType: ServiceType): Promise<ServiceCase[]> => {
    const snap = await getDocs(query(collectionGroup($db, 'cases'), where('serviceType', '==', serviceType)))
    return snap.docs.map(d => toCase(d.id, d.data()))
  }

  // ===== 指定サービスタイプ（アプリ管理で作成したカスタムアプリも含む）で、
  // 指定日時以降に登録された案件を取得する =====
  // チームダッシュボードの「当月の登録数」集計向け（地方紹介アプリ等）。serviceTypeは
  // 固定19アプリに限らずAppDefのIDも渡せるよう文字列で受け取る。serviceType+createdAtの
  // 複合インデックスが必要（firestore.indexes.jsonに定義、CIで自動デプロイされる）
  const fetchCasesCreatedSinceByServiceType = async (serviceType: string, since: Date): Promise<ServiceCase[]> => {
    const snap = await getDocs(query(
      collectionGroup($db, 'cases'),
      where('serviceType', '==', serviceType),
      where('createdAt', '>=', since),
    ))
    return snap.docs.map(d => toCase(d.id, d.data()))
  }

  // ===== 指定サービスタイプの案件をページ単位で取得 =====
  // 一覧を開いた時点で全件（数百〜数千件）を丸ごと取得すると読み込みが重くなるため、
  // 既定では上位N件だけを取得し、「もっと見る」で続きを取得する。serviceTypeでの絞り込みに
  // 加えてupdatedAtで並び替える複合クエリになるため、firestore.indexes.jsonに
  // collectionGroupスコープの複合インデックスを追加し、手動でfirestore:indexesの
  // 反映が必要（fetchAllCasesForTypeの単一条件のみのクエリとは別に必要になる）
  const CASES_PAGE_SIZE = 25
  const fetchCasesPageForType = async (
    serviceType: ServiceType,
    cursor?: QueryDocumentSnapshot,
  ): Promise<{ cases: ServiceCase[]; lastDoc: QueryDocumentSnapshot | null; hasMore: boolean }> => {
    const constraints = [where('serviceType', '==', serviceType), orderBy('updatedAt', 'desc'), limit(CASES_PAGE_SIZE)]
    if (cursor) constraints.push(startAfter(cursor))
    const snap = await getDocs(query(collectionGroup($db, 'cases'), ...constraints))
    return {
      cases: snap.docs.map(d => toCase(d.id, d.data())),
      lastDoc: snap.docs[snap.docs.length - 1] ?? null,
      hasMore: snap.docs.length === CASES_PAGE_SIZE,
    }
  }

  // ===== 指定サービスタイプ + 詳細条件（ステータス・担当者・担当未来設計士、
  // 任意の組み合わせ）でのページ単位取得 =====
  // 顧客名・会社名・備考のような自由記述の検索はFirestoreで部分一致検索ができないため
  // 全件取得が必要だが、ステータス・担当者（assigneeUid）・担当未来設計士（plannerUid）は
  // ケースドキュメントの固定フィールドのため、serviceTypeとの複合インデックスを追加の上で
  // Firestore側に絞り込みを任せられる。この3条件は自由に組み合わせて同時指定できるよう、
  // firestore.indexes.jsonに単独3種・2つの組み合わせ3種・3つ全ての組み合わせ1種、
  // 計7種の複合インデックスを用意済み（手動でのfirestore:indexesデプロイが必要）
  type CaseDetailFilters = Partial<{ status: string; assigneeUid: string; plannerUid: string }>
  const fetchCasesPageForTypeFiltered = async (
    serviceType: ServiceType,
    filters: CaseDetailFilters,
    cursor?: QueryDocumentSnapshot,
  ): Promise<{ cases: ServiceCase[]; lastDoc: QueryDocumentSnapshot | null; hasMore: boolean }> => {
    const constraints = [where('serviceType', '==', serviceType)]
    if (filters.status) constraints.push(where('status', '==', filters.status))
    if (filters.assigneeUid) constraints.push(where('assigneeUid', '==', filters.assigneeUid))
    if (filters.plannerUid) constraints.push(where('plannerUid', '==', filters.plannerUid))
    constraints.push(orderBy('updatedAt', 'desc'), limit(CASES_PAGE_SIZE))
    if (cursor) constraints.push(startAfter(cursor))
    const snap = await getDocs(query(collectionGroup($db, 'cases'), ...constraints))
    return {
      cases: snap.docs.map(d => toCase(d.id, d.data())),
      lastDoc: snap.docs[snap.docs.length - 1] ?? null,
      hasMore: snap.docs.length === CASES_PAGE_SIZE,
    }
  }

  // ===== 顧客1人分の、各サービスタイプごとの案件件数 =====
  // 以前はcustomers/[id]/services/index.vue（アプリ連携状況の一覧）が、全顧客・全19アプリ
  // 横断のcollectionGroupクエリでドキュメント本体を丸ごと取得してからこの顧客のcustomerIdで
  // クライアント側に絞り込んでいたが、ドキュメント本体ではなく件数だけをFirestore側で集計する
  // getCountFromServer()を使い、この顧客のサブコレクションだけを問い合わせるようにする
  // （lifeInsuranceは対象外。呼び出し側でuseLifeInsuranceCases().fetchCountForCustomer()と合算する）
  const fetchCaseCountsForCustomer = async (customerId: string): Promise<Record<string, number>> => {
    const results = await Promise.all(
      ALL_SERVICE_TYPES.filter(t => t !== 'lifeInsurance').map(async (type) => {
        const snap = await getCountFromServer(casesRef(customerId, type))
        return [type, snap.data().count] as const
      }),
    )
    return Object.fromEntries(results.filter(([, count]) => count > 0))
  }

  // ===== 全顧客横断・サービスタイプごとの「今月成約」件数 =====
  // チーム統計（サービス別ランキング）向け。以前はfetchAllCases()で全顧客・全19アプリ分の
  // 全期間の案件を丸ごと取得してからクライアント側で絞り込んでいたが、型ごとに
  // status・updatedAtの範囲条件を付けた件数集計に変更する。
  // 注意: 案件一覧（orderBy('updatedAt','desc')を明示的に使う画面）向けの既存の複合
  // インデックス（serviceType+status+updatedAt DESC）は、このクエリでは使えない。
  // このクエリはorderByを指定していないため暗黙の昇順ソートになり、Firestoreが
  // 内部的に付与するドキュメントID（__name__）の並び順もASCENDINGになる一方、
  // 既存インデックスは（updatedAt DESCに合わせて）__name__もDESCENDINGで作られて
  // いるため一致しない（firestore.indexes.jsonのupdatedAt ASCENDING版を参照）
  const fetchContractedCountsByTypeThisMonth = async (monthStart: Date): Promise<Record<string, number>> => {
    const results = await Promise.all(
      ALL_SERVICE_TYPES.filter(t => t !== 'lifeInsurance').map(async (type) => {
        const snap = await getCountFromServer(query(
          collectionGroup($db, 'cases'),
          where('serviceType', '==', type),
          where('status', '==', 'contracted'),
          where('updatedAt', '>=', monthStart),
        ))
        return [type, snap.data().count] as const
      }),
    )
    return Object.fromEntries(results)
  }

  // ===== 指定した担当者（assigneeUid）の、今月の成約件数（全サービスタイプ横断） =====
  // 個人実績（チーム統計の「個人ダッシュボード」）向け。型ごとに問い合わせて合算する
  // （serviceType+status+assigneeUid+updatedAtの既存の複合インデックスを利用できる）
  const fetchContractedCountForAssigneeThisMonth = async (uid: string, monthStart: Date): Promise<number> => {
    const counts = await Promise.all(
      ALL_SERVICE_TYPES.filter(t => t !== 'lifeInsurance').map(async (type) => {
        const snap = await getCountFromServer(query(
          collectionGroup($db, 'cases'),
          where('serviceType', '==', type),
          where('assigneeUid', '==', uid),
          where('status', '==', 'contracted'),
          where('updatedAt', '>=', monthStart),
        ))
        return snap.data().count
      }),
    )
    return counts.reduce((sum, n) => sum + n, 0)
  }

  // ===== 全顧客横断・サービスタイプごとの件数 =====
  // プロダクトアプリ一覧（/services）のアプリごとの件数表示用。以前はfetchAllCases()で
  // 全顧客・全19アプリ分のドキュメント本体を丸ごと取得してからクライアント側でserviceType
  // ごとに集計していたが、件数だけで十分なためgetCountFromServer()で型ごとに集計取得する
  // （lifeInsuranceは対象外。呼び出し側でuseLifeInsuranceCases側の件数と合算する）
  const fetchCaseCountsByType = async (): Promise<Record<string, number>> => {
    const results = await Promise.all(
      ALL_SERVICE_TYPES.filter(t => t !== 'lifeInsurance').map(async (type) => {
        const snap = await getCountFromServer(query(collectionGroup($db, 'cases'), where('serviceType', '==', type)))
        return [type, snap.data().count] as const
      }),
    )
    return Object.fromEntries(results)
  }

  // ===== 指定した顧客群が、各サービスタイプにどれだけ紐づいているか =====
  // アポ状況分析の「売上への移行率」向け。顧客1人ずつ19アプリ分を問い合わせると
  // 件数が掛け算で膨らむため、collectionGroupクエリのcustomerId（in検索）で
  // 一括取得する（単一条件の等価検索のみのため複合インデックスは不要）。
  // lifeInsuranceは対象外（呼び出し側でuseLifeInsuranceCases側の結果と合算する）
  const CHUNK_SIZE = 30
  const chunkIds = (arr: string[]): string[][] => {
    const out: string[][] = []
    for (let i = 0; i < arr.length; i += CHUNK_SIZE) out.push(arr.slice(i, i + CHUNK_SIZE))
    return out
  }
  const fetchCaseLinksForCustomers = async (customerIds: string[]): Promise<Map<string, Set<ServiceType>>> => {
    const result = new Map<string, Set<ServiceType>>()
    if (customerIds.length === 0) return result
    const snaps = await Promise.all(
      chunkIds(customerIds).map(ids => getDocs(query(collectionGroup($db, 'cases'), where('customerId', 'in', ids)))),
    )
    for (const snap of snaps) {
      for (const d of snap.docs) {
        const data = d.data()
        const customerId = data.customerId as string
        const serviceType = data.serviceType as ServiceType
        if (!customerId || !serviceType) continue
        if (!result.has(customerId)) result.set(customerId, new Set())
        result.get(customerId)!.add(serviceType)
      }
    }
    return result
  }

  // ===== 全サービスタイプのサマリー =====
  const fetchAllServiceSummaries = async (customerId: string) => {
    const results = await Promise.all(
      ALL_SERVICE_TYPES.map(async (type) => {
        const q = query(casesRef(customerId, type), orderBy('updatedAt', 'desc'), limit(1))
        const snap = await getDocs(q)
        return {
          serviceType: type,
          caseCount: snap.size,
          latestStatus: snap.docs[0]?.data().status,
          latestUpdatedAt: snap.docs[0]?.data().updatedAt,
        }
      })
    )

    return results.filter(r => r.caseCount > 0)
  }

  // ===== 1件取得 =====
  const fetchCase = async (customerId: string, serviceType: ServiceType, caseId: string): Promise<ServiceCase | null> => {
    const ref = doc($db, 'customers', customerId, 'services', serviceType, 'cases', caseId)
    const snap = await getDoc(ref)
    if (!snap.exists()) return null
    return toCase(snap.id, snap.data())
  }

  // ===== 新規作成 =====
  // createdAt/updatedAtはCSVインポート（kintone移行）で過去の日時を引き継ぎたい場合のみ
  // formに指定する（通常の新規作成画面では指定されず、従来通りserverTimestamp()になる）
  const createCase = async (customerId: string, serviceType: ServiceType, form: ServiceCaseForm): Promise<string> => {
    const { createdAt, updatedAt, ...rest } = form
    const ref = await addDoc(casesRef(customerId, serviceType), {
      ...stripUndefined(rest),
      customerId,
      serviceType,
      createdBy: authStore.user?.uid,
      updatedBy: authStore.user?.uid,
      createdAt: createdAt ? Timestamp.fromDate(createdAt) : serverTimestamp(),
      updatedAt: updatedAt ? Timestamp.fromDate(updatedAt) : serverTimestamp(),
    })
    return ref.id
  }

  // ===== 更新 =====
  const updateCase = async (customerId: string, serviceType: ServiceType, caseId: string, form: Partial<ServiceCaseForm>): Promise<void> => {
    const ref = doc($db, 'customers', customerId, 'services', serviceType, 'cases', caseId)
    await updateDoc(ref, {
      ...stripUndefined(form),
      updatedBy: authStore.user?.uid,
      updatedAt: serverTimestamp(),
    })
  }

  // ===== 削除 =====
  const deleteCase = async (customerId: string, serviceType: ServiceType, caseId: string): Promise<void> => {
    await deleteDoc(doc($db, 'customers', customerId, 'services', serviceType, 'cases', caseId))
  }

  // ===== 指定サービスタイプの案件を全件削除（アプリ管理の危険な操作用） =====
  // 削除対象はこのアプリ（serviceType）の案件データのみ。顧客マスタ
  // （customers/{customerId}）自体は一切削除しない
  const deleteAllCasesForType = async (serviceType: ServiceType): Promise<number> => {
    const snap = await getDocs(query(collectionGroup($db, 'cases'), where('serviceType', '==', serviceType)))
    const refs = snap.docs.map(d => d.ref)
    const CHUNK = 400
    for (let i = 0; i < refs.length; i += CHUNK) {
      const batch = writeBatch($db)
      refs.slice(i, i + CHUNK).forEach(ref => batch.delete(ref))
      await batch.commit()
    }
    return refs.length
  }

  // ===== ステータス・進捗報告更新 =====
  const updateCaseStatus = async (customerId: string, serviceType: ServiceType, caseId: string, newStatus: ServiceStatus, oldStatus: ServiceStatus): Promise<void> => {
    const report: Partial<ServiceProgressReport> = {
      id:         `rep_${Date.now()}`,
      authorUid:  authStore.user?.uid,
      authorName: authStore.user?.displayName,
      content:    `ステータスを「${newStatus}」に変更しました。`,
      statusFrom: oldStatus,
      statusTo:   newStatus,
      createdAt:  serverTimestamp() as any,
    }

    try {
      const ref = doc($db, 'customers', customerId, 'services', serviceType, 'cases', caseId)
      await updateDoc(ref, {
        status:    newStatus,
        reports:   arrayUnion(report),
        updatedBy: authStore.user?.uid,
        updatedAt: serverTimestamp(),
      })
    } catch (e) {
      console.warn('Mock: Status updated to', newStatus)
    }
  }

  const addProgressReport = async (customerId: string, serviceType: ServiceType, caseId: string, content: string): Promise<void> => {
    const report: Partial<ServiceProgressReport> = {
      id:         `rep_${Date.now()}`,
      authorUid:  authStore.user?.uid,
      authorName: authStore.user?.displayName,
      content,
      createdAt:  serverTimestamp() as any,
    }

    try {
      const ref = doc($db, 'customers', customerId, 'services', serviceType, 'cases', caseId)
      await updateDoc(ref, {
        reports:   arrayUnion(report),
        updatedBy: authStore.user?.uid,
        updatedAt: serverTimestamp(),
      })
    } catch (e) {
      console.warn('Mock: Report added:', content)
    }
  }

  return {
    fetchCases,
    fetchAllCases,
    fetchCasesWithReminders,
    fetchAllCasesForType,
    fetchCasesCreatedSinceByServiceType,
    fetchCasesPageForType,
    fetchCasesPageForTypeFiltered,
    fetchCaseCountsForCustomer,
    fetchCaseCountsByType,
    fetchContractedCountsByTypeThisMonth,
    fetchContractedCountForAssigneeThisMonth,
    fetchCaseLinksForCustomers,
    fetchAllServiceSummaries,
    fetchCase,
    createCase,
    updateCase,
    deleteCase,
    deleteAllCasesForType,
    updateCaseStatus,
    addProgressReport,
  }
}
