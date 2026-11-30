<script lang="ts">
  // family fork: "Open in the App". Makes a one-time sign-in code and shows it as a button on a phone,
  // or as a QR code to scan with a phone on a computer. The app opens signed in to this server.
  // One thing to do and one line saying what it does; left-aligned (owner 2026-11-30).
  import Qrcode from '#lib/components/shared-components/Qrcode.svelte';
  import {
    createFamilyAppLoginCode,
    isMobileDevice,
    type FamilyAppLoginCodeResponseDto,
  } from '#lib/family/app-login.ts';
  import { getServerErrorMessage } from '#lib/utils/handle-error.ts';
  import { Alert, Button, Text } from '@immich/ui';
  import { onDestroy, onMount } from 'svelte';

  let login = $state<FamilyAppLoginCodeResponseDto | null>(null);
  let errorMessage = $state('');
  let mobile = $state(false);
  let renewTimer: ReturnType<typeof setTimeout> | undefined;

  // A code works once and for a few minutes. Nobody should have to think about that, so a fresh one is made
  // just before the old one runs out and whenever the page is come back to (the old one may have been used).
  const makeCode = async () => {
    clearTimeout(renewTimer);
    try {
      login = await createFamilyAppLoginCode();
      errorMessage = '';
      const life = new Date(login.expiresAt).getTime() - Date.now();
      renewTimer = setTimeout(() => void makeCode(), Math.max(life - 30_000, 30_000));
    } catch (error) {
      login = null;
      errorMessage =
        getServerErrorMessage(error) || (error instanceof Error ? error.message : '') || 'Could not reach the server';
    }
  };

  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      void makeCode();
    }
  };

  onMount(() => {
    mobile = isMobileDevice(navigator.userAgent, navigator.maxTouchPoints);
    void makeCode();
    document.addEventListener('visibilitychange', onVisible);
  });

  onDestroy(() => {
    clearTimeout(renewTimer);
    document.removeEventListener('visibilitychange', onVisible);
  });
</script>

<div class="flex flex-col items-start gap-3">
  {#if errorMessage}
    <Alert color="danger" title={errorMessage} />
    <Button size="small" variant="outline" shape="round" onclick={makeCode}>Try Again</Button>
  {:else if login}
    {#if mobile}
      <!--
        The sibred:// link rather than the https one: iOS doesn't hand a link to an app when it's tapped on
        a page of the same site, so the https link would just open this page again.
      -->
      <Button href={login.appUrl} shape="round" size="large">Open in the App</Button>
      <Text size="small" color="muted"
        >Opens the sibred app on this phone, signed in as you. The app has to be installed first.</Text
      >
    {:else}
      <Qrcode value={login.url} width={200} alt="QR code that signs the app in" />
      <Text size="small" color="muted">
        Point your iPhone's camera at this and tap the link that comes up. The sibred app opens, signed in as you. The
        app has to be installed first.
      </Text>
    {/if}
  {/if}
</div>
