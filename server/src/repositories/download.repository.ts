import { Injectable } from '@nestjs/common';
import { Kysely } from 'kysely';
import { InjectKysely } from 'nestjs-kysely';
import { AssetVisibility } from 'src/enum.js';
import { familyReadablePhoto } from 'src/family/family-access.js';
import { DB } from 'src/schema/index.js';
import { anyUuid, motionFileReadable, readableMotionId } from 'src/utils/database.js';

// family fork: a still names its motion file (and so its size) only while the downloader may read it
const builder = (db: Kysely<DB>, viewerId: string) =>
  db
    .selectFrom('asset')
    .innerJoin('asset_exif', 'assetId', 'id')
    .select(['asset.id', 'asset_exif.fileSizeInByte as size'])
    .select(readableMotionId(viewerId))
    .where('asset.deletedAt', 'is', null);

@Injectable()
export class DownloadRepository {
  constructor(@InjectKysely() private db: Kysely<DB>) {}

  downloadAssetIds(ids: string[], viewerId: string) {
    return builder(this.db, viewerId).where('asset.id', '=', anyUuid(ids)).stream();
  }

  downloadMotionAssetIds(ids: string[], viewerId: string) {
    // the motion row is checked again here: its size and path go out only while the downloader may read the file
    return builder(this.db, viewerId)
      .select(['asset.originalPath'])
      .where('asset.id', '=', anyUuid(ids))
      .where(motionFileReadable('asset', viewerId))
      .stream();
  }

  downloadAlbumId(albumId: string, viewerId: string, family?: boolean) {
    return builder(this.db, viewerId)
      .innerJoin('album_asset', 'asset.id', 'album_asset.assetId')
      .where('album_asset.albumId', '=', albumId)
      .$if(!!family, (qb) => qb.where(familyReadablePhoto(viewerId)))
      .stream();
  }

  downloadUserId(userId: string, viewerId: string) {
    return builder(this.db, viewerId)
      .where('asset.ownerId', '=', userId)
      .where('asset.visibility', '!=', AssetVisibility.Hidden)
      .stream();
  }
}
