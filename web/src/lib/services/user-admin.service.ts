import PasswordResetSuccessModal from '#lib/modals/PasswordResetSuccessModal.svelte';
import { executeMutation } from '#lib/queries/client.ts';
import { updateUserAdminMutation } from '#lib/queries/user-admin.query.ts';
import { getFormatter } from '#lib/utils/i18n.ts';
import { modalManager } from '@immich/ui';

// family fork: what Members offers for an account beside the role (P174); the rest of Administration > Users is gone
type Account = { id: string; name: string };

// TODO move password reset server-side
const generatePassword = (length: number = 16) => {
  let generatedPassword = '';

  const characterSet = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ,.-{}+!#$%/()=?';

  for (let i = 0; i < length; i++) {
    const buffer = new Uint32Array(1);
    crypto.getRandomValues(buffer);
    let randomNumber = buffer[0];
    randomNumber /= 2 ** 32;
    randomNumber = Math.floor(randomNumber * characterSet.length);

    generatedPassword += characterSet[randomNumber];
  }

  return generatedPassword;
};

export const handleResetPasswordUserAdmin = async (user: Account) => {
  const $t = await getFormatter();
  const prompt = $t('admin.confirm_user_password_reset', { values: { user: user.name } });
  const success = await modalManager.showDialog({ prompt });
  if (!success) {
    return;
  }

  const password = generatePassword();
  await executeMutation(
    updateUserAdminMutation,
    [{ id: user.id, userAdminUpdateDto: { password, shouldChangePassword: true } }],
    { onSuccess: () => void modalManager.show(PasswordResetSuccessModal, { newPassword: password }) },
  );
};

export const handleResetPinCodeUserAdmin = async (user: Account) => {
  const $t = await getFormatter();
  const prompt = $t('admin.confirm_user_pin_code_reset', { values: { user: user.name } });
  const success = await modalManager.showDialog({ prompt });
  if (!success) {
    return;
  }

  await executeMutation(updateUserAdminMutation, [{ id: user.id, userAdminUpdateDto: { pinCode: null } }]);
};
