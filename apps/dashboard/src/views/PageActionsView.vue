<script setup lang="ts">
import { computed } from 'vue';
import type { Info } from '../api';

const props = defineProps<{ info: Info }>();

const groups = computed(() => {
  const actions = props.info.pageActions;
  const grouped: Record<string, string[]> = {};
  for (const a of actions) {
    const key = a.startsWith('smart.')
      ? 'Smart'
      : a.startsWith('visual.')
        ? 'Visual'
        : a.startsWith('network.')
          ? 'Network'
          : a.startsWith('aria') || a.startsWith('pdf')
            ? 'Inspection'
            : 'Core';
    (grouped[key] ??= []).push(a);
  }
  return Object.entries(grouped).sort((a, b) => a[0].localeCompare(b[0]));
});
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">Page actions</h1>
    <p class="text-sm text-slate-600">
      {{ info.pageActions.length }} page actions are available on the server. Use them from the
      <a class="link" href="#/session-detail">Session detail</a> section.
    </p>
    <div class="grid gap-4 md:grid-cols-2">
      <div v-for="[name, actions] in groups" :key="name" class="card">
        <h2 class="mb-2 font-semibold">{{ name }}</h2>
        <div class="flex flex-wrap gap-2">
          <span v-for="a in actions" :key="a" class="badge text-xs font-mono">{{ a }}</span>
        </div>
      </div>
    </div>
  </section>
</template>
