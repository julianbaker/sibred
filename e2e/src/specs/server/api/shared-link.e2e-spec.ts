import { AlbumResponseDto, AssetMediaResponseDto, LoginResponseDto, createAlbum } from '@immich/sdk';
import { createUserDto } from 'src/fixtures.js';
import { app, asBearerAuth, baseUrl, shareUrl, utils } from 'src/utils.js';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';

// Public sharing is off in a family: no link can be made, and a link made before opens nothing. The old links are
// stored directly in the database, because the API refuses to make them.
describe('public shared links are off', () => {
  const albumName = 'A private family album';
  let user1: LoginResponseDto;
  let asset: AssetMediaResponseDto;
  let album: AlbumResponseDto;
  let oldAlbumLink: { id: string; key: string; slug?: string };
  let oldPhotoLink: { id: string; key: string; slug?: string };

  beforeAll(async () => {
    await utils.resetDatabase();
    const admin = await utils.adminSetup();
    user1 = await utils.userSetup(admin.accessToken, createUserDto.user1);
    asset = await utils.createAsset(user1.accessToken);
    album = await createAlbum({ createAlbumDto: { albumName } }, { headers: asBearerAuth(user1.accessToken) });
    oldAlbumLink = await utils.createLegacySharedLink({
      userId: user1.userId,
      albumId: album.id,
      slug: 'old-album-link',
    });
    oldPhotoLink = await utils.createLegacySharedLink({ userId: user1.userId, assetIds: [asset.id] });
  });

  describe('the share pages', () => {
    it('answers 404 for a link made before, and shows nothing about the album', async () => {
      const { status, headers, text } = await request(shareUrl).get(`/${oldAlbumLink.key}`);

      expect(status).toBe(404);
      expect(headers['content-type']).toContain('text/html');
      expect(text).not.toContain(albumName);
      expect(text).not.toContain('og:');
      expect(text).not.toContain('shared photos');
    });

    it('answers 404 for a link to one photo, with no preview tags', async () => {
      const { status, text } = await request(shareUrl).get(`/${oldPhotoLink.key}`);

      expect(status).toBe(404);
      expect(text).not.toContain('og:');
    });

    it('answers 404 for a link by its slug', async () => {
      const { status, text } = await request(baseUrl).get(`/s/${oldAlbumLink.slug}`);

      expect(status).toBe(404);
      expect(text).not.toContain(albumName);
      expect(text).not.toContain('og:');
    });

    it('answers 404 for a key that never existed', async () => {
      const { status, text } = await request(shareUrl).get('/invalid-key');

      expect(status).toBe(404);
      expect(text).not.toContain('og:');
    });
  });

  describe('the API', () => {
    it('refuses to create a link', async () => {
      const { status, body } = await request(app)
        .post('/shared-links')
        .set('Authorization', `Bearer ${user1.accessToken}`)
        .send({ type: 'ALBUM', albumId: album.id });

      expect(status).toBe(403);
      expect(body).toEqual(
        expect.objectContaining({ message: expect.stringContaining('Public sharing is turned off') }),
      );
    });

    it('refuses to add photos to a link made before', async () => {
      const { status, body } = await request(app)
        .put(`/shared-links/${oldPhotoLink.id}/assets`)
        .set('Authorization', `Bearer ${user1.accessToken}`)
        .send({ assetIds: [asset.id] });

      expect(status).toBe(403);
      expect(body).toEqual(
        expect.objectContaining({ message: expect.stringContaining('Public sharing is turned off') }),
      );
    });

    it('refuses a link made before when it is presented by key', async () => {
      const { status, body } = await request(app).get('/shared-links/me').query({ key: oldAlbumLink.key });

      expect(status).toBe(403);
      expect(body).toEqual(
        expect.objectContaining({ message: expect.stringContaining('Public sharing is turned off') }),
      );
    });

    it('refuses a link made before when it is presented by slug', async () => {
      const { status } = await request(app).get('/shared-links/me').query({ slug: oldAlbumLink.slug });

      expect(status).toBe(403);
    });
  });
});
