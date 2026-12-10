import { Column, ForeignKeyColumn, ForeignKeyConstraint, Table, type Timestamp } from '@immich/sql-tools';
import { AlbumAssetTable } from 'src/schema/tables/album-asset.table.js';
import { AlbumTable } from 'src/schema/tables/album.table.js';
import { UserTable } from 'src/schema/tables/user.table.js';

/**
Whether a family member's album is shared with the family. An album with no row, or a row with no
`publishedAt`, is private: only its owner has it. Publishing makes every member an album user (Viewer, or
Editor for the ones the owner picked); making it private takes those rows away again. Albums made before
this existed got a row that is already published (owner 2026-12-09).
*/
@Table('family_album')
export class FamilyAlbumTable {
  @ForeignKeyColumn(() => AlbumTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true })
  albumId!: string;

  @Column({ type: 'timestamp with time zone', nullable: true })
  publishedAt!: Timestamp | null;

  @ForeignKeyColumn(() => UserTable, { onDelete: 'SET NULL', onUpdate: 'CASCADE', nullable: true })
  publishedBy!: string | null;
}

/**
Who put each photo into an album, so an editor can take out only what they added (the owner takes out any).
A row follows its album-photo link: it goes when the photo leaves the album, or either is deleted. Photos
added before this existed have no row, and `addedBy` is null once that account is gone: only the owner
removes those.
*/
@Table('family_album_asset')
@ForeignKeyConstraint({
  columns: ['albumId', 'assetId'],
  referenceTable: () => AlbumAssetTable,
  referenceColumns: ['albumId', 'assetId'],
  // the primary key already starts with the same columns
  index: false,
  onUpdate: 'CASCADE',
  onDelete: 'CASCADE',
})
export class FamilyAlbumAssetTable {
  @Column({ type: 'uuid', primary: true })
  albumId!: string;

  @Column({ type: 'uuid', primary: true })
  assetId!: string;

  @ForeignKeyColumn(() => UserTable, { onDelete: 'SET NULL', onUpdate: 'CASCADE', nullable: true })
  addedBy!: string | null;
}
