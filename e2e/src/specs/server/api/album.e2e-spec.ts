import {
  addAssetsToAlbum,
  AlbumResponseDto,
  AlbumUserRole,
  AssetMediaResponseDto,
  AssetOrder,
  getAlbumInfo,
  LoginResponseDto,
  publishFamilyAlbum,
} from '@immich/sdk';
import { createUserDto } from 'src/fixtures.js';
import { errorDto } from 'src/responses.js';
import { app, asBearerAuth, utils } from 'src/utils.js';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';

// In a family an album is private to its owner until the owner publishes it. A published album is open to every
// member; the members the owner names as editors also add photos (and take away the ones they added). Only the
// owner renames, publishes, makes it private and chooses the editors. Nobody is added to an album one by one.
const user1PublishedWithEditor = 'user1PublishedWithEditor';
const user1Published = 'user1Published';
const user1NotShared = 'user1NotShared';
const user1PublishedNoEditor = 'user1PublishedNoEditor';
const user2PublishedWithEditor = 'user2PublishedWithEditor';
const user2NotShared = 'user2NotShared';
const user4DeletedAsset = 'user4DeletedAsset';
const user4Empty = 'user4Empty';

const publish = (accessToken: string, id: string, userIds: string[]) =>
  publishFamilyAlbum({ id, familyAlbumEditorsDto: { userIds } }, { headers: asBearerAuth(accessToken) });

