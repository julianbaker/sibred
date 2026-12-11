import { buildInviteUrl, usableServerAddress } from 'src/family/family-invite-link.js';

describe('usableServerAddress', () => {
  it('accepts an http or https address with a host', () => {
    expect(usableServerAddress('https://photos.example.com')).toBe('https://photos.example.com/');
    expect(usableServerAddress('http://192.168.1.2:2283')).toBe('http://192.168.1.2:2283/');
  });

  it('refuses an empty value', () => {
    expect(usableServerAddress('')).toBeNull();
    expect(usableServerAddress(null)).toBeNull();
    expect(usableServerAddress(void 0)).toBeNull();
  });

  it('refuses other schemes and the text "null" that normalizing them leaves', () => {
    expect(usableServerAddress('data:text/plain,hello')).toBeNull();
    expect(usableServerAddress('ftp://photos.example.com')).toBeNull();
    expect(usableServerAddress('null')).toBeNull();
    expect(usableServerAddress('photos.example.com')).toBeNull();
  });
});

describe('buildInviteUrl', () => {
  it('puts the server address in front of the path', () => {
    expect(buildInviteUrl('https://photos.example.com', '/invite/abc')).toBe('https://photos.example.com/invite/abc');
  });

  it('ignores a trailing slash on the server address', () => {
    expect(buildInviteUrl('https://photos.example.com/', '/invite/abc')).toBe('https://photos.example.com/invite/abc');
  });

  it('builds nothing without a usable server address', () => {
    expect(buildInviteUrl('', '/invite/abc')).toBeNull();
    expect(buildInviteUrl('null', '/invite/abc')).toBeNull();
  });
});
