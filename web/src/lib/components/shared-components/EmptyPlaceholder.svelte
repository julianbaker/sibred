<script lang="ts">
  import empty1Url from '#lib/assets/empty-1.svg';
  import { familyState } from '#lib/family/family-state.svelte.ts';
  import { Button } from '@immich/ui';

  interface Props {
    onClick?: undefined | ((event: MouseEvent) => unknown);
    text: string;
    fullWidth?: boolean;
    src?: string;
    title?: string;
    class?: string;
    /** family fork: what the page says in a family, and the name of its one action (see below) */
    familyText?: string;
    familyAction?: string;
  }

  let {
    onClick = undefined,
    text,
    fullWidth = false,
    src = empty1Url,
    title,
    class: className,
    familyText = text,
    familyAction,
  }: Props = $props();

  let width = $derived(fullWidth ? 'w-full' : 'w-1/2');

  const hoverClasses = onClick
    ? `border dark:border-immich-dark-gray hover:bg-immich-primary/5 dark:hover:bg-immich-dark-primary/25`
    : '';
</script>

<!--
  family fork: in a family an empty page is one plain left-aligned line saying what will appear on it, with a
  button when there is something to do, like the family's own pages (owner 2026-11-30). Immich's centered card
  and drawing stay for a server with no family.
-->
{#if familyState.inFamily}
  <div class="flex flex-col items-start gap-3 px-4 py-6">
    <p class="text-gray-600 dark:text-gray-300">{familyText}</p>
    {#if onClick && familyAction && familyState.canContribute}
      <Button shape="round" size="small" onclick={onClick}>{familyAction}</Button>
    {/if}
  </div>
{:else}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <svelte:element
    this={onClick ? 'button' : 'div'}
    onclick={onClick}
    class="{width} {className} flex flex-col place-content-center place-items-center rounded-3xl bg-gray-50 p-5 dark:bg-immich-dark-gray {hoverClasses}"
  >
    <img {src} alt="" width="500" draggable="false" />

    {#if title}
      <h2 class="my-4 text-xl font-medium">{title}</h2>
    {/if}
    <p class="text-immich-text-gray-500 text-center font-light dark:text-immich-dark-fg">{text}</p>
  </svelte:element>
{/if}
