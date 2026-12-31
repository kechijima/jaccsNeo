import {
  collection,
  doc,
  getDocs,
  addDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  serverTimestamp,
  type DocumentData,
} from 'firebase/firestore'
import type { Referral, ReferralForm } from '~/types/referral'
import { useAuthStore } from '~/stores/auth'

const toReferral = (id: string, data: DocumentData): Referral => ({ id, ...data }) as Referral

export const useReferrals = () => {
  const { $db } = useNuxtApp()
  const authStore = useAuthStore()

  const referralsCol = () => collection($db, 'referrals')

  // ===== 顧客が紹介した人一覧 =====
  const fetchReferredBy = async (customerId: string): Promise<Referral[]> => {
    const q = query(
      referralsCol(),
      where('fromCustomerId', '==', customerId),
      orderBy('createdAt', 'desc'),
    )
    const snap = await getDocs(q)
    return snap.docs.map(d => toReferral(d.id, d.data()))
  }

  // ===== 顧客を紹介してくれた人一覧 =====
  const fetchReferredTo = async (customerId: string): Promise<Referral[]> => {
    const q = query(
      referralsCol(),
      where('toCustomerId', '==', customerId),
      orderBy('createdAt', 'desc'),
    )
    const snap = await getDocs(q)
    return snap.docs.map(d => toReferral(d.id, d.data()))
  }

  // ===== 指定ユーザーが登録した紹介関係一覧（チームダッシュボードの個人実績用） =====
  const fetchReferralsByUser = async (uid: string): Promise<Referral[]> => {
    const q = query(referralsCol(), where('createdBy', '==', uid))
    const snap = await getDocs(q)
    return snap.docs.map(d => toReferral(d.id, d.data()))
  }

  // 指定日時以降に登録された紹介関係のみを取得する（チームダッシュボードの当月紹介数
  // 集計向け。単一フィールドの範囲検索のみのため追加のインデックス設定は不要）
  const fetchReferralsCreatedSince = async (since: Date): Promise<Referral[]> => {
    const q = query(referralsCol(), where('createdAt', '>=', since))
    const snap = await getDocs(q)
    return snap.docs.map(d => toReferral(d.id, d.data()))
  }

  // ===== 紹介関係を登録 =====
  const createReferral = async (
    fromCustomerId: string,
    fromCustomerName: string,
    form: ReferralForm,
    toCustomerName: string,
  ): Promise<string> => {
    const ref = await addDoc(referralsCol(), {
      fromCustomerId,
      fromCustomerName,
      toCustomerId:   form.toCustomerId,
      toCustomerName,
      notes:          form.notes ?? '',
      createdBy:      authStore.user?.uid,
      createdAt:      serverTimestamp(),
    })
    return ref.id
  }

  // ===== 削除 =====
  const deleteReferral = async (referralId: string): Promise<void> => {
    await deleteDoc(doc($db, 'referrals', referralId))
  }

  return {
    fetchReferredBy,
    fetchReferredTo,
    fetchReferralsByUser,
    fetchReferralsCreatedSince,
    createReferral,
    deleteReferral,
  }
}
