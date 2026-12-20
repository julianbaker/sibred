import { Route } from '#lib/route.ts';
import { factory } from '#test/common/factories.ts';
import { expect, test } from '#test/medium/fixtures.ts';
import { UserStatus } from '@immich/sdk';

test.describe('user administration', () => {
  test('lists users and creates a new one', async ({ page, data, api, app }) => {
    const { form } = app.admin.users;
    await page.goto(Route.users());
    await expect(page).toHaveTitle(/admin\.user_management/);
    await expect(page.getByText(data.user.email)).toBeVisible();

    await app.admin.users.createUserButton.click();
    await expect(page).toHaveURL(Route.newUser());
    await form.emailInput.fill('user@immich.cloud');
    await form.passwordInput.fill('password');
    await form.confirmPasswordInput.fill('password');
    await form.nameInput.fill('Immich User');
    await form.createButton.click();

    await page.waitForURL(/\/admin\/users\/[0-9a-f-]+$/);
    await expect(page.getByText('user@immich.cloud')).toBeVisible();
    expect(api.createUserAdmin).toHaveBeenCalledWith({
      body: expect.objectContaining({ email: 'user@immich.cloud', name: 'Immich User', password: 'password' }),
    });
  });

  test('a deleted user only offers restore', async ({ page, data, app }) => {
    const user = factory.user({
      name: 'Gone User',
      email: 'gone@immich.cloud',
      isAdmin: false,
      deletedAt: '2026-10-01T00:00:00.000Z',
      status: UserStatus.Deleted,
    });
    data.addUsers(user);

    await page.goto(Route.viewUser(user));
    await expect(page.getByText('user_has_been_deleted')).toBeVisible();

    await expect(app.admin.users.restoreButton).toBeVisible();
    await expect(app.admin.users.editButton).toHaveCount(0);
    await expect(app.admin.users.deleteButton).toHaveCount(0);
    await expect(app.admin.users.resetPasswordButton).toHaveCount(0);
  });
});
