import {
  collection,
  doc,
  getDoc,
  getDocs,
  addDoc,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  onSnapshot,
  arrayUnion,
  arrayRemove,
  increment,
  runTransaction,
  writeBatch,
  Timestamp,
  getCountFromServer,
  startAfter,
  type DocumentData,
  type QueryDocumentSnapshot,
  type Unsubscribe,
} from 'firebase/firestore'
import type { Space, SpaceSummary, Post, Comment, SpaceForm, PostForm } from '~/types/portal'
import type { AppUser } from '~/types/user'
import { useAuthStore } from '~/stores/auth'
import { MOCK_SPACES, MOCK_POSTS } from '~/data/mock'

const toSpace = (id: string, data: DocumentData): Space => ({ id, ...data }) as Space
const toPost  = (id: string, data: DocumentData): Post  => ({ id, ...data }) as Post
const toComment = (id: string, data: DocumentData): Comment => ({ id, ...data }) as Comment

// Firestoreはフィールド値にundefinedを許可せずエラーになるため、送信前に取り除く
const stripUndefined = <T extends Record<string, any>>(obj: T): T => {
  const result = {} as T
  for (const key of Object.keys(obj) as (keyof T)[]) {
    if (obj[key] !== undefined) result[key] = obj[key]
  }
  return result
}

// スペースの実際のメンバーを算出する（個別追加 ∪ 対象グループ ∪ 対象権限）
export const resolveSpaceMembers = (space: Space, allUsers: AppUser[]): AppUser[] => {
  const uids = new Set(space.memberUids ?? [])
  const groupIds = space.targetGroupIds ?? []
  const roles = space.targetRoles ?? []

  const matched = allUsers.filter(u =>
    uids.has(u.uid) ||
    (u.groupId && groupIds.includes(u.groupId)) ||
    roles.includes(u.role),
  )

  const seen = new Set<string>()
  return matched.filter(u => (seen.has(u.uid) ? false : (seen.add(u.uid), true)))
}

