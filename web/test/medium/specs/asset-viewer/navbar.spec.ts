import { Route } from '#lib/route.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';

test.describe('asset viewer navbar for the owner', () => {
  test('shows the back button and move to trash on /photos/:id', async ({ page, data, app }) => {
    const asset = factory.asset();
    data.addAssets(asset);
    await page.goto(Route.viewAsset({ id: asset.id }));
    await app.viewer.waitForAsset(asset);

    await expect(app.viewer.backButton).toBeVisible();
    await expect(app.viewer.deleteButton).toBeVisible();
    await expect(app.viewer.permanentlyDeleteButton).toHaveCount(0);
  });

  test('shows permanently delete for a trashed asset opened from /trash', async ({ page, data, app }) => {
    const asset = factory.asset({ isTrashed: true });
    data.addAssets(asset);
    await page.goto(Route.trash());

    await app.timeline.thumbnail(asset).click();
    await app.viewer.waitForAsset(asset);

    await expect(app.viewer.permanentlyDeleteButton).toBeVisible();
    await expect(app.viewer.deleteButton).toHaveCount(0);
  });
});
