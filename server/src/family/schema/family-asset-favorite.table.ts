import { CreateDateColumn, ForeignKeyColumn, Table, type Generated, type Timestamp } from '@immich/sql-tools';
import { AssetTable } from 'src/schema/tables/asset.table.js';
import { UserTable } from 'src/schema/tables/user.table.js';

/**
A photo one person marked as a favorite. Favorites are personal: each family member (viewers too) has
their own, on any photo the family shares, and nobody else sees them (owner 2026-12-01). Stock Immich
keeps one flag on the photo (`asset.isFavorite`), which only its owner can set; with the family
features on, this table is what is read and written instead.
*/
@Table('family_asset_favorite')
export class FamilyAssetFavoriteTable {
  @ForeignKeyColumn(() => UserTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true })
  userId!: string;

  @ForeignKeyColumn(() => AssetTable, { onDelete: 'CASCADE', onUpdate: 'CASCADE', primary: true, index: true })
  assetId!: string;

  @CreateDateColumn()
  createdAt!: Generated<Timestamp>;
}
