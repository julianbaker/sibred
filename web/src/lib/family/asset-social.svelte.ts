// family fork: a photo's likes and comments, kept once per photo, so the viewer's heart and Comments button, the
// Info panel's comments and Activity's comment posts show the same counts (P147 part 2, P153). Likes are anonymous
// (owner 2026-12-05): a count and whether you liked it, never who.
import {
  createFamilyComment,
  deleteFamilyComment,
  getFamilyComments,
  getFamilyLikes,
  likeFamilyAsset,
  unlikeFamilyAsset,
  type FamilyCommentResponseDto,
  type FamilyLikesResponseDto,
} from '@immich/sdk';

class AssetSocial {
  likes = $state<Record<string, FamilyLikesResponseDto>>({});
  comments = $state<Record<string, FamilyCommentResponseDto[]>>({});

  async loadLikes(assetId: string) {
    const likes = await getFamilyLikes({ id: assetId }).catch(() => null);
    if (likes) {
      this.likes[assetId] = likes;
    }
  }

  async loadComments(assetId: string) {
    const comments = await getFamilyComments({ id: assetId }).catch(() => null);
    if (comments) {
      this.comments[assetId] = comments;
    }
  }

  /** Likes or unlikes at once; the server's answer replaces the guess. */
  async toggleLike(assetId: string) {
    const before = this.likes[assetId] ?? { count: 0, likedByMe: false };
    const liked = !before.likedByMe;
    this.likes[assetId] = { count: Math.max(0, before.count + (liked ? 1 : -1)), likedByMe: liked };
    try {
      this.likes[assetId] = await (liked ? likeFamilyAsset({ id: assetId }) : unlikeFamilyAsset({ id: assetId }));
    } catch (error) {
      this.likes[assetId] = before;
      throw error;
    }
  }

  async addComment(assetId: string, text: string) {
    const comment = await createFamilyComment({ id: assetId, familyCommentCreateDto: { text } });
    this.comments[assetId] = [...(this.comments[assetId] ?? []), comment];
  }

  async deleteComment(assetId: string, commentId: string) {
    await deleteFamilyComment({ id: commentId });
    this.comments[assetId] = (this.comments[assetId] ?? []).filter(({ id }) => id !== commentId);
  }
}

export const assetSocial = new AssetSocial();
