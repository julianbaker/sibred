// family fork: the link that opens the iOS app with the server address filled in, and the invite fields that tie
// an invite to a family person.
//
// The link carries only the server address, never a secret (owner 2026-12-03): people type their email and
// password in the app as usual. The SDK in packages/sdk is generated from the server's OpenAPI spec and doesn't
// have the invite person fields yet; the types below add them to the generated ones (the SDK's invite functions
// send their body as given, so the extra personId reaches the server).
import {
  type FamilyInviteCreateDto,
  type FamilyInvitePreviewDto,
  type FamilyInviteRequestCreateDto,
  type FamilyInviteRequestResponseDto,
  type FamilyInviteResponseDto,
} from '@immich/sdk';

export type FamilyInviteCreateWithPersonDto = FamilyInviteCreateDto & { personId?: string };
export type FamilyInviteWithPersonDto = FamilyInviteResponseDto & {
  personId?: string | null;
  personName?: string | null;
};
export type FamilyInviteRequestCreateWithPersonDto = FamilyInviteRequestCreateDto & { personId?: string };
export type FamilyInviteRequestWithPersonDto = FamilyInviteRequestResponseDto & {
  personId?: string | null;
  personName?: string | null;
};
export type FamilyInvitePreviewWithPersonDto = FamilyInvitePreviewDto & { personName?: string | null };

export const APP_SCHEME = 'sibred';

/** The custom-scheme link that opens the app with the Server field already filled in: sibred://sign-in?server=<origin> */
export const sibredSignInUrl = (origin: string) =>
  `${APP_SCHEME}://sign-in?${new URLSearchParams({ server: origin }).toString()}`;

/**
Whether this looks like a phone or tablet, where the app can be opened straight away; on a computer
the link is shown as a QR code to scan with a phone instead. iPads ask for the desktop site and say
they are a Mac, so a Mac with a touch screen counts too.
*/
export const isMobileDevice = (userAgent: string, maxTouchPoints = 0) =>
  /iPhone|iPad|iPod|Android/i.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
