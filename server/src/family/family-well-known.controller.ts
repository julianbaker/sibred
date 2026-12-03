import { Controller, Get, Header, NotFoundException } from '@nestjs/common';
import { ApiExcludeEndpoint } from '@nestjs/swagger';
import { isFamilyEnabled } from 'src/family/family.flag.js';
import { Authenticated } from 'src/middleware/auth.guard.js';

/**
Apple's Universal Links file. No link opens the app any more: the website hands over only the server address
through the sibred:// link, and invite links stay in Safari (joining a family happens on the website).
The file lists no paths, so an iPhone sends every https link of this server to Safari. Served only when
IMMICH_FAMILY_IOS_APP_ID is set (team ID and bundle ID, e.g. `ABCDE12345.design.example.app`).
*/
export const getAppleAppSiteAssociation = () => {
  const appId = process.env.IMMICH_FAMILY_IOS_APP_ID;
  if (!isFamilyEnabled() || !appId) {
    return null;
  }

  return {
    applinks: {
      details: [
        {
          appIDs: [appId],
          // an empty list would match every path, so this says no path opens the app
          components: [{ '/': '*', exclude: true, comment: 'No link opens the app' }],
        },
      ],
    },
  };
};

@Controller()
export class FamilyWellKnownController {
  @ApiExcludeEndpoint()
  @Get('.well-known/apple-app-site-association')
  @Authenticated({ public: true })
  @Header('Content-Type', 'application/json')
  getAppleAppSiteAssociation() {
    const body = getAppleAppSiteAssociation();
    if (!body) {
      throw new NotFoundException();
    }
    return body;
  }
}
