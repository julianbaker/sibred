// family fork: what counts as a usable server address (the admin's External Domain). The server decides the same
// way when it makes invite links: an http or https address with a host.

/** True for an http or https address with a host, the only kind an invite link can use. */
export const isHttpUrl = (value: string) => {
  try {
    const { protocol, hostname } = new URL(value);
    return (protocol === 'http:' || protocol === 'https:') && hostname.length > 0;
  } catch {
    return false;
  }
};
