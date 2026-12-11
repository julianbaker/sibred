/** Invite links are built from the admin's External Domain; this is the one place that decides what that means. */
export const SERVER_ADDRESS_NOT_SET = 'Set the server address before creating invites';

/**
The External Domain as a base for links, or null when it is not usable: it must parse as an http or https
address with a host. (Immich normalizes the setting to a URL's origin on load, which turns something like a
`data:` address into the text "null".)
*/
export const usableServerAddress = (externalDomain: string | null | undefined): string | null => {
  if (!externalDomain) {
    return null;
  }
  try {
    const url = new URL(externalDomain);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname ? url.href : null;
  } catch {
    return null;
  }
};

/** The full invite link for a path such as /invite/<token>, or null while there is no usable server address. */
export const buildInviteUrl = (externalDomain: string | null | undefined, path: string): string | null => {
  const base = usableServerAddress(externalDomain);
  return base ? new URL(path, base).href : null;
};
