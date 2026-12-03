<script lang="ts">
  // family fork: "Open in the App". Opens the app with the Server field already filled in, as a button on a
  // phone or a QR code to scan with a phone on a computer. The link holds only this server's address, so people
  // still type their email and password in the app (owner 2026-12-03). Left-aligned (owner 2026-11-30).
  import Qrcode from '#lib/components/shared-components/Qrcode.svelte';
  import { isMobileDevice, sibredSignInUrl } from '#lib/family/app-login.ts';
  import { Button, Text } from '@immich/ui';
  import { onMount } from 'svelte';

  let mobile = $state(false);
  let appUrl = $state('');

  onMount(() => {
    mobile = isMobileDevice(navigator.userAgent, navigator.maxTouchPoints);
    appUrl = sibredSignInUrl(location.origin);
  });
</script>

<div class="flex flex-col items-start gap-3">
  {#if appUrl}
    {#if mobile}
      <Button href={appUrl} shape="round" size="large">Open in the App</Button>
      <Text size="small" color="muted">Opens sibred ready to sign in. Install the app first.</Text>
    {:else}
      <Qrcode value={appUrl} width={200} alt="QR code that opens the app" />
      <Text size="small" color="muted">
        Scan with your iPhone’s camera to open sibred ready to sign in. Install the app first.
      </Text>
    {/if}
  {/if}
</div>
