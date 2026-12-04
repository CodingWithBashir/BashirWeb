<script setup lang="ts">
import { computed } from 'vue';
import type { Info } from '../api';

const props = defineProps<{ info: Info }>();

const year = new Date().getFullYear();
const sections = computed(() => props.info.pageActions.length);
</script>

<template>
  <section class="space-y-5">
    <h1 class="text-xl font-semibold">About</h1>
    <div class="card">
      <h2 class="mb-3 font-semibold">BashirWeb</h2>
      <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
        <dt class="text-slate-500">Name</dt>
        <dd>{{ info.name }}</dd>
        <dt class="text-slate-500">Version</dt>
        <dd data-testid="about-version">{{ info.version }}</dd>
        <dt class="text-slate-500">Page actions</dt>
        <dd class="tabular-nums">{{ sections }}</dd>
      </dl>
      <p class="mt-3 text-sm text-slate-600">Universal browser automation, web search, crawling and AI-ready web interaction infrastructure.</p>
    </div>
    <div class="card">
      <h2 class="mb-3 font-semibold">Dashboard</h2>
      <p class="text-sm text-slate-600">
        This dashboard reads live data from the BashirWeb server API only — nothing is mocked or invented. Every section maps to a real endpoint. See the
        documentation for full API and configuration reference.
      </p>
      <p class="mt-2 text-xs text-slate-500">© {{ year }} BashirWeb. MIT licensed.</p>
    </div>
  </section>
</template>
