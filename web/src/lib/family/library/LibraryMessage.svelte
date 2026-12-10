<script lang="ts">
  // family fork: the Library's one message for a failure (grid, cards and map alike, as the mobile app's
  // ScreenMessage), with Try Again
  import { Button, Text } from '@immich/ui';

  type Props = { text: string; onRetry?: () => void };
  let { text, onRetry }: Props = $props();
</script>

<div class="flex flex-col items-start gap-3 p-4">
  <Text color="muted">{text}</Text>
  {#if onRetry}
    <Button shape="round" variant="outline" onclick={onRetry}>Try Again</Button>
  {/if}
</div>
