import { AssetSocial } from '#lib/family/asset-social.svelte.ts';
import { eventManager } from '#lib/managers/event-manager.svelte.ts';

const mocks = vi.hoisted(() => ({
  getFamilyLikes: vi.fn(),
  likeFamilyAsset: vi.fn(),
  unlikeFamilyAsset: vi.fn(),
  getFamilyComments: vi.fn(),
  createFamilyComment: vi.fn(),
  deleteFamilyComment: vi.fn(),
}));
vi.mock('@immich/sdk', async (importOriginal) => ({ ...(await importOriginal<object>()), ...mocks }));

/** A promise to settle by hand, for answers that arrive out of order. */
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};

const comment = (id: string) => ({ id, text: id, userId: 'u', userName: 'U', createdAt: '', canDelete: true });

describe('AssetSocial (B230)', () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) {
      mock.mockReset();
    }
  });

  it('a slow first load does not overwrite a like made meanwhile', async () => {
    const social = new AssetSocial();
    const slow = deferred<{ count: number; likedByMe: boolean }>();
    mocks.getFamilyLikes.mockReturnValueOnce(slow.promise);
    mocks.likeFamilyAsset.mockResolvedValue({ count: 1, likedByMe: true });

    const loading = social.loadLikes('a');
    await social.toggleLike('a');
    slow.resolve({ count: 0, likedByMe: false });
    await loading;
    expect(social.likes.a).toEqual({ count: 1, likedByMe: true });
  });

  it('Like then Unlike quickly ends unliked, sent in order', async () => {
    const social = new AssetSocial();
    const order: string[] = [];
    const firstAnswer = deferred<{ count: number; likedByMe: boolean }>();
    mocks.likeFamilyAsset.mockImplementation(() => {
      order.push('like');
      return firstAnswer.promise;
    });
    mocks.unlikeFamilyAsset.mockImplementation(() => {
      order.push('unlike');
      return Promise.resolve({ count: 0, likedByMe: false });
    });

    const like = social.toggleLike('a');
    const unlike = social.toggleLike('a');
    expect(social.likes.a.likedByMe).toBe(false);
    firstAnswer.resolve({ count: 1, likedByMe: true });
    await Promise.all([like, unlike]);
    expect(order).toEqual(['like', 'unlike']);
    expect(social.likes.a).toEqual({ count: 0, likedByMe: false });
  });

  it('a comment shows once, even when a load that already has it lands first', async () => {
    const social = new AssetSocial();
    mocks.getFamilyComments.mockResolvedValue([comment('c1')]);
    mocks.createFamilyComment.mockResolvedValue(comment('c1'));
    await social.loadComments('a');
    await social.addComment('a', 'c1');
    expect(social.comments.a.map(({ id }) => id)).toEqual(['c1']);
  });

  it('a load from before a new comment does not make it vanish', async () => {
    const social = new AssetSocial();
    const slow = deferred<ReturnType<typeof comment>[]>();
    mocks.getFamilyComments.mockReturnValueOnce(slow.promise);
    mocks.createFamilyComment.mockResolvedValue(comment('c2'));
    const loading = social.loadComments('a');
    await social.addComment('a', 'c2');
    slow.resolve([]);
    await loading;
    expect(social.comments.a.map(({ id }) => id)).toEqual(['c2']);
  });

  it('asks for a photo once at a time, and not again while fresh', async () => {
    const social = new AssetSocial();
    mocks.getFamilyComments.mockResolvedValue([]);
    await Promise.all([social.loadComments('a'), social.loadComments('a'), social.loadComments('a')]);
    await social.loadComments('a');
    expect(mocks.getFamilyComments).toHaveBeenCalledTimes(1);
  });

  it('forgets everything on sign-out', async () => {
    const social = new AssetSocial();
    mocks.getFamilyLikes.mockResolvedValue({ count: 2, likedByMe: true });
    await social.loadLikes('a');
    eventManager.emit('AuthLogout');
    expect(social.likes).toEqual({});
    await social.loadLikes('a');
    expect(mocks.getFamilyLikes).toHaveBeenCalledTimes(2);
  });
});