describe('/albums', () => {
  let admin: LoginResponseDto;
  let user1: LoginResponseDto;
  let user1Asset1: AssetMediaResponseDto;
  let user1Asset2: AssetMediaResponseDto;
  let user4Asset1: AssetMediaResponseDto;
  let user1Albums: AlbumResponseDto[];
  let user2: LoginResponseDto;
  let user2Albums: AlbumResponseDto[];
  let deletedAssetAlbum: AlbumResponseDto;
  let user4: LoginResponseDto;

  beforeAll(async () => {
    await utils.resetDatabase();

    admin = await utils.adminSetup();

    [user1, user2, user4] = await Promise.all([
      utils.userSetup(admin.accessToken, createUserDto.user1),
      utils.userSetup(admin.accessToken, createUserDto.user2),
      utils.userSetup(admin.accessToken, createUserDto.user4),
    ]);

    [user1Asset1, user1Asset2, user4Asset1] = await Promise.all([
      utils.createAsset(user1.accessToken, { isFavorite: true }),
      utils.createAsset(user1.accessToken),
      utils.createAsset(user1.accessToken),
    ]);

    [user1Albums, user2Albums, deletedAssetAlbum] = await Promise.all([
      Promise.all([
        utils.createAlbum(user1.accessToken, {
          albumName: user1PublishedWithEditor,
          assetIds: [user1Asset1.id],
        }),
        utils.createAlbum(user1.accessToken, {
          albumName: user1Published,
          assetIds: [user1Asset1.id],
        }),
        utils.createAlbum(user1.accessToken, {
          albumName: user1NotShared,
          assetIds: [user1Asset1.id, user1Asset2.id],
        }),
        utils.createAlbum(user1.accessToken, {
          albumName: user1PublishedNoEditor,
          assetIds: [user1Asset1.id],
        }),
      ]),
      Promise.all([
        utils.createAlbum(user2.accessToken, { albumName: user2PublishedWithEditor }),
        utils.createAlbum(user2.accessToken, { albumName: user2NotShared }),
      ]),
      utils.createAlbum(user4.accessToken, { albumName: user4DeletedAsset }),
      utils.createAlbum(user4.accessToken, { albumName: user4Empty }),
    ]);

    await Promise.all([
      publish(user1.accessToken, user1Albums[0].id, [user2.userId]),
      publish(user1.accessToken, user1Albums[1].id, []),
      publish(user1.accessToken, user1Albums[3].id, []),
      publish(user2.accessToken, user2Albums[0].id, [user1.userId]),
    ]);

    await Promise.all([
      addAssetsToAlbum(
        { id: user2Albums[0].id, bulkIdsDto: { ids: [user1Asset1.id, user1Asset2.id] } },
        { headers: asBearerAuth(user1.accessToken) },
      ),
      addAssetsToAlbum(
        { id: deletedAssetAlbum.id, bulkIdsDto: { ids: [user4Asset1.id] } },
        { headers: asBearerAuth(user4.accessToken) },
      ),
    ]);

    // the albums as they are now: published, with their photos
    [user1Albums, user2Albums] = await Promise.all([
      Promise.all(user1Albums.map(({ id }) => getAlbumInfo({ id }, { headers: asBearerAuth(user1.accessToken) }))),
      Promise.all(user2Albums.map(({ id }) => getAlbumInfo({ id }, { headers: asBearerAuth(user2.accessToken) }))),
      utils.deleteAssets(user1.accessToken, [user4Asset1.id]),
    ]);
  });

  describe('GET /albums', () => {
    it("should not show other users' favorites", async () => {
      const { status, body } = await request(app)
        .get(`/albums/${user1Albums[0].id}`)
        .set('Authorization', `Bearer ${user2.accessToken}`);
      expect(status).toEqual(200);
      expect(body).toEqual({
        ...user1Albums[0],
        contributorCounts: [{ userId: user1.userId, assetCount: 1 }],
        lastModifiedAssetTimestamp: expect.any(String),
        startDate: expect.any(String),
        endDate: expect.any(String),
        shared: true,
        albumUsers: expect.any(Array),
      });
    });

    it('should return the album collection including owned and shared', async () => {
      const { status, body } = await request(app).get('/albums').set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(200);
      expect(body).toHaveLength(5);
      expect(body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            albumName: user1PublishedWithEditor,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user1.userId }) },
            ]),
            shared: true,
          }),
          expect.objectContaining({
            albumName: user1PublishedNoEditor,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user1.userId }) },
            ]),
            shared: true,
          }),
          expect.objectContaining({
            albumName: user1Published,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user1.userId }) },
            ]),
            shared: true,
          }),
          expect.objectContaining({
            albumName: user1NotShared,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user1.userId }) },
            ]),
            shared: false,
          }),
          expect.objectContaining({
            albumName: user2PublishedWithEditor,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user2.userId }) },
            ]),
            shared: true,
          }),
        ]),
      );
    });

    it('should return the album collection filtered by isShared', async () => {
      const { status, body } = await request(app)
        .get('/albums?isShared=true')
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(200);
      expect(body).toHaveLength(4);
      expect(body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            albumName: user1PublishedWithEditor,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user1.userId }) },
            ]),
            shared: true,
          }),
          expect.objectContaining({
            albumName: user1PublishedNoEditor,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user1.userId }) },
            ]),
            shared: true,
          }),
          expect.objectContaining({
            albumName: user1Published,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user1.userId }) },
            ]),
            shared: true,
          }),
          expect.objectContaining({
            albumName: user2PublishedWithEditor,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user2.userId }) },
            ]),
            shared: true,
          }),
        ]),
      );
    });

    it('should return the album collection filtered by NOT isShared', async () => {
      const { status, body } = await request(app)
        .get('/albums?isShared=false')
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(200);
      expect(body).toHaveLength(1);
      expect(body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            albumName: user1NotShared,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user1.userId }) },
            ]),
            shared: false,
          }),
        ]),
      );
    });

    it('should return only owned albums when filtered by isOwned=true', async () => {
      const { status, body } = await request(app)
        .get('/albums?isOwned=true')
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(200);
      expect(body).toHaveLength(4);
      expect(body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ albumName: user1PublishedWithEditor }),
          expect.objectContaining({ albumName: user1PublishedNoEditor }),
          expect.objectContaining({ albumName: user1Published }),
          expect.objectContaining({ albumName: user1NotShared }),
        ]),
      );
    });

    it('should return only shared-with-me albums when filtered by isOwned=false', async () => {
      const { status, body } = await request(app)
        .get('/albums?isOwned=false')
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(200);
      expect(body).toHaveLength(1);
      expect(body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            albumName: user2PublishedWithEditor,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user2.userId }) },
            ]),
          }),
        ]),
      );
    });

    it('should return owned shared-out albums when filtered by isOwned=true&ishared=true', async () => {
      const { status, body } = await request(app)
        .get('/albums?isOwned=true&isShared=true')
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(200);
      expect(body).toHaveLength(3);
      expect(body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ albumName: user1PublishedWithEditor }),
          expect.objectContaining({ albumName: user1PublishedNoEditor }),
          expect.objectContaining({ albumName: user1Published }),
        ]),
      );
    });

    it('should return empty list when filtered by isOwned=false&isShared=false', async () => {
      const { status, body } = await request(app)
        .get('/albums?isOwned=false&isShared=false')
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(200);
      expect(body).toHaveLength(0);
    });

    it('should return the album collection filtered by assetId', async () => {
      const { status, body } = await request(app)
        .get(`/albums?assetId=${user1Asset2.id}`)
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(200);
      expect(body).toHaveLength(2);
    });

    it('should return the album collection filtered by assetId and ignores isShared=true', async () => {
      const { status, body } = await request(app)
        .get(`/albums?isShared=true&assetId=${user1Asset1.id}`)
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(200);
      expect(body).toHaveLength(5);
    });

    it('should return the album collection filtered by assetId and ignores isShared=false', async () => {
      const { status, body } = await request(app)
        .get(`/albums?isShared=false&assetId=${user1Asset1.id}`)
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(200);
      expect(body).toHaveLength(5);
    });

    it('should return empty albums and albums where all assets are deleted', async () => {
      const { status, body } = await request(app).get('/albums').set('Authorization', `Bearer ${user4.accessToken}`);
      expect(status).toBe(200);
      expect(body).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            albumName: user4DeletedAsset,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user4.userId }) },
            ]),
            shared: false,
          }),
          expect.objectContaining({
            albumName: user4Empty,
            albumUsers: expect.arrayContaining([
              { role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user4.userId }) },
            ]),
            shared: false,
          }),
        ]),
      );
    });
  });

  describe('GET /albums/:id', () => {
    it('should return album info for own album', async () => {
      const { status, body } = await request(app)
        .get(`/albums/${user1Albums[0].id}`)
        .set('Authorization', `Bearer ${user1.accessToken}`);

      expect(status).toBe(200);
      expect(body).toEqual({
        ...user1Albums[0],
        contributorCounts: [{ userId: user1.userId, assetCount: 1 }],
        lastModifiedAssetTimestamp: expect.any(String),
        startDate: expect.any(String),
        endDate: expect.any(String),
        albumUsers: expect.any(Array),
        shared: true,
      });
    });

    it('should return album info for a published album (as an editor)', async () => {
      const { status, body } = await request(app)
        .get(`/albums/${user2Albums[0].id}`)
        .set('Authorization', `Bearer ${user1.accessToken}`);

      expect(status).toBe(200);
      expect(body).toMatchObject({ id: user2Albums[0].id });
    });

    it('should return album info for a published album (not an editor)', async () => {
      const { status, body } = await request(app)
        .get(`/albums/${user1Albums[3].id}`)
        .set('Authorization', `Bearer ${user2.accessToken}`);

      expect(status).toBe(200);
      expect(body).toMatchObject({ id: user1Albums[3].id });
    });

    it('should not return another member’s private album', async () => {
      const { status, body } = await request(app)
        .get(`/albums/${user1Albums[2].id}`)
        .set('Authorization', `Bearer ${user2.accessToken}`);

      expect(status).toBe(400);
      expect(body).toEqual(errorDto.badRequest('Not found or no album.read access'));
    });

    it('should return album info', async () => {
      const { status, body } = await request(app)
        .get(`/albums/${user1Albums[0].id}`)
        .set('Authorization', `Bearer ${user1.accessToken}`);

      expect(status).toBe(200);
      expect(body).toEqual({
        ...user1Albums[0],
        contributorCounts: [{ userId: user1.userId, assetCount: 1 }],
        assetCount: 1,
        lastModifiedAssetTimestamp: expect.any(String),
        endDate: expect.any(String),
        startDate: expect.any(String),
        albumUsers: expect.any(Array),
        shared: true,
      });
    });

    it('should not count trashed assets', async () => {
      await utils.deleteAssets(user1.accessToken, [user1Asset2.id]);

      const { status, body } = await request(app)
        .get(`/albums/${user2Albums[0].id}`)
        .set('Authorization', `Bearer ${user1.accessToken}`);

      expect(status).toBe(200);
      expect(body).toEqual(
        expect.objectContaining({
          contributorCounts: [{ userId: user1.userId, assetCount: 1 }],
          assetCount: 1,
          lastModifiedAssetTimestamp: expect.any(String),
          endDate: expect.any(String),
          startDate: expect.any(String),
          albumUsers: expect.any(Array),
          shared: true,
        }),
      );
    });
  });

  describe('GET /albums/statistics', () => {
    it('should return total count of albums the user has access to', async () => {
      const { status, body } = await request(app)
        .get('/albums/statistics')
        .set('Authorization', `Bearer ${user1.accessToken}`);

      expect(status).toBe(200);
      expect(body).toEqual({ owned: 4, shared: 4, notShared: 1 });
    });
  });

  describe('POST /albums', () => {
    it('should create an album', async () => {
      const { status, body } = await request(app)
        .post('/albums')
        .send({ albumName: 'New album' })
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(201);
      expect(body).toEqual({
        id: expect.any(String),
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
        albumName: 'New album',
        description: '',
        albumThumbnailAssetId: null,
        shared: false,
        albumUsers: [{ role: AlbumUserRole.Owner, user: expect.objectContaining({ id: user1.userId }) }],
        hasSharedLink: false,
        assetCount: 0,
        isActivityEnabled: true,
        order: AssetOrder.Desc,
      });
    });

    it('should refuse to create an album shared with chosen people', async () => {
      const { status, body } = await request(app)
        .post('/albums')
        .send({ albumName: 'Shared album', albumUsers: [{ role: AlbumUserRole.Viewer, userId: user2.userId }] })
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(400);
      expect(body).toEqual(errorDto.badRequest('Albums in a family are shared by setting their visibility to Family'));
    });

    it('should deduplicate owner from albumUsers on create', async () => {
      const { status, body } = await request(app)
        .post('/albums')
        .send({ albumName: 'New album', albumUsers: [{ role: AlbumUserRole.Editor, userId: user1.userId }] })
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(status).toBe(201);
      expect(body.albumUsers).toHaveLength(1);
      expect(body.albumUsers[0]).toMatchObject({ role: AlbumUserRole.Owner, user: { id: user1.userId } });
    });
  });

  describe('PUT /albums/:id/assets', () => {
    it('should be able to add own asset to own album', async () => {
      const asset = await utils.createAsset(user1.accessToken);
      const { status, body } = await request(app)
        .put(`/albums/${user1Albums[0].id}/assets`)
        .set('Authorization', `Bearer ${user1.accessToken}`)
        .send({ ids: [asset.id] });

      expect(status).toBe(200);
      expect(body).toEqual([expect.objectContaining({ id: asset.id, success: true })]);
    });

    it('should be able to add own asset to a published album as an editor', async () => {
      const asset = await utils.createAsset(user1.accessToken);
      const { status, body } = await request(app)
        .put(`/albums/${user2Albums[0].id}/assets`)
        .set('Authorization', `Bearer ${user1.accessToken}`)
        .send({ ids: [asset.id] });

      expect(status).toBe(200);
      expect(body).toEqual([expect.objectContaining({ id: asset.id, success: true })]);
    });

    it('should not be able to add assets to a published album unless an editor', async () => {
      const asset = await utils.createAsset(user2.accessToken);
      const { status, body } = await request(app)
        .put(`/albums/${user1Albums[3].id}/assets`)
        .set('Authorization', `Bearer ${user2.accessToken}`)
        .send({ ids: [asset.id] });

      expect(status).toBe(400);
      expect(body).toEqual(errorDto.badRequest('Not found or no albumAsset.create access'));
    });

    it('should add duplicate assets only once', async () => {
      const asset = await utils.createAsset(user1.accessToken);
      const { status, body } = await request(app)
        .put(`/albums/${user1Albums[0].id}/assets`)
        .set('Authorization', `Bearer ${user1.accessToken}`)
        .send({ ids: [asset.id, asset.id] });

      expect(status).toBe(200);
      expect(body).toEqual([
        expect.objectContaining({ id: asset.id, success: true }),
        expect.objectContaining({ id: asset.id, success: false, error: 'duplicate' }),
      ]);
    });
  });

  describe('PATCH /albums/:id', () => {
    it('should update an album', async () => {
      const album = await utils.createAlbum(user1.accessToken, {
        albumName: 'New album',
      });
      const { status, body } = await request(app)
        .patch(`/albums/${album.id}`)
        .set('Authorization', `Bearer ${user1.accessToken}`)
        .send({
          albumName: 'New album name',
          description: 'An album description',
        });
      expect(status).toBe(200);
      expect(body).toEqual({
        ...album,
        updatedAt: expect.any(String),
        albumName: 'New album name',
        description: 'An album description',
      });
    });

    it('should not be able to update as a member who is not an editor', async () => {
      const { status, body } = await request(app)
        .patch(`/albums/${user1Albums[3].id}`)
        .set('Authorization', `Bearer ${user2.accessToken}`)
        .send({ albumName: 'New album name' });

      expect(status).toBe(400);
      expect(body).toEqual(errorDto.badRequest('Not found or no album.update access'));
    });

    it('should not be able to update as an editor (only the owner renames)', async () => {
      const { status, body } = await request(app)
        .patch(`/albums/${user1Albums[0].id}`)
        .set('Authorization', `Bearer ${user2.accessToken}`)
        .send({ albumName: 'New album name' });

      expect(status).toBe(400);
      expect(body).toEqual(errorDto.badRequest('Not found or no album.update access'));
    });
  });

  describe('DELETE /albums/:id/assets', () => {
    it('should be able to remove foreign asset from owned album', async () => {
      const { status, body } = await request(app)
        .delete(`/albums/${user2Albums[0].id}/assets`)
        .set('Authorization', `Bearer ${user2.accessToken}`)
        .send({ ids: [user1Asset1.id] });

      expect(status).toBe(200);
      expect(body).toEqual([
        expect.objectContaining({
          id: user1Asset1.id,
          success: true,
        }),
      ]);
    });

    it('should not be able to remove a photo someone else added to a published album as an editor', async () => {
      const { status, body } = await request(app)
        .delete(`/albums/${user1Albums[0].id}/assets`)
        .set('Authorization', `Bearer ${user2.accessToken}`)
        .send({ ids: [user1Asset1.id] });

      expect(status).toBe(200);
      expect(body).toEqual([expect.objectContaining({ id: user1Asset1.id, success: false, error: 'no_permission' })]);
    });

    it('should be able to remove own asset from own album', async () => {
      const { status, body } = await request(app)
        .delete(`/albums/${user1Albums[2].id}/assets`)
        .set('Authorization', `Bearer ${user1.accessToken}`)
        .send({ ids: [user1Asset1.id] });

      expect(status).toBe(200);
      expect(body).toEqual([expect.objectContaining({ id: user1Asset1.id, success: true })]);
    });

    it('should be able to remove own asset from a published album as an editor', async () => {
      const { status, body } = await request(app)
        .delete(`/albums/${user2Albums[0].id}/assets`)
        .set('Authorization', `Bearer ${user1.accessToken}`)
        .send({ ids: [user1Asset2.id] });

      expect(status).toBe(200);
      expect(body).toEqual([expect.objectContaining({ id: user1Asset2.id, success: true })]);
    });

    it('should not be able to remove assets from a published album unless an editor', async () => {
      const { status, body } = await request(app)
        .delete(`/albums/${user1Albums[3].id}/assets`)
        .set('Authorization', `Bearer ${user2.accessToken}`)
        .send({ ids: [user1Asset1.id] });

      expect(status).toBe(400);
      expect(body).toEqual(errorDto.badRequest('Not found or no albumAsset.delete access'));
    });

    it('should remove duplicate assets only once', async () => {
      const { status, body } = await request(app)
        .delete(`/albums/${user1Albums[1].id}/assets`)
        .set('Authorization', `Bearer ${user1.accessToken}`)
        .send({ ids: [user1Asset1.id, user1Asset1.id] });

      expect(status).toBe(200);
      expect(body).toEqual([
        expect.objectContaining({ id: user1Asset1.id, success: true }),
        expect.objectContaining({ id: user1Asset1.id, success: false, error: 'not_found' }),
      ]);
    });
  });

  describe('PUT :id/users', () => {
    it('should refuse to add people to an album one by one (albums are published instead)', async () => {
      const album = await utils.createAlbum(user1.accessToken, { albumName: 'testAlbum' });
      const { status, body } = await request(app)
        .put(`/albums/${album.id}/users`)
        .set('Authorization', `Bearer ${user1.accessToken}`)
        .send({ albumUsers: [{ userId: user2.userId, role: AlbumUserRole.Editor }] });

      expect(status).toBe(400);
      expect(body).toEqual(errorDto.badRequest('Albums in a family are shared by setting their visibility to Family'));

      const { body: after } = await request(app)
        .get(`/albums/${album.id}`)
        .set('Authorization', `Bearer ${user1.accessToken}`);
      expect(after.albumUsers).toHaveLength(1);
    });
  });

  describe('PUT :id/user/:userId', () => {
    it('should not allow an editor to change the role of an owner', async () => {
      const { status, body } = await request(app)
        .put(`/albums/${user1Albums[0].id}/user/${user1.userId}`)
        .set('Authorization', `Bearer ${user2.accessToken}`)
        .send({ role: AlbumUserRole.Editor });

      expect(status).toBe(400);
      expect(body).toEqual(errorDto.badRequest('Not found or no album.share access'));
    });

    it('should not allow a member who is not an editor to change who can edit', async () => {
      const { status, body } = await request(app)
        .put(`/albums/${user1Albums[3].id}/user/${user2.userId}`)
        .set('Authorization', `Bearer ${user2.accessToken}`)
        .send({ role: AlbumUserRole.Editor });

      expect(status).toBe(400);
      expect(body).toEqual(errorDto.badRequest('Not found or no album.share access'));
    });
  });

  describe('PUT /family/albums/:id/editors', () => {
    it('should allow the owner of a published album to choose who edits', async () => {
      const { status, body } = await request(app)
        .put(`/family/albums/${user1Albums[3].id}/editors`)
        .set('Authorization', `Bearer ${user1.accessToken}`)
        .send({ userIds: [user2.userId] });

      expect(status).toBe(200);
      expect(body).toEqual(expect.objectContaining({ published: true, editorIds: [user2.userId] }));
    });

    it('should not allow another member to choose who edits', async () => {
      const { status } = await request(app)
        .put(`/family/albums/${user1Albums[3].id}/editors`)
        .set('Authorization', `Bearer ${user2.accessToken}`)
        .send({ userIds: [user2.userId] });

      expect(status).toBe(403);
    });
  });
});