export const useSpaces = () => {
  const { $db } = useNuxtApp()
  const authStore = useAuthStore()

  const spacesCol = () => collection($db, 'spaces')
  const postsCol  = (spaceId: string) => collection($db, 'spaces', spaceId, 'posts')
  const commentsCol = (spaceId: string, postId: string) =>
    collection($db, 'spaces', spaceId, 'posts', postId, 'comments')

  // ===== スペース一覧 =====
  const fetchSpaces = async (): Promise<SpaceSummary[]> => {
    const constraints: any[] = [where('isArchived', '==', false), orderBy('updatedAt', 'desc')]

    // 一般ユーザーは自分が参加しているスペースのみ
    if (!authStore.isSystemAdmin && !authStore.isBoard) {
      constraints.unshift(where('memberUids', 'array-contains', authStore.user?.uid ?? ''))
    }

    const q = query(spacesCol(), ...constraints)
    const snap = await getDocs(q)
    return snap.docs.map(d => {
      const data = d.data()
      return {
        id: d.id,
        name: data.name,
        type: data.type,
        groupId: data.groupId,
        memberCount: data.memberUids?.length ?? 0,
        isArchived: data.isArchived ?? false,
        lastPostAt: data.lastPostAt,
      } as SpaceSummary
    })
  }

  // ===== スペース取得 =====
  const fetchSpace = async (spaceId: string): Promise<Space | null> => {
    const snap = await getDoc(doc($db, 'spaces', spaceId))
    if (!snap.exists()) return null
    return toSpace(snap.id, snap.data())
  }

  // ===== 全スペース（管理者用） =====
  const fetchAllSpaces = async (): Promise<Space[]> => {
    try {
      const snap = await getDocs(query(spacesCol(), orderBy('createdAt', 'desc')))
      return snap.docs.map(d => toSpace(d.id, d.data()))
    } catch (e) {
      console.warn('Using mock spaces')
      return MOCK_SPACES
    }
  }

  // ===== スペース作成 =====
  const createSpace = async (form: SpaceForm): Promise<string> => {
    const ref = await addDoc(spacesCol(), {
      ...stripUndefined(form),
      memberUids: [authStore.user?.uid],
      adminUids:  [authStore.user?.uid],
      isArchived: false,
      postCount:  0,
      createdBy:  authStore.user?.uid,
      createdAt:  serverTimestamp(),
      updatedAt:  serverTimestamp(),
    })
    return ref.id
  }

  // ===== スペース更新 =====
  const updateSpace = async (spaceId: string, form: Partial<SpaceForm>): Promise<void> => {
    await updateDoc(doc($db, 'spaces', spaceId), {
      ...stripUndefined(form),
      updatedAt: serverTimestamp(),
    })
  }

  // ===== スペースアーカイブ =====
  const archiveSpace = async (spaceId: string, archive: boolean): Promise<void> => {
    await updateDoc(doc($db, 'spaces', spaceId), {
      isArchived: archive,
      updatedAt:  serverTimestamp(),
    })
  }

  // ===== メンバー追加/削除 =====
  const addMember = async (spaceId: string, uid: string): Promise<void> => {
    await updateDoc(doc($db, 'spaces', spaceId), {
      memberUids: arrayUnion(uid),
      updatedAt:  serverTimestamp(),
    })
  }

  const removeMember = async (spaceId: string, uid: string): Promise<void> => {
    await updateDoc(doc($db, 'spaces', spaceId), {
      memberUids: arrayRemove(uid),
      adminUids:  arrayRemove(uid),
      updatedAt:  serverTimestamp(),
    })
  }

  const toggleAdmin = async (spaceId: string, uid: string, isAdmin: boolean): Promise<void> => {
    await updateDoc(doc($db, 'spaces', spaceId), {
      adminUids: isAdmin ? arrayUnion(uid) : arrayRemove(uid),
      updatedAt: serverTimestamp(),
    })
  }

  // ===== 投稿一覧（リアルタイム） =====
  const subscribePosts = (spaceId: string, callback: (posts: Post[]) => void): Unsubscribe => {
    const q = query(postsCol(spaceId), orderBy('createdAt', 'desc'), limit(30))
    return onSnapshot(q, (snap) => {
      callback(snap.docs.map(d => toPost(d.id, d.data())))
    })
  }

  // ===== 投稿取得 =====
  // 投稿数が多いスペースでは初回表示の読み込みが重くなるため、1ページあたり
  // 10件に絞り、「もっと見る」で追加取得する
  const POSTS_PAGE_SIZE = 10

  // cursor（前回取得分の最後のドキュメント）を渡すと、その続きから次ページを取得する
  // （「もっと見る」形式のページネーション用）。戻り値のlastDocを次回呼び出しに渡す。
  // hasMoreは「取得件数がページサイズちょうどだったか」で簡易判定する（次ページが
  // ちょうど0件になるまで「もっと見る」が出ることがあるが、過不足なく動作する）
  const fetchPosts = async (
    spaceId: string,
    cursor?: QueryDocumentSnapshot,
  ): Promise<{ posts: Post[]; lastDoc: QueryDocumentSnapshot | null; hasMore: boolean }> => {
    const constraints = [orderBy('createdAt', 'desc'), limit(POSTS_PAGE_SIZE)]
    if (cursor) constraints.push(startAfter(cursor))
    const snap = await getDocs(query(postsCol(spaceId), ...constraints))
    return {
      posts: snap.docs.map(d => toPost(d.id, d.data())),
      lastDoc: snap.docs[snap.docs.length - 1] ?? null,
      hasMore: snap.docs.length === POSTS_PAGE_SIZE,
    }
  }

  // ===== 投稿単体取得（サムネイル＝ピン留め投稿の編集用） =====
  const fetchPost = async (spaceId: string, postId: string): Promise<Post | null> => {
    const snap = await getDoc(doc($db, 'spaces', spaceId, 'posts', postId))
    if (!snap.exists()) return null
    return toPost(snap.id, snap.data())
  }

  // ===== 投稿作成 =====
  const createPost = async (spaceId: string, form: PostForm): Promise<string> => {
    const { eventStartAt, eventEndAt, status, ...rest } = form
    const payload: Record<string, any> = stripUndefined(rest)
    if (eventStartAt) payload.eventStartAt = Timestamp.fromDate(new Date(eventStartAt))
    if (eventEndAt)   payload.eventEndAt   = Timestamp.fromDate(new Date(eventEndAt))
    const isDraft = status === 'draft'

    const ref = await addDoc(postsCol(spaceId), {
      spaceId,
      ...payload,
      status:         isDraft ? 'draft' : 'published',
      authorUid:      authStore.user?.uid,
      authorName:     authStore.user?.displayName,
      reactionCounts: {},
      commentCount:   0,
      isPinned:       false,
      createdAt:      serverTimestamp(),
      updatedAt:      serverTimestamp(),
    })

    // 下書きはスペースの投稿一覧・最終投稿日時に反映しない（公開時に初めて反映する）
    if (!isDraft) {
      await updateDoc(doc($db, 'spaces', spaceId), {
        lastPostAt: serverTimestamp(),
        postCount:  increment(1),
        updatedAt:  serverTimestamp(),
      })
    }

    return ref.id
  }

  // ===== 下書きを公開する（投稿一覧・最終投稿日時にこの時点で反映する） =====
  const publishPost = async (spaceId: string, postId: string, content?: string): Promise<void> => {
    await updateDoc(doc($db, 'spaces', spaceId, 'posts', postId), stripUndefined({
      status: 'published',
      content,
      updatedAt: serverTimestamp(),
    }))
    await updateDoc(doc($db, 'spaces', spaceId), {
      lastPostAt: serverTimestamp(),
      postCount:  increment(1),
      updatedAt:  serverTimestamp(),
    })
  }

  // ===== 投稿とカレンダーイベントの連携（イベントスペース専用） =====
  const linkPostToEvent = async (spaceId: string, postId: string, eventId: string): Promise<void> => {
    await updateDoc(doc($db, 'spaces', spaceId, 'posts', postId), {
      linkedEventId: eventId,
      updatedAt:     serverTimestamp(),
    })
  }

  // ===== 投稿更新 =====
  // 投稿者情報も最後に更新した人に更新する。通常の投稿編集は投稿者本人しか
  // 行えないため実質変化はないが、スペース設定のピン留め投稿（サムネイル）は
  // 別の管理者が後から内容を更新することがあり、その場合に最初に作成した人の
  // 投稿者情報のまま残ってしまっていたのを解消する
  const updatePost = async (spaceId: string, postId: string, content: string): Promise<void> => {
    await updateDoc(doc($db, 'spaces', spaceId, 'posts', postId), {
      content,
      authorUid:  authStore.user?.uid,
      authorName: authStore.user?.displayName,
      updatedAt:  serverTimestamp(),
    })
  }

  // ===== 投稿削除 =====
  const deletePost = async (spaceId: string, postId: string): Promise<void> => {
    const postRef = doc($db, 'spaces', spaceId, 'posts', postId)
    const snap = await getDoc(postRef)
    const wasDraft = snap.data()?.status === 'draft'
    await deleteDoc(postRef)
    // 下書きはpostCountに反映されていないため、公開済みの投稿の場合のみ減算する
    if (!wasDraft) {
      await updateDoc(doc($db, 'spaces', spaceId), { postCount: increment(-1) })
    }
  }

  // ===== スペース内の投稿をすべて削除（システム管理者のみ。活動報告スペースの
  // 内容をリセットしたい場合等に使用する。投稿本体だけでなく、コメント・リアクション
  // のサブコレクションも残したままだと孤立データになるため、合わせて削除する。
  // Firestoreの1バッチあたり上限（500件）を考慮し、400件ずつに分けてコミットする） =====
  const deleteAllPostsInSpace = async (spaceId: string): Promise<number> => {
    const snap = await getDocs(postsCol(spaceId))
    const postIds = snap.docs.map(d => d.id)

    const deleteSubcollection = async (postId: string, sub: string) => {
      const subSnap = await getDocs(collection($db, 'spaces', spaceId, 'posts', postId, sub))
      return subSnap.docs.map(d => d.ref)
    }

    const refsToDelete: ReturnType<typeof doc>[] = []
    for (const postId of postIds) {
      refsToDelete.push(...(await deleteSubcollection(postId, 'comments')))
      refsToDelete.push(...(await deleteSubcollection(postId, 'reactions')))
      refsToDelete.push(doc($db, 'spaces', spaceId, 'posts', postId))
    }

    const CHUNK = 400
    for (let i = 0; i < refsToDelete.length; i += CHUNK) {
      const batch = writeBatch($db)
      refsToDelete.slice(i, i + CHUNK).forEach(ref => batch.delete(ref))
      await batch.commit()
    }

    await updateDoc(doc($db, 'spaces', spaceId), { postCount: 0 })
    return postIds.length
  }

  // ===== 投稿数の自己修復 =====
  // postCount導入前に作成されたスペースはこのフィールドを持たないため、
  // サーバー側の集計クエリ（ドキュメント本体は取得しない、軽量な件数取得）で
  // 実際の件数を求めて書き戻す。30件超の投稿があるスペースでも正確に数えられる
  const syncPostCount = async (spaceId: string): Promise<number> => {
    const snap = await getCountFromServer(postsCol(spaceId))
    const count = snap.data().count
    await updateDoc(doc($db, 'spaces', spaceId), { postCount: count })
    return count
  }

  // ===== ピン留め =====
  const pinPost = async (spaceId: string, postId: string): Promise<void> => {
    await runTransaction($db, async (tx) => {
      // 既存のピン留め解除
      const spaceRef = doc($db, 'spaces', spaceId)
      const spaceSnap = await tx.get(spaceRef)
      const prevPinnedId = spaceSnap.data()?.pinnedPostId
      if (prevPinnedId && prevPinnedId !== postId) {
        tx.update(doc($db, 'spaces', spaceId, 'posts', prevPinnedId), { isPinned: false })
      }
      tx.update(doc($db, 'spaces', spaceId, 'posts', postId), { isPinned: true })
      tx.update(spaceRef, { pinnedPostId: postId })
    })
  }

  // ===== ピン留め解除（スペース設定のサムネイル削除用。投稿自体も削除する） =====
  // deletePost()は公開済み投稿のpostCountを正しく減算するため、それを再利用する
  const unpinAndDeletePost = async (spaceId: string, postId: string): Promise<void> => {
    await deletePost(spaceId, postId)
    await updateDoc(doc($db, 'spaces', spaceId), { pinnedPostId: '' })
  }

  // ===== リアクション（戻り値: 反応後の状態。true = 追加した / false = 解除した） =====
  const toggleReaction = async (spaceId: string, postId: string, emoji: string): Promise<boolean> => {
    const reactionRef = doc($db, 'spaces', spaceId, 'posts', postId, 'reactions', `${authStore.user?.uid}_${emoji}`)
    const reactionSnap = await getDoc(reactionRef)
    const postRef = doc($db, 'spaces', spaceId, 'posts', postId)

    if (reactionSnap.exists()) {
      await deleteDoc(reactionRef)
      await updateDoc(postRef, { [`reactionCounts.${emoji}`]: increment(-1) })
      return false
    } else {
      await setDoc(reactionRef, {
        emoji,
        uid: authStore.user?.uid,
        createdAt: serverTimestamp(),
      })
      await updateDoc(postRef, { [`reactionCounts.${emoji}`]: increment(1) })
      return true
    }
  }

  // ===== リアクションした人のuid一覧（誰がいいねしたか表示用） =====
  const fetchReactorUids = async (spaceId: string, postId: string, emoji: string): Promise<string[]> => {
    const q = query(
      collection($db, 'spaces', spaceId, 'posts', postId, 'reactions'),
      where('emoji', '==', emoji),
    )
    const snap = await getDocs(q)
    return snap.docs.map(d => d.data().uid as string).filter(Boolean)
  }

  // ===== コメント取得 =====
  const fetchComments = async (spaceId: string, postId: string): Promise<Comment[]> => {
    const q = query(commentsCol(spaceId, postId), orderBy('createdAt', 'asc'))
    const snap = await getDocs(q)
    return snap.docs.map(d => toComment(d.id, d.data()))
  }

  // ===== コメント作成 =====
  const createComment = async (spaceId: string, postId: string, content: string): Promise<void> => {
    await addDoc(commentsCol(spaceId, postId), {
      postId,
      spaceId,
      content,
      authorUid:  authStore.user?.uid,
      authorName: authStore.user?.displayName,
      createdAt:  serverTimestamp(),
    })
    await updateDoc(doc($db, 'spaces', spaceId, 'posts', postId), {
      commentCount: increment(1),
      updatedAt:    serverTimestamp(),
    })
  }

  // ===== コメント削除 =====
  const deleteComment = async (spaceId: string, postId: string, commentId: string): Promise<void> => {
    await deleteDoc(doc($db, 'spaces', spaceId, 'posts', postId, 'comments', commentId))
    await updateDoc(doc($db, 'spaces', spaceId, 'posts', postId), {
      commentCount: increment(-1),
    })
  }

  // ===== 初回移行：モックのスペース・投稿データをFirestoreへ一括投入 =====
  // 全体スペース(s001)・Reteraceグループ活動報告(s002)を含む既存6スペースを
  // data/mock.ts の内容のまま登録する（固定ID・冪等）
  const seedFromMock = async (): Promise<{ spaces: number; posts: number }> => {
    const uid = authStore.user?.uid ?? 'system'
    let spaceCount = 0
    let postCount = 0

    for (const s of MOCK_SPACES) {
      await setDoc(doc($db, 'spaces', s.id), {
        name:        s.name,
        description: s.description ?? '',
        type:        s.type,
        memberUids:  [uid],
        adminUids:   [uid],
        isArchived:  s.isArchived ?? false,
        isPinned:    s.isPinned ?? false,
        headerImage: s.headerImage || '',
        createdBy:   uid,
        createdAt:   serverTimestamp(),
        updatedAt:   serverTimestamp(),
      })
      spaceCount++

      const spacePosts = MOCK_POSTS[s.id] ?? []
      if (spacePosts.length > 0) {
        const batch = writeBatch($db)
        for (const p of spacePosts) {
          batch.set(doc($db, 'spaces', s.id, 'posts', p.id), {
            spaceId:        s.id,
            authorUid:      p.authorId,
            authorName:     p.authorName,
            content:        p.content,
            reactionCounts: p.reactions ?? {},
            commentCount:   0,
            isPinned:       p.isPinned ?? false,
            createdAt:      p.createdAt.toDate(),
            updatedAt:      p.createdAt.toDate(),
          })
          postCount++
        }
        await batch.commit()
      }
    }

    return { spaces: spaceCount, posts: postCount }
  }

  return {
    fetchSpaces,
    fetchSpace,
    fetchAllSpaces,
    createSpace,
    updateSpace,
    archiveSpace,
    addMember,
    removeMember,
    toggleAdmin,
    subscribePosts,
    fetchPosts,
    fetchPost,
    createPost,
    publishPost,
    linkPostToEvent,
    updatePost,
    deletePost,
    deleteAllPostsInSpace,
    syncPostCount,
    pinPost,
    unpinAndDeletePost,
    toggleReaction,
    fetchReactorUids,
    fetchComments,
    createComment,
    deleteComment,
    seedFromMock,
  }
}
