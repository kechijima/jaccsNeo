/**
 * 業務ツールアプリ: 組合所属変更
 * kumiaiTransfers コレクションを利用する簡易CRUD
 */
import {
  collection, doc, addDoc, updateDoc, deleteDoc, getDocs, query, orderBy,
  serverTimestamp, Timestamp, type DocumentData,
} from 'firebase/firestore'
import { KUMIAI_TRANSFER_TYPE_LABELS, type KumiaiTransferRecord, type KumiaiTransferForm } from '~/types/tools'
import type { AppUser } from '~/types/user'
import { useAuthStore } from '~/stores/auth'
import { useNotifications } from '~/composables/useNotifications'
import { useUsers } from '~/composables/useUsers'

const toRecord = (id: string, data: DocumentData): KumiaiTransferRecord => ({
  id,
  requestType:        data.requestType ?? 'new',
  kumiaiName:         data.kumiaiName ?? '',
  memberName:         data.memberName ?? '',
  kana:               data.kana,
  age:                data.age,
  applyMonth:         data.applyMonth,
  priorOccupation:    data.priorOccupation,
  groupNames:         data.groupNames ?? [],
  mainDirector:       data.mainDirector,
  subDirector:        data.subDirector,
  referrer:           data.referrer,
  newPlan:            data.newPlan,
  launchDate:         data.launchDate,
  day100Date:         data.day100Date,
  jaccsRegistered:    data.jaccsRegistered,
  selfIntroPosted:    data.selfIntroPosted,
  profileEdited:      data.profileEdited,
  invoiceRegistered:  data.invoiceRegistered,
  invoiceNumber:      data.invoiceNumber,
  billingAddress:     data.billingAddress,
  currentPlan:        data.currentPlan,
  planChangeEmail:    data.planChangeEmail,
  priorMainDirector:  data.priorMainDirector,
  newMainDirector:    data.newMainDirector,
  priorSubDirector:   data.priorSubDirector,
  newSubDirector:     data.newSubDirector,
  day50Date:          data.day50Date,
  priorKumiaiName:    data.priorKumiaiName,
  newKumiaiName:      data.newKumiaiName,
  priorGroupName:     data.priorGroupName,
  newGroupName:       data.newGroupName,
  note:               data.note,
  createdByUid:       data.createdByUid ?? '',
  createdByName:      data.createdByName ?? '',
  createdAt:          data.createdAt,
  updatedAt:          data.updatedAt,
})

const buildPayload = (form: KumiaiTransferForm) => ({
  requestType:        form.requestType,
  kumiaiName:         form.kumiaiName,
  memberName:         form.memberName,
  kana:               form.kana || '',
  age:                form.age ?? null,
  applyMonth:         form.applyMonth || '',
  priorOccupation:    form.priorOccupation || '',
  groupNames:         form.groupNames ?? [],
  mainDirector:       form.mainDirector || '',
  subDirector:        form.subDirector || '',
  referrer:           form.referrer || '',
  newPlan:            form.newPlan || '',
  launchDate:         form.launchDate || '',
  day100Date:         form.day100Date || '',
  jaccsRegistered:    form.jaccsRegistered || '未済',
  selfIntroPosted:    form.selfIntroPosted || '未済',
  profileEdited:      form.profileEdited || '未済',
  invoiceRegistered:  form.invoiceRegistered || '無',
  invoiceNumber:      form.invoiceNumber || '',
  billingAddress:     form.billingAddress || '',
  currentPlan:        form.currentPlan || '',
  planChangeEmail:    form.planChangeEmail || '',
  priorMainDirector:  form.priorMainDirector || '',
  newMainDirector:    form.newMainDirector || '',
  priorSubDirector:   form.priorSubDirector || '',
  newSubDirector:     form.newSubDirector || '',
  day50Date:          form.day50Date || '',
  priorKumiaiName:    form.priorKumiaiName || '',
  newKumiaiName:      form.newKumiaiName || '',
  priorGroupName:     form.priorGroupName || '',
  newGroupName:       form.newGroupName || '',
  note:               form.note || '',
})

export const useKumiaiTransfers = () => {
  const { $db } = useNuxtApp()
  const authStore = useAuthStore()
  const { sendNotification } = useNotifications()
  const { fetchUsers } = useUsers()

  const col = () => collection($db, 'kumiaiTransfers')

  const fetchAll = async (): Promise<KumiaiTransferRecord[]> => {
    const snap = await getDocs(query(col(), orderBy('createdAt', 'desc')))
    return snap.docs.map(d => toRecord(d.id, d.data()))
  }

  // 登録されたことを理事会メンバー・システム管理者へ通知する（CSV一括インポート時は対象外。
  // 過去データ720件分の通知が一斉に飛んでしまうのを避けるため）
  const notifyReviewers = async (form: KumiaiTransferForm, recordId: string): Promise<void> => {
    const users = await fetchUsers().catch(() => [] as AppUser[])
    const currentUid = authStore.user?.uid
    const reviewers = users.filter(u => (u.role === 'board' || u.role === 'system_admin') && u.uid !== currentUid)
    await Promise.all(reviewers.map(u => sendNotification(u.uid, {
      type:      'system',
      title:     '組合所属変更の登録があります',
      body:      `${authStore.user?.displayName ?? '登録者'}さんが「${KUMIAI_TRANSFER_TYPE_LABELS[form.requestType]}」（${form.kumiaiName} ${form.memberName}）を登録しました。`,
      linkUrl:   '/tools/kumiai-transfers',
      relatedId: recordId,
    }).catch(() => {})))
  }

  const create = async (form: KumiaiTransferForm): Promise<string> => {
    const ref = await addDoc(col(), {
      ...buildPayload(form),
      createdByUid:  authStore.user?.uid ?? '',
      createdByName: authStore.user?.displayName ?? '',
      createdAt:     serverTimestamp(),
      updatedAt:     serverTimestamp(),
    })
    await notifyReviewers(form, ref.id)
    return ref.id
  }

  // CSVインポート専用。作成者・作成日時を指定できる（過去データの移行時に、
  // 実際の申請日時・申請者名をそのまま保持するため）。未指定の場合は
  // インポートを実行した本人・実行時刻になる
  const createFromImport = async (
    form: KumiaiTransferForm,
    meta?: { createdByName?: string; createdAt?: Date },
  ): Promise<string> => {
    const ref = await addDoc(col(), {
      ...buildPayload(form),
      createdByUid:  authStore.user?.uid ?? '',
      createdByName: meta?.createdByName || authStore.user?.displayName || '',
      createdAt:     meta?.createdAt ? Timestamp.fromDate(meta.createdAt) : serverTimestamp(),
      updatedAt:     serverTimestamp(),
    })
    return ref.id
  }

  const update = async (id: string, form: KumiaiTransferForm): Promise<void> => {
    await updateDoc(doc($db, 'kumiaiTransfers', id), {
      ...buildPayload(form),
      updatedAt: serverTimestamp(),
    })
  }

  const remove = async (id: string): Promise<void> => {
    await deleteDoc(doc($db, 'kumiaiTransfers', id))
  }

  return { fetchAll, create, createFromImport, update, remove }
}
