/* eslint-disable unicorn/consistent-function-scoping */
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { mapFaces, mapPerson } from 'src/dtos/person.dto.js';
import {
  AssetFileType,
  AssetVisibility,
  CacheControl,
  JobName,
  JobStatus,
  SourceType,
  SystemMetadataKey,
} from 'src/enum.js';
import { FamilyRole } from 'src/family/family.enum.js';
import { PersonService } from 'src/services/person.service.js';
import { ImmichFileResponse } from 'src/utils/file.js';
import { AssetFaceFactory } from 'test/factories/asset-face.factory.js';
import { AssetFactory } from 'test/factories/asset.factory.js';
import { AuthFactory } from 'test/factories/auth.factory.js';
import { PersonFactory } from 'test/factories/person.factory.js';
import { systemConfigStub } from 'test/fixtures/system-config.stub.js';
import {
  FAMILY_ID,
  getAsDetectedFace,
  getDehydrated,
  getForAsset,
  getForAssetFace,
  getForDetectedFaces,
  getForFaceSearch,
  getForFacialRecognitionJob,
} from 'test/mappers.js';
import { newUuid } from 'test/small.factory.js';
import { ServiceMocks, makeStream, newTestService } from 'test/utils.js';

describe(PersonService.name, () => {
  let sut: PersonService;
  let mocks: ServiceMocks;

  /** The caller is a member of the family; `ids` are the people they may reach. */
  const allowPeople = (...ids: string[]) => mocks.access.person.checkFamilyAccess.mockResolvedValue(new Set(ids));

  beforeEach(() => {
    ({ sut, mocks } = newTestService(PersonService));
    mocks.family.getMembership.mockResolvedValue({
      familyId: FAMILY_ID,
      clusterGroupId: newUuid(),
      role: FamilyRole.Member,
    });
    mocks.family.getRelations.mockResolvedValue([]);
    mocks.storage.crawl.mockResolvedValue([]);
  });

  it('should be defined', () => {
    expect(sut).toBeDefined();
  });

  describe('getAll', () => {
    it('should get all hidden and visible people with thumbnails', async () => {
      const auth = AuthFactory.create();
      const [person, hiddenPerson] = [PersonFactory.create(), PersonFactory.create({ isHidden: true })];

      mocks.person.getAllForFamily.mockResolvedValue({
        items: [getDehydrated({ ...person, faceCount: 3 }), getDehydrated({ ...hiddenPerson, faceCount: 3 })],
        hasNextPage: false,
        total: 2,
        hidden: 1,
      });
      await expect(sut.getAll(auth, { withHidden: true, page: 1, size: 10 })).resolves.toEqual({
        hasNextPage: false,
        total: 2,
        hidden: 1,
        people: [
          expect.objectContaining({ id: person.personGroupId, isHidden: false }),
          expect.objectContaining({ id: hiddenPerson.personGroupId, isHidden: true }),
        ],
      });
      expect(mocks.person.getAllForFamily).toHaveBeenCalledWith({ skip: 0, take: 10 }, auth.user.id, {
        familyId: FAMILY_ID,
        withHidden: true,
      });
    });

    it('should pass the closest person to the query', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      mocks.person.getAllForFamily.mockResolvedValue({ items: [], hasNextPage: false, total: 0, hidden: 0 });

      await sut.getAll(auth, { withHidden: false, closestPersonId: person.personGroupId, page: 1, size: 10 });

      expect(mocks.person.getAllForFamily).toHaveBeenCalledWith(
        { skip: 0, take: 10 },
        auth.user.id,
        expect.objectContaining({ familyId: FAMILY_ID, closestPersonId: person.personGroupId }),
      );
    });

    it('should refuse someone who is not a member of the family', async () => {
      mocks.family.getMembership.mockResolvedValue(void 0);
      await expect(sut.getAll(AuthFactory.create(), { page: 1, size: 10 })).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.person.getAllForFamily).not.toHaveBeenCalled();
    });
  });

  describe('getById', () => {
    it('should require person.read permission', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();

      await expect(sut.getById(auth, person.personGroupId)).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.access.person.checkFamilyAccess).toHaveBeenCalledWith(auth.user.id, new Set([person.personGroupId]));
    });

    it('should throw a bad request when person is not found', async () => {
      const auth = AuthFactory.create();
      allowPeople('unknown');
      mocks.person.getByGroupId.mockResolvedValue(void 0);

      await expect(sut.getById(auth, 'unknown')).rejects.toBeInstanceOf(BadRequestException);
    });

    it('should get a person by id, with the star of the one asking', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ isFavorite: true });
      allowPeople(person.personGroupId);
      mocks.person.getByGroupId.mockResolvedValue(person);

      await expect(sut.getById(auth, person.personGroupId)).resolves.toEqual(
        expect.objectContaining({ id: person.personGroupId, isFavorite: true }),
      );
      expect(mocks.person.getByGroupId).toHaveBeenCalledWith(person.personGroupId, auth.user.id);
    });
  });

  describe('getThumbnail', () => {
    it('should require person.read permission', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();

      await expect(sut.getThumbnail(auth, person.personGroupId)).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.storage.createReadStream).not.toHaveBeenCalled();
    });

    it('should throw an error when the person has no thumbnail', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ thumbnailPath: '' });
      allowPeople(person.personGroupId);
      mocks.person.getThumbnailPath.mockResolvedValue({ thumbnailPath: '' });

      await expect(sut.getThumbnail(auth, person.personGroupId)).rejects.toBeInstanceOf(NotFoundException);
    });

    it('should serve the one thumbnail of the person', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      allowPeople(person.personGroupId);
      mocks.person.getThumbnailPath.mockResolvedValue({ thumbnailPath: person.thumbnailPath });

      await expect(sut.getThumbnail(auth, person.personGroupId)).resolves.toEqual(
        new ImmichFileResponse({
          path: person.thumbnailPath,
          contentType: 'image/jpeg',
          cacheControl: CacheControl.PrivateWithoutCache,
        }),
      );
    });
  });

  describe('as a family viewer', () => {
    beforeEach(() => {
      mocks.access.family.isViewer.mockResolvedValue(true);
    });

    it('should not rename, hide or change a person, or their birth date', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      allowPeople(person.personGroupId);

      await expect(sut.update(auth, person.personGroupId, { name: 'New' })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(sut.update(auth, person.personGroupId, { birthDate: '2000-01-01' })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      await expect(sut.update(auth, person.personGroupId, { isHidden: true })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(mocks.person.update).not.toHaveBeenCalled();
      expect(mocks.family.updateFamilyPersonChecked).not.toHaveBeenCalled();
    });

    it('should still star a person: stars are personal', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ isFavorite: true });
      allowPeople(person.personGroupId);
      mocks.person.getByGroupId.mockResolvedValue(person);

      await expect(sut.update(auth, person.personGroupId, { isFavorite: true })).resolves.toEqual(
        expect.objectContaining({ isFavorite: true }),
      );
      expect(mocks.person.setFavorite).toHaveBeenCalledWith(auth.user.id, person.personGroupId, true);
    });

    it('should not create people, merge, or reassign faces', async () => {
      const auth = AuthFactory.create();
      await expect(sut.create(auth, { name: 'New' })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(sut.reassignFaces(auth, newUuid(), { data: [] })).rejects.toBeInstanceOf(ForbiddenException);
      await expect(sut.reassignFacesById(auth, newUuid(), { id: newUuid() })).rejects.toBeInstanceOf(
        ForbiddenException,
      );
      expect(mocks.person.createPerson).not.toHaveBeenCalled();
    });

    it('should not merge people', async () => {
      const auth = AuthFactory.create();
      const [a, b] = [newUuid(), newUuid()];
      // the access layer refuses a Viewer the merge permission
      allowPeople();
      await expect(sut.mergePeople(auth, { ids: [a, b] })).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.family.mergeFamilyPeople).not.toHaveBeenCalled();
    });

    it.each([
      ['a Viewer', FamilyRole.Viewer],
      ['someone who is not in the family', undefined],
    ])('should change nothing when %s deletes an unassigned face', async (_name, role) => {
      const faceId = newUuid();
      mocks.family.getMembership.mockResolvedValue(
        role ? { familyId: FAMILY_ID, clusterGroupId: newUuid(), role } : (undefined as never),
      );
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([faceId]));
      mocks.person.getFacePersonGroupId.mockResolvedValue({ personGroupId: null });

      await expect(sut.deleteFace(AuthFactory.create(), faceId, { force: true })).rejects.toThrow();
      await expect(sut.deleteFace(AuthFactory.create(), faceId, { force: false })).rejects.toThrow();
      expect(mocks.person.deleteAssetFace).not.toHaveBeenCalled();
      expect(mocks.person.softDeleteAssetFaces).not.toHaveBeenCalled();
    });

    it('should not delete a face, even one on their own photo', async () => {
      const auth = AuthFactory.create();
      const faceId = newUuid();
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([faceId]));

      await expect(sut.deleteFace(auth, faceId, { force: true })).rejects.toBeInstanceOf(ForbiddenException);
      expect(mocks.person.deleteAssetFace).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('should require person.write permission', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();

      await expect(sut.update(auth, person.personGroupId, { color: '#000' })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.person.update).not.toHaveBeenCalled();
    });

    it('should star a person for the one asking only', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ isFavorite: true });
      allowPeople(person.personGroupId);
      mocks.person.getByGroupId.mockResolvedValue(person);

      await expect(sut.update(auth, person.personGroupId, { isFavorite: true })).resolves.toEqual(
        expect.objectContaining({ isFavorite: true }),
      );

      expect(mocks.person.setFavorite).toHaveBeenCalledWith(auth.user.id, person.personGroupId, true);
      expect(mocks.person.update).not.toHaveBeenCalled();
    });

    it("should update a person's color", async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ color: '#aabbcc' });
      allowPeople(person.personGroupId);
      mocks.person.getByGroupId.mockResolvedValue(person);

      await sut.update(auth, person.personGroupId, { color: '#aabbcc' });

      expect(mocks.person.update).toHaveBeenCalledWith(person.personGroupId, { color: '#aabbcc' });
    });

    it("should update a person's thumbnail from a face in the family's photos", async () => {
      const auth = AuthFactory.create();
      const face = AssetFaceFactory.create();
      const person = PersonFactory.create();
      allowPeople(person.personGroupId);
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([face.assetId]));
      mocks.family.getShareableFaceInAsset.mockResolvedValue({ id: face.id } as never);
      mocks.person.getByGroupId.mockResolvedValue(person);

      await sut.update(auth, person.personGroupId, { featureFaceAssetId: face.assetId });

      expect(mocks.family.setPersonCover).toHaveBeenCalledWith(person.personGroupId, face.id);
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.PersonGenerateThumbnail,
        data: { personGroupId: person.personGroupId },
      });
    });

    it('should throw an error when the face feature assetId is invalid', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      const assetId = newUuid();
      allowPeople(person.personGroupId);
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([assetId]));
      mocks.family.getShareableFaceInAsset.mockResolvedValue(void 0);

      await expect(sut.update(auth, person.personGroupId, { featureFaceAssetId: assetId })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.person.update).not.toHaveBeenCalled();
    });
  });

  describe('updateAll', () => {
    it('should report a person that cannot be updated', async () => {
      const auth = AuthFactory.create();
      const personId = newUuid();

      await expect(sut.updateAll(auth, { people: [{ id: personId, isHidden: true }] })).resolves.toEqual([
        { id: personId, success: false, error: 'unknown' },
      ]);
    });
  });

  describe('delete', () => {
    it('should refuse to delete someone in the family tree', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      allowPeople(person.personGroupId);
      mocks.family.getRelations.mockResolvedValue([
        { personGroupId: person.personGroupId, relatedPersonGroupId: newUuid() },
      ] as never);

      await expect(sut.delete(auth, person.personGroupId)).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.person.delete).not.toHaveBeenCalled();
    });

    it('should delete a person and their picture, for the whole family', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      allowPeople(person.personGroupId);
      mocks.person.delete.mockResolvedValue([person]);

      await sut.delete(auth, person.personGroupId);

      expect(mocks.person.delete).toHaveBeenCalledWith([person.personGroupId], { notInTreeOf: expect.any(String) });
      expect(mocks.storage.unlink).toHaveBeenCalledWith(person.thumbnailPath);
    });
  });

  describe('reassignFaces', () => {
    it('should throw an error if user has no access to the person', async () => {
      allowPeople();

      await expect(
        sut.reassignFaces(AuthFactory.create(), 'person-id', {
          data: [{ personId: 'asset-face-1', assetId: '' }],
        }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.job.queue).not.toHaveBeenCalledWith();
      expect(mocks.job.queueAll).not.toHaveBeenCalledWith();
    });

    it('should reassign a face', async () => {
      const face = AssetFaceFactory.create();
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ faceAssetId: null });

      allowPeople(person.personGroupId);
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([face.id]));
      mocks.person.getFacesByIds.mockResolvedValue([getForAssetFace(face)]);
      mocks.person.reassignFace.mockResolvedValue(1);
      mocks.family.clearPrivateCovers.mockResolvedValue([]);
      mocks.family.getPeopleWithoutCover.mockResolvedValue([]);

      await expect(
        sut.reassignFaces(auth, person.personGroupId, {
          data: [{ personId: person.personGroupId, assetId: face.assetId }],
        }),
      ).resolves.toBeDefined();

      expect(mocks.person.reassignFace).toHaveBeenCalledWith(face.id, person.personGroupId);
      // a person with no cover gets one from the family's faces
      expect(mocks.family.getPeopleWithoutCover).toHaveBeenCalledWith(FAMILY_ID, person.personGroupId);
    });
  });

  describe('getFacesById', () => {
    it('should get the bounding boxes for an asset', async () => {
      const auth = AuthFactory.create();
      const face = AssetFaceFactory.create();
      const asset = AssetFactory.from({ id: face.assetId }).exif().build();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      mocks.person.getFaces.mockResolvedValue([getForAssetFace(face)]);
      mocks.asset.getForFaces.mockResolvedValue({ edits: [], ...asset.exifInfo });
      await expect(sut.getFacesById(auth, { id: face.assetId })).resolves.toStrictEqual([
        mapFaces(getForAssetFace(face)),
      ]);
    });

    it('should reject someone who is not in the family, even with access to the asset', async () => {
      const face = AssetFaceFactory.create();
      mocks.family.getMembership.mockResolvedValue(undefined as never);
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([face.assetId]));
      await expect(sut.getFacesById(AuthFactory.create(), { id: face.assetId })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.person.getFaces).not.toHaveBeenCalled();
    });

    it('should reject if the user has not access to the asset', async () => {
      const face = AssetFaceFactory.create();
      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
      mocks.person.getFaces.mockResolvedValue([getForAssetFace(face)]);
      await expect(sut.getFacesById(AuthFactory.create(), { id: face.assetId })).rejects.toBeInstanceOf(
        BadRequestException,
      );
    });
  });

  describe('createFace', () => {
    const dto = (assetId: string, personId: string) => ({
      assetId,
      personId,
      imageHeight: 500,
      imageWidth: 400,
      x: 10,
      y: 20,
      width: 100,
      height: 110,
    });

    it('should create a manual face and give a person with no cover one', async () => {
      const auth = AuthFactory.create();
      const asset = AssetFactory.create();
      const person = PersonFactory.create({ faceAssetId: null });

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      allowPeople(person.personGroupId);
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));
      mocks.person.getByGroupId.mockResolvedValue(person);
      mocks.family.clearPrivateCovers.mockResolvedValue([]);
      mocks.family.getPeopleWithoutCover.mockResolvedValue([]);

      await expect(sut.createFace(auth, dto(asset.id, person.personGroupId))).resolves.toBeUndefined();

      expect(mocks.asset.getById).toHaveBeenCalledWith(asset.id, { edits: true, exifInfo: true });
      expect(mocks.person.createAssetFace).toHaveBeenCalledWith({
        assetId: asset.id,
        personGroupId: person.personGroupId,
        imageHeight: 500,
        imageWidth: 400,
        boundingBoxX1: 10,
        boundingBoxX2: 110,
        boundingBoxY1: 20,
        boundingBoxY2: 130,
        sourceType: SourceType.Manual,
      });
      expect(mocks.family.getPeopleWithoutCover).toHaveBeenCalledWith(FAMILY_ID, person.personGroupId);
    });

    it('should not touch the cover if the person already has one', async () => {
      const auth = AuthFactory.create();
      const asset = AssetFactory.create();
      const person = PersonFactory.create({ faceAssetId: newUuid() });

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set([asset.id]));
      allowPeople(person.personGroupId);
      mocks.asset.getById.mockResolvedValue(getForAsset(asset));
      mocks.person.getByGroupId.mockResolvedValue(person);

      await expect(sut.createFace(auth, dto(asset.id, person.personGroupId))).resolves.toBeUndefined();

      expect(mocks.person.createAssetFace).toHaveBeenCalled();
      expect(mocks.family.getPeopleWithoutCover).not.toHaveBeenCalled();
    });

    it('should reject creating a face on an asset the user cannot edit', async () => {
      const auth = AuthFactory.create();
      const asset = AssetFactory.create();
      const person = PersonFactory.create();

      mocks.access.asset.checkOwnerAccess.mockResolvedValue(new Set());
      allowPeople(person.personGroupId);

      await expect(sut.createFace(auth, dto(asset.id, person.personGroupId))).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.person.createAssetFace).not.toHaveBeenCalled();
    });
  });

  describe('reassignFacesById', () => {
    it('should move a face to the person', async () => {
      const auth = AuthFactory.create();
      const face = AssetFaceFactory.create();
      const person = PersonFactory.create({ faceAssetId: newUuid() });

      allowPeople(person.personGroupId);
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([face.id]));
      mocks.person.getFaceById.mockResolvedValue(getForAssetFace(face));
      mocks.person.reassignFace.mockResolvedValue(1);
      mocks.person.getByGroupId.mockResolvedValue(person);

      await expect(sut.reassignFacesById(auth, person.personGroupId, { id: face.id })).resolves.toEqual(
        expect.objectContaining({ id: person.personGroupId, name: person.name }),
      );
      expect(mocks.person.reassignFace).toHaveBeenCalledWith(face.id, person.personGroupId);
    });

    it('should fail if user has not the correct permissions on the face', async () => {
      const auth = AuthFactory.create();
      const face = AssetFaceFactory.create();
      const person = PersonFactory.create();

      allowPeople(person.personGroupId);
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set());
      mocks.person.getFaceById.mockResolvedValue(getForAssetFace(face));
      mocks.person.getByGroupId.mockResolvedValue(person);

      await expect(sut.reassignFacesById(auth, person.personGroupId, { id: face.id })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.person.reassignFace).not.toHaveBeenCalled();
    });
  });

  describe('unassignFace', () => {
    it('should leave the face unnamed and give the person it had a new cover if needed', async () => {
      const auth = AuthFactory.create();
      const faceId = newUuid();
      const personGroupId = newUuid();
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([faceId]));
      mocks.person.unassignFace.mockResolvedValue({ personGroupId });
      mocks.family.clearPrivateCovers.mockResolvedValue([]);
      mocks.family.getPeopleWithoutCover.mockResolvedValue([]);

      await expect(sut.unassignFace(auth, faceId)).resolves.toBeUndefined();

      expect(mocks.person.unassignFace).toHaveBeenCalledWith(faceId);
      expect(mocks.person.softDeleteAssetFaces).not.toHaveBeenCalled();
      expect(mocks.person.deleteAssetFace).not.toHaveBeenCalled();
      expect(mocks.family.clearPrivateCovers).toHaveBeenCalledWith(FAMILY_ID, personGroupId);
    });

    it('should repair no cover for a face that had no person', async () => {
      const faceId = newUuid();
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([faceId]));
      mocks.person.unassignFace.mockResolvedValue({ personGroupId: null });

      await expect(sut.unassignFace(AuthFactory.create(), faceId)).resolves.toBeUndefined();
      expect(mocks.family.clearPrivateCovers).not.toHaveBeenCalled();
    });

    it('should refuse a face the caller cannot edit', async () => {
      const faceId = newUuid();
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set());
      mocks.access.family.checkFaceEditAccess.mockResolvedValue(new Set());

      await expect(sut.unassignFace(AuthFactory.create(), faceId)).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.person.unassignFace).not.toHaveBeenCalled();
    });

    it.each([
      ['a Viewer', FamilyRole.Viewer],
      ['someone who is not in the family', undefined],
    ])('should change nothing when %s takes a name off a face', async (_name, role) => {
      const faceId = newUuid();
      mocks.family.getMembership.mockResolvedValue(
        role ? { familyId: FAMILY_ID, clusterGroupId: newUuid(), role } : (undefined as never),
      );
      mocks.access.person.checkFaceOwnerAccess.mockResolvedValue(new Set([faceId]));

      await expect(sut.unassignFace(AuthFactory.create(), faceId)).rejects.toThrow();
      expect(mocks.person.unassignFace).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('should create a new person for the family, with no per-member copy', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();
      mocks.person.createPerson.mockResolvedValue(person.personGroupId);
      mocks.person.getByGroupId.mockResolvedValue(person);

      await expect(sut.create(auth, { name: 'New' })).resolves.toBeDefined();

      expect(mocks.person.createPerson).toHaveBeenCalledWith(
        FAMILY_ID,
        expect.objectContaining({ name: 'New', updatedById: auth.user.id }),
      );
      expect(mocks.person.setFavorite).not.toHaveBeenCalled();
    });

    it('should star a new person for the creator only when asked to', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create({ isFavorite: true });
      mocks.person.createPerson.mockResolvedValue(person.personGroupId);
      mocks.person.getByGroupId.mockResolvedValue(person);

      await sut.create(auth, { isFavorite: true });

      expect(mocks.person.setFavorite).toHaveBeenCalledWith(auth.user.id, person.personGroupId, true);
    });
  });

  describe('mergePeople', () => {
    it('should merge the others into the first person for the whole family', async () => {
      const auth = AuthFactory.create();
      const [target, source] = [PersonFactory.create(), PersonFactory.create()];
      allowPeople(target.personGroupId, source.personGroupId);
      mocks.family.getFamilyPerson.mockImplementation((_, id) =>
        Promise.resolve({ personGroupId: id, name: id } as never),
      );
      mocks.family.mergeFamilyPeople.mockResolvedValue({ mergedIds: [source.personGroupId], files: [] });
      mocks.family.clearPrivateCovers.mockResolvedValue([]);
      mocks.family.getPeopleWithoutCover.mockResolvedValue([]);

      await expect(sut.mergePeople(auth, { ids: [target.personGroupId, source.personGroupId] })).resolves.toEqual([
        { id: target.personGroupId, success: true },
        { id: source.personGroupId, success: true },
      ]);
      expect(mocks.family.mergeFamilyPeople).toHaveBeenCalledWith(
        FAMILY_ID,
        target.personGroupId,
        [source.personGroupId],
        expect.any(Function),
        expect.any(Function),
      );
    });

    it('should refuse when the person to keep is not accessible, instead of keeping another', async () => {
      const auth = AuthFactory.create();
      const [target, source] = [PersonFactory.create(), PersonFactory.create()];
      allowPeople(source.personGroupId);

      await expect(sut.mergePeople(auth, { ids: [target.personGroupId, source.personGroupId] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      expect(mocks.family.mergeFamilyPeople).not.toHaveBeenCalled();
    });

    it('should refuse to merge a person into themselves', async () => {
      const auth = AuthFactory.create();
      const id = newUuid();
      await expect(sut.mergePeople(auth, { ids: [id, id] })).rejects.toBeInstanceOf(BadRequestException);
    });
  });

  describe('handlePersonCleanup', () => {
    it('should delete people without faces', async () => {
      const person = PersonFactory.create();

      mocks.person.getAllWithoutFaces.mockResolvedValue([person]);
      mocks.person.delete.mockResolvedValue([person]);

      await sut.handlePersonCleanup();

      expect(mocks.person.delete).toHaveBeenCalledWith([person.personGroupId], { onlyUnneeded: true });
      expect(mocks.storage.unlink).toHaveBeenCalledWith(person.thumbnailPath);
    });
  });

  describe('handleQueueDetectFaces', () => {
    it('should skip if machine learning is disabled', async () => {
      mocks.systemMetadata.get.mockResolvedValue(systemConfigStub.machineLearningDisabled);

      await expect(sut.handleQueueDetectFaces({})).resolves.toBe(JobStatus.Skipped);
      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.systemMetadata.get).toHaveBeenCalled();
    });

    it('should queue missing assets', async () => {
      const asset = AssetFactory.create();
      mocks.assetJob.streamForDetectFacesJob.mockReturnValue(makeStream([asset]));

      await sut.handleQueueDetectFaces({ force: false });

      expect(mocks.assetJob.streamForDetectFacesJob).toHaveBeenCalledWith(false);
      expect(mocks.database.vacuum).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.AssetDetectFaces,
          data: { id: asset.id },
        },
      ]);
    });

    it('should queue all assets', async () => {
      const asset = AssetFactory.create();
      const person = PersonFactory.create();

      mocks.assetJob.streamForDetectFacesJob.mockReturnValue(makeStream([asset]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([person]);
      mocks.person.delete.mockResolvedValue([person]);

      await sut.handleQueueDetectFaces({ force: true });

      expect(mocks.person.deleteFaces).toHaveBeenCalledWith({ sourceType: SourceType.MachineLearning });
      expect(mocks.person.delete).toHaveBeenCalledWith([person.personGroupId], { onlyUnneeded: true });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'asset_face' });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'family_person' });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'face_search' });
      expect(mocks.storage.unlink).toHaveBeenCalledWith(person.thumbnailPath);
      expect(mocks.assetJob.streamForDetectFacesJob).toHaveBeenCalledWith(true);
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.AssetDetectFaces,
          data: { id: asset.id },
        },
      ]);
    });

    it('should refresh all assets', async () => {
      const asset = AssetFactory.create();
      mocks.assetJob.streamForDetectFacesJob.mockReturnValue(makeStream([asset]));

      await sut.handleQueueDetectFaces({ force: undefined });

      expect(mocks.person.deleteFaces).not.toHaveBeenCalled();
      expect(mocks.database.vacuum).not.toHaveBeenCalled();
      expect(mocks.storage.unlink).not.toHaveBeenCalled();
      expect(mocks.assetJob.streamForDetectFacesJob).toHaveBeenCalledWith(undefined);
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.AssetDetectFaces,
          data: { id: asset.id },
        },
      ]);
      expect(mocks.job.queue).toHaveBeenCalledWith({ name: JobName.PersonCleanup });
    });

    it('should delete existing people and faces if forced', async () => {
      const asset = AssetFactory.create();
      const face = AssetFaceFactory.from().person().build();
      const person = PersonFactory.create();

      mocks.person.getAll.mockReturnValue(
        makeStream([face.person!, person].map((row) => ({ ...row, familyId: newUuid() }))),
      );
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.assetJob.streamForDetectFacesJob.mockReturnValue(makeStream([asset]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([person]);
      mocks.person.delete.mockResolvedValue([person]);
      mocks.person.deleteFaces.mockResolvedValue();

      await sut.handleQueueDetectFaces({ force: true });

      expect(mocks.assetJob.streamForDetectFacesJob).toHaveBeenCalledWith(true);
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.AssetDetectFaces,
          data: { id: asset.id },
        },
      ]);
      expect(mocks.person.delete).toHaveBeenCalledWith([person.personGroupId], { onlyUnneeded: true });
      expect(mocks.storage.unlink).toHaveBeenCalledWith(person.thumbnailPath);
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'asset_face' });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'family_person' });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'face_search' });
    });
  });

  describe('handleQueueRecognizeFaces', () => {
    it('should skip if machine learning is disabled', async () => {
      mocks.job.getJobCounts.mockResolvedValue({
        active: 1,
        waiting: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
      });
      mocks.systemMetadata.get.mockResolvedValue(systemConfigStub.machineLearningDisabled);

      await expect(sut.handleQueueRecognizeFaces({})).resolves.toBe(JobStatus.Skipped);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.systemMetadata.get).toHaveBeenCalled();
      expect(mocks.systemMetadata.set).not.toHaveBeenCalled();
    });

    it('should skip if recognition jobs are already queued', async () => {
      mocks.job.getJobCounts.mockResolvedValue({
        active: 1,
        waiting: 1,
        completed: 0,
        failed: 0,
        delayed: 0,
      });

      await expect(sut.handleQueueRecognizeFaces({})).resolves.toBe(JobStatus.Skipped);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.systemMetadata.set).not.toHaveBeenCalled();
    });

    it('should queue missing assets', async () => {
      const face = AssetFaceFactory.create();
      mocks.job.getJobCounts.mockResolvedValue({
        active: 1,
        waiting: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
      });
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([]);

      await sut.handleQueueRecognizeFaces({});

      expect(mocks.person.getAllFaces).toHaveBeenCalledWith({
        personGroupId: null,
        sourceType: SourceType.MachineLearning,
        recognitionSkipped: false,
      });
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.FacialRecognition,
          data: { id: face.id, deferred: false },
        },
      ]);
      expect(mocks.systemMetadata.set).toHaveBeenCalledWith(SystemMetadataKey.FacialRecognitionState, {
        lastRun: expect.any(String),
      });
      expect(mocks.database.vacuum).not.toHaveBeenCalled();
    });

    it('should queue all assets', async () => {
      const face = AssetFaceFactory.create();
      mocks.job.getJobCounts.mockResolvedValue({
        active: 1,
        waiting: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
      });
      mocks.person.getAll.mockReturnValue(makeStream());
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([]);

      await sut.handleQueueRecognizeFaces({ force: true });

      expect(mocks.person.getAllFaces).toHaveBeenCalledWith({});
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.FacialRecognition,
          data: { id: face.id, deferred: false },
        },
      ]);
      expect(mocks.systemMetadata.set).toHaveBeenCalledWith(SystemMetadataKey.FacialRecognitionState, {
        lastRun: expect.any(String),
      });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'asset_face' });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'family_person' });
    });

    it('should run nightly if new face has been added since last run', async () => {
      const face = AssetFaceFactory.create();
      mocks.person.getLatestFaceDate.mockResolvedValue(new Date().toISOString());
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.job.getJobCounts.mockResolvedValue({
        active: 1,
        waiting: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
      });
      mocks.person.getAll.mockReturnValue(makeStream());
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([]);
      mocks.person.unassignFaces.mockResolvedValue();

      await sut.handleQueueRecognizeFaces({ force: false, nightly: true });

      expect(mocks.systemMetadata.get).toHaveBeenCalledWith(SystemMetadataKey.FacialRecognitionState);
      expect(mocks.person.getLatestFaceDate).toHaveBeenCalledOnce();
      expect(mocks.person.getAllFaces).toHaveBeenCalledWith({
        personGroupId: null,
        sourceType: SourceType.MachineLearning,
        recognitionSkipped: false,
      });
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.FacialRecognition,
          data: { id: face.id, deferred: false },
        },
      ]);
      expect(mocks.systemMetadata.set).toHaveBeenCalledWith(SystemMetadataKey.FacialRecognitionState, {
        lastRun: expect.any(String),
      });
      expect(mocks.database.vacuum).not.toHaveBeenCalled();
    });

    it('should skip nightly if no new face has been added since last run', async () => {
      const lastRun = new Date();

      mocks.systemMetadata.get.mockResolvedValue({ lastRun: lastRun.toISOString() });
      mocks.person.getLatestFaceDate.mockResolvedValue(new Date(lastRun.getTime() - 1).toISOString());
      mocks.person.getAllFaces.mockReturnValue(makeStream([AssetFaceFactory.create()]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([]);

      await sut.handleQueueRecognizeFaces({ force: true, nightly: true });

      expect(mocks.systemMetadata.get).toHaveBeenCalledWith(SystemMetadataKey.FacialRecognitionState);
      expect(mocks.person.getLatestFaceDate).toHaveBeenCalledOnce();
      expect(mocks.person.getAllFaces).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.systemMetadata.set).not.toHaveBeenCalled();
      expect(mocks.database.vacuum).not.toHaveBeenCalled();
    });

    it('should delete existing people if forced', async () => {
      const face = AssetFaceFactory.from().person().build();
      const person = PersonFactory.create();

      mocks.job.getJobCounts.mockResolvedValue({
        active: 1,
        waiting: 0,
        completed: 0,
        failed: 0,
        delayed: 0,
      });
      mocks.person.getAll.mockReturnValue(
        makeStream([face.person!, person].map((row) => ({ ...row, familyId: newUuid() }))),
      );
      mocks.person.getAllFaces.mockReturnValue(makeStream([face]));
      mocks.person.getAllWithoutFaces.mockResolvedValue([person]);
      mocks.person.delete.mockResolvedValue([person]);
      mocks.person.unassignFaces.mockResolvedValue();

      await sut.handleQueueRecognizeFaces({ force: true });

      expect(mocks.person.deleteFaces).not.toHaveBeenCalled();
      expect(mocks.person.unassignFaces).toHaveBeenCalledWith({ sourceType: SourceType.MachineLearning });
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        {
          name: JobName.FacialRecognition,
          data: { id: face.id, deferred: false },
        },
      ]);
      expect(mocks.person.delete).toHaveBeenCalledWith([person.personGroupId], { onlyUnneeded: true });
      expect(mocks.storage.unlink).toHaveBeenCalledWith(person.thumbnailPath);
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'asset_face' });
      expect(mocks.database.vacuum).toHaveBeenCalledWith({ analyze: true, table: 'family_person' });
    });
  });

  describe('handleDetectFaces', () => {
    it('should skip if machine learning is disabled', async () => {
      mocks.systemMetadata.get.mockResolvedValue(systemConfigStub.machineLearningDisabled);

      await expect(sut.handleDetectFaces({ id: 'foo' })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.asset.getByIds).not.toHaveBeenCalled();
      expect(mocks.systemMetadata.get).toHaveBeenCalled();
    });

    it('should skip when no resize path', async () => {
      const asset = AssetFactory.from().exif().build();
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      await sut.handleDetectFaces({ id: asset.id });
      expect(mocks.machineLearning.detectFaces).not.toHaveBeenCalled();
    });

    it('should handle no results', async () => {
      const start = Date.now();
      const asset = AssetFactory.from().file({ type: AssetFileType.Preview }).exif().build();

      mocks.machineLearning.detectFaces.mockResolvedValue({ imageHeight: 500, imageWidth: 400, faces: [] });
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      await sut.handleDetectFaces({ id: asset.id });
      expect(mocks.machineLearning.detectFaces).toHaveBeenCalledWith(
        asset.files[0].path,
        expect.objectContaining({ minScore: 0.7, modelName: 'buffalo_l' }),
      );
      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.job.queueAll).not.toHaveBeenCalled();

      expect(mocks.asset.upsertJobStatus).toHaveBeenCalledWith({
        assetId: asset.id,
        facesRecognizedAt: expect.any(Date),
      });
      const facesRecognizedAt = mocks.asset.upsertJobStatus.mock.calls[0][0].facesRecognizedAt as Date;
      expect(facesRecognizedAt.getTime()).toBeGreaterThan(start);
    });

    it('should create a face with no person and queue recognition job', async () => {
      const asset = AssetFactory.from().file({ type: AssetFileType.Preview }).exif().build();
      const face = AssetFaceFactory.create({ assetId: asset.id });
      mocks.crypto.randomUUID.mockReturnValue(face.id);
      mocks.machineLearning.detectFaces.mockResolvedValue(getAsDetectedFace(face));
      mocks.search.searchFaces.mockResolvedValue([getForFaceSearch(face, 0.7)]);
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.person.refreshFaces.mockResolvedValue();

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [expect.objectContaining({ id: face.id, assetId: asset.id })],
        [],
        [{ faceId: face.id, embedding: '[1, 2, 3, 4]' }],
      );
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.FacialRecognitionQueueAll, data: { force: false } },
        { name: JobName.FacialRecognition, data: { id: face.id } },
      ]);
      expect(mocks.person.reassignFace).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });

    it('should delete an existing face not among the new detected faces', async () => {
      const asset = AssetFactory.from().face().file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue({ faces: [], imageHeight: 500, imageWidth: 400 });
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith([], [asset.faces[0].id], []);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.person.reassignFace).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });

    it('should add new face and delete an existing face not among the new detected faces', async () => {
      const assetId = newUuid();
      const face = AssetFaceFactory.create({
        assetId,
        boundingBoxX1: 200,
        boundingBoxX2: 300,
        boundingBoxY1: 200,
        boundingBoxY2: 300,
      });
      const asset = AssetFactory.from({ id: assetId }).face().file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue(getAsDetectedFace(face));
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.crypto.randomUUID.mockReturnValue(face.id);
      mocks.person.refreshFaces.mockResolvedValue();

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [expect.objectContaining({ id: face.id, assetId: asset.id })],
        [asset.faces[0].id],
        [{ faceId: face.id, embedding: '[1, 2, 3, 4]' }],
      );
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.FacialRecognitionQueueAll, data: { force: false } },
        { name: JobName.FacialRecognition, data: { id: face.id } },
      ]);
      expect(mocks.person.reassignFace).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });

    it('should add embedding to matching metadata face', async () => {
      const face = AssetFaceFactory.create({ sourceType: SourceType.Exif });
      const asset = AssetFactory.from().face(face).file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue(getAsDetectedFace(face));
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.person.refreshFaces.mockResolvedValue();

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith([], [], [{ faceId: face.id, embedding: '[1, 2, 3, 4]' }]);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
      expect(mocks.person.reassignFace).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });

    it('should match metadata face stored at a different resolution', async () => {
      const face = AssetFaceFactory.create({
        sourceType: SourceType.Exif,
        imageWidth: 2736,
        imageHeight: 3648,
        boundingBoxX1: 1225,
        boundingBoxY1: 1453,
        boundingBoxX2: 1436,
        boundingBoxY2: 1732,
      });
      const asset = AssetFactory.from().face(face).file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue({
        imageWidth: 1440,
        imageHeight: 1920,
        faces: [{ boundingBox: { x1: 645, y1: 765, x2: 756, y2: 912 }, embedding: '[1, 2, 3, 4]', score: 0.9 }],
      });
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith([], [], [{ faceId: face.id, embedding: '[1, 2, 3, 4]' }]);
      expect(mocks.job.queueAll).not.toHaveBeenCalled();
    });

    it('should prefer metadata face over overlapping machine learning face', async () => {
      const mlFace = AssetFaceFactory.create({
        imageWidth: 1440,
        imageHeight: 1920,
        boundingBoxX1: 645,
        boundingBoxY1: 765,
        boundingBoxX2: 756,
        boundingBoxY2: 912,
      });
      const exifFace = AssetFaceFactory.create({
        sourceType: SourceType.Exif,
        imageWidth: 2736,
        imageHeight: 3648,
        boundingBoxX1: 1225,
        boundingBoxY1: 1453,
        boundingBoxX2: 1436,
        boundingBoxY2: 1732,
      });
      const asset = AssetFactory.from()
        .face(mlFace)
        .face(exifFace)
        .file({ type: AssetFileType.Preview })
        .exif()
        .build();
      mocks.machineLearning.detectFaces.mockResolvedValue(getAsDetectedFace(mlFace));
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [],
        [mlFace.id],
        [{ faceId: exifFace.id, embedding: '[1, 2, 3, 4]' }],
      );
    });

    it('should not add embedding to non-matching metadata face', async () => {
      const assetId = newUuid();
      const face = AssetFaceFactory.create({ assetId, sourceType: SourceType.Exif });
      const asset = AssetFactory.from({ id: assetId }).file({ type: AssetFileType.Preview }).exif().build();
      mocks.machineLearning.detectFaces.mockResolvedValue(getAsDetectedFace(face));
      mocks.assetJob.getForDetectFacesJob.mockResolvedValue(getForDetectedFaces(asset));
      mocks.crypto.randomUUID.mockReturnValue(face.id);

      await sut.handleDetectFaces({ id: asset.id });

      expect(mocks.person.refreshFaces).toHaveBeenCalledWith(
        [expect.objectContaining({ id: face.id, assetId: asset.id })],
        [],
        [{ faceId: face.id, embedding: '[1, 2, 3, 4]' }],
      );
      expect(mocks.job.queueAll).toHaveBeenCalledWith([
        { name: JobName.FacialRecognitionQueueAll, data: { force: false } },
        { name: JobName.FacialRecognition, data: { id: face.id } },
      ]);
      expect(mocks.person.reassignFace).not.toHaveBeenCalled();
      expect(mocks.person.reassignFaces).not.toHaveBeenCalled();
    });
  });

  describe('handleRecognizeFaces', () => {
    it('should fail if face does not exist', async () => {
      expect(await sut.handleRecognizeFaces({ id: 'unknown-face' })).toBe(JobStatus.Failed);

      expect(mocks.person.assignRecognizedFace).not.toHaveBeenCalled();
      expect(mocks.person.createPerson).not.toHaveBeenCalled();
    });

    it('should fail if face does not have asset', async () => {
      const face = AssetFaceFactory.create();
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(face, null));

      expect(await sut.handleRecognizeFaces({ id: face.id })).toBe(JobStatus.Failed);

      expect(mocks.person.assignRecognizedFace).not.toHaveBeenCalled();
      expect(mocks.person.createPerson).not.toHaveBeenCalled();
    });

    it('should skip if face already has an assigned person', async () => {
      const asset = AssetFactory.create();
      const face = AssetFaceFactory.from({ assetId: asset.id }).person().build();
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(face, asset));

      expect(await sut.handleRecognizeFaces({ id: face.id })).toBe(JobStatus.Skipped);

      expect(mocks.person.assignRecognizedFace).not.toHaveBeenCalled();
      expect(mocks.person.createPerson).not.toHaveBeenCalled();
    });

    it('should match existing person', async () => {
      const asset = AssetFactory.create();

      const [noPerson1, noPerson2, primaryFace, face] = [
        AssetFaceFactory.create({ assetId: asset.id }),
        AssetFaceFactory.create(),
        AssetFaceFactory.from().person().build(),
        AssetFaceFactory.from().person().build(),
      ];

      const faces = [
        getForFaceSearch(noPerson1, 0),
        getForFaceSearch(primaryFace, 0.2),
        getForFaceSearch(noPerson2, 0.3),
        getForFaceSearch(face, 0.4),
      ];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson1, asset));

      await sut.handleRecognizeFaces({ id: noPerson1.id });

      expect(mocks.person.createPerson).not.toHaveBeenCalled();
      expect(mocks.person.assignRecognizedFace).toHaveBeenCalledTimes(1);
      expect(mocks.person.assignRecognizedFace).toHaveBeenCalledWith(noPerson1.id, primaryFace.person!.personGroupId);
    });

    it('should match existing person if their birth date is unknown', async () => {
      const asset = AssetFactory.create();
      const [noPerson, face, faceWithBirthDate] = [
        AssetFaceFactory.create({ assetId: asset.id }),
        AssetFaceFactory.from().person().build(),
        AssetFaceFactory.from().person({ birthDate: '2000-01-01' }).build(),
      ];

      const faces = [
        getForFaceSearch(noPerson, 0),
        getForFaceSearch(face, 0.2),
        getForFaceSearch(faceWithBirthDate, 0.3),
      ];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson, asset));

      await sut.handleRecognizeFaces({ id: noPerson.id });

      expect(mocks.person.createPerson).not.toHaveBeenCalled();
      expect(mocks.person.assignRecognizedFace).toHaveBeenCalledTimes(1);
      expect(mocks.person.assignRecognizedFace).toHaveBeenCalledWith(noPerson.id, face.person!.personGroupId);
    });

    it('should match existing person if their birth date is before file creation', async () => {
      const asset = AssetFactory.create();
      const [noPerson, face, faceWithBirthDate] = [
        AssetFaceFactory.create({ assetId: asset.id }),
        AssetFaceFactory.from().person().build(),
        AssetFaceFactory.from().person({ birthDate: '2000-01-01' }).build(),
      ];

      const faces = [
        getForFaceSearch(noPerson, 0),
        getForFaceSearch(faceWithBirthDate, 0.2),
        getForFaceSearch(face, 0.3),
      ];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson, asset));

      await sut.handleRecognizeFaces({ id: noPerson.id });

      expect(mocks.person.createPerson).not.toHaveBeenCalled();
      expect(mocks.person.assignRecognizedFace).toHaveBeenCalledTimes(1);
      expect(mocks.person.assignRecognizedFace).toHaveBeenCalledWith(
        noPerson.id,
        faceWithBirthDate.person!.personGroupId,
      );
    });

    it('should create a new person for the family if the face is a core point with no person', async () => {
      const asset = AssetFactory.create();
      const [noPerson1, noPerson2] = [AssetFaceFactory.create({ assetId: asset.id }), AssetFaceFactory.create()];
      const person = PersonFactory.create();

      const faces = [getForFaceSearch(noPerson1, 0), getForFaceSearch(noPerson2, 0.3)];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson1, asset));
      mocks.person.createPerson.mockResolvedValue(person.personGroupId);

      await sut.handleRecognizeFaces({ id: noPerson1.id });

      // one record, the family's: no per-member copy, and the cover is the face that started the person
      expect(mocks.person.createPerson).toHaveBeenCalledWith(FAMILY_ID, { faceAssetId: noPerson1.id });
      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.PersonGenerateThumbnail,
        data: { personGroupId: person.personGroupId },
      });
      expect(mocks.person.assignRecognizedFace).toHaveBeenCalledWith(noPerson1.id, person.personGroupId);
    });

    it('should join the person a match of another member belongs to, creating nothing', async () => {
      const asset = AssetFactory.create();
      const [noPerson, otherMemberFace] = [
        AssetFaceFactory.create({ assetId: asset.id }),
        AssetFaceFactory.from().person().build(),
      ];

      const faces = [getForFaceSearch(noPerson, 0), getForFaceSearch(otherMemberFace, 0.2)];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson, asset));

      await sut.handleRecognizeFaces({ id: noPerson.id });

      expect(mocks.person.createPerson).not.toHaveBeenCalled();
      expect(mocks.person.assignRecognizedFace).toHaveBeenCalledWith(
        noPerson.id,
        otherMemberFace.person!.personGroupId,
      );
    });

    it('should skip a face of an account that is in no family', async () => {
      const asset = AssetFactory.create();
      const face = AssetFaceFactory.create({ assetId: asset.id });
      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue({
        ...getForFacialRecognitionJob(face, asset),
        asset: { ...getForFacialRecognitionJob(face, asset).asset!, familyId: null },
      });

      await expect(sut.handleRecognizeFaces({ id: face.id })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.search.searchFaces).not.toHaveBeenCalled();
      expect(mocks.person.createPerson).not.toHaveBeenCalled();
    });

    it('should skip a face on a Locked photo, a hidden box or a trashed photo', async () => {
      const asset = AssetFactory.create();
      const face = AssetFaceFactory.create({ assetId: asset.id });
      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      const job = getForFacialRecognitionJob(face, asset);

      for (const variant of [
        { ...job, asset: { ...job.asset!, visibility: AssetVisibility.Locked } },
        { ...job, asset: { ...job.asset!, deletedAt: new Date().toISOString() } },
        { ...job, isVisible: false },
      ]) {
        mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(variant);
        await expect(sut.handleRecognizeFaces({ id: face.id })).resolves.toBe(JobStatus.Skipped);
      }
      expect(mocks.search.searchFaces).not.toHaveBeenCalled();
      expect(mocks.person.createPerson).not.toHaveBeenCalled();
    });

    it('should skip a face someone marked as not its person', async () => {
      const asset = AssetFactory.create();
      const face = AssetFaceFactory.create({ assetId: asset.id, recognitionSkipped: true });
      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 1 } } });
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(face, asset));

      await expect(sut.handleRecognizeFaces({ id: face.id })).resolves.toBe(JobStatus.Skipped);
      expect(mocks.search.searchFaces).not.toHaveBeenCalled();
      expect(mocks.person.assignRecognizedFace).not.toHaveBeenCalled();
      expect(mocks.person.createPerson).not.toHaveBeenCalled();
    });

    it('should not queue face with no matches', async () => {
      const asset = AssetFactory.create();
      const face = AssetFaceFactory.create({ assetId: asset.id });
      const faces = [getForFaceSearch(face, 0)];

      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(face, asset));

      await sut.handleRecognizeFaces({ id: face.id });

      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.search.searchFaces).toHaveBeenCalledTimes(1);
      expect(mocks.person.createPerson).not.toHaveBeenCalled();
      expect(mocks.person.assignRecognizedFace).not.toHaveBeenCalled();
    });

    it('should defer non-core faces to end of queue', async () => {
      const asset = AssetFactory.create();
      const [noPerson1, noPerson2] = [AssetFaceFactory.create({ assetId: asset.id }), AssetFaceFactory.create()];

      const faces = [getForFaceSearch(noPerson1, 0), getForFaceSearch(noPerson2, 0.4)];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 3 } } });
      mocks.search.searchFaces.mockResolvedValue(faces);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson1, asset));

      await sut.handleRecognizeFaces({ id: noPerson1.id });

      expect(mocks.job.queue).toHaveBeenCalledWith({
        name: JobName.FacialRecognition,
        data: { id: noPerson1.id, deferred: true },
      });
      expect(mocks.search.searchFaces).toHaveBeenCalledTimes(1);
      expect(mocks.person.createPerson).not.toHaveBeenCalled();
      expect(mocks.person.assignRecognizedFace).not.toHaveBeenCalled();
    });

    it('should not assign person to deferred non-core face with no matching person', async () => {
      const asset = AssetFactory.create();
      const [noPerson1, noPerson2] = [AssetFaceFactory.create({ assetId: asset.id }), AssetFaceFactory.create()];

      const faces = [getForFaceSearch(noPerson1, 0), getForFaceSearch(noPerson2, 0.4)];

      mocks.systemMetadata.get.mockResolvedValue({ machineLearning: { facialRecognition: { minFaces: 3 } } });
      mocks.search.searchFaces.mockResolvedValueOnce(faces).mockResolvedValueOnce([]);
      mocks.person.getFaceForFacialRecognitionJob.mockResolvedValue(getForFacialRecognitionJob(noPerson1, asset));

      await sut.handleRecognizeFaces({ id: noPerson1.id, deferred: true });

      expect(mocks.job.queue).not.toHaveBeenCalled();
      expect(mocks.search.searchFaces).toHaveBeenCalledTimes(2);
      expect(mocks.person.createPerson).not.toHaveBeenCalled();
      expect(mocks.person.assignRecognizedFace).not.toHaveBeenCalled();
    });
  });

  describe('getStatistics', () => {
    it('should count the family-wide photos of a person', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();

      mocks.person.getStatistics.mockResolvedValue({ assets: 3 });
      allowPeople(person.personGroupId);
      await expect(sut.getStatistics(auth, person.personGroupId)).resolves.toEqual({ assets: 3 });
      expect(mocks.person.getStatistics).toHaveBeenCalledWith(person.personGroupId, FAMILY_ID);
    });

    it('should require person.read permission', async () => {
      const auth = AuthFactory.create();
      const person = PersonFactory.create();

      await expect(sut.getStatistics(auth, person.personGroupId)).rejects.toBeInstanceOf(BadRequestException);
      expect(mocks.person.getStatistics).not.toHaveBeenCalled();
    });
  });

  describe('mapFace', () => {
    it('should map a face', () => {
      const person = PersonFactory.create();
      const face = AssetFaceFactory.from().person(person).build();

      expect(mapFaces(getForAssetFace(face))).toEqual({
        boundingBoxX1: 100,
        boundingBoxX2: 200,
        boundingBoxY1: 100,
        boundingBoxY2: 200,
        id: face.id,
        imageHeight: 500,
        imageWidth: 400,
        sourceType: SourceType.MachineLearning,
        person: mapPerson(person),
      });
    });

    it('should not map person if person is null', () => {
      expect(mapFaces(getForAssetFace(AssetFaceFactory.create())).person).toBeNull();
    });
  });
});
